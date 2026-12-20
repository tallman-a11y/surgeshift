import { createServiceClient } from '@/lib/supabase/service'
import { dispatchAutofix, formatTrace, type BugReportInput } from '@/lib/selfheal/bugs'
import type { ReporterRole } from '@/lib/selfheal/reporter'

/**
 * The end of the self-healing pipeline (ported from FundShift lib/bugFixes.ts). GitHub's reviewer workflow approves
 * and merges a fix itself, waits for it to go live, then reports here (app/api/bugs/autofix). Outcomes:
 *   live             → report fixed with a plain fix_summary
 *   live + remaining → only PART of the report is fixed: the rest goes back to the fix agent
 *                      (≤ MAX_TOTAL_ATTEMPTS), then the report is "partly_fixed". A partial fix is never called fixed
 *                      (RealShift PR #18, 2026-12-02).
 *   decision         → needs_decision: the only thing that asks Tyler anything (in the command center)
 *   rejected         → the fix agent tries once more with the reviewer's reason, then fix_failed
 *   no_fix, deploy_failed, reverted, stuck → recorded on the report
 *
 * Nobody is emailed (Tyler 2026-12-19). The reporter hears back from Shift the next time they open the chat
 * (lib/selfheal/tools.ts reads fixed reports), family reporters also by text (shift-ops/family-report-texts.mjs),
 * and Tyler sees every outcome in the AllShift developer command center.
 */

export const AUTOFIX_OUTCOMES = ['live', 'decision', 'rejected', 'no_fix', 'deploy_failed', 'reverted', 'stuck'] as const
export type AutofixOutcome = (typeof AUTOFIX_OUTCOMES)[number]

export type AutofixResult = {
  reportId: string
  outcome: AutofixOutcome
  /** The PR or issue on GitHub. */
  link?: string | null
  /** One plain sentence for the reporter ("live"). */
  summary?: string | null
  reason?: string | null
  /** "decision": one yes/no question for Tyler. */
  question?: string | null
  /** "live": the reported problems this fix left open (empty = all fixed). */
  remaining?: string | null
}

/** Rejections: the agent gets one more try. */
const MAX_ATTEMPTS = 2
/** Partial fixes: the agent keeps going on what's left until this many attempts in total. */
const MAX_TOTAL_ATTEMPTS = 3

/** The PR or issue link, only in a shape that is safe inside a PostgREST filter. */
const GITHUB_LINK = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(pull|issues)\/\d+$/

/**
 * One plain sentence for the reporter. The reviewer model wrote it after reading text an end user typed, so links
 * and markup are stripped before it reaches anyone.
 */
export function reporterSummary(raw: string | null | undefined): string {
  const s = String(raw ?? '')
    .replace(/https?:\/\/\S+|www\.\S+/gi, '')
    .replace(/[<>`*_#[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (s.length < 8) return 'The problem you reported has been fixed.'
  const capped = s.length > 220 ? `${s.slice(0, 217).replace(/\s+\S*$/, '')}…` : s
  return /[.!?…]$/.test(capped) ? capped : `${capped}.`
}

type ReportRow = {
  id: string
  reporter_user_id: string | null
  reporter_role: string | null
  route: string | null
  description: string | null
  context: Record<string, unknown> | null
  probable_cause: string | null
  autofix_attempts: number | null
}

/** Shift tells the reporter in chat once per outcome; a new outcome clears the earlier "told" mark. */
function untold(ctx: Record<string, unknown> | null): Record<string, unknown> {
  const next = { ...(ctx ?? {}) }
  delete next.told_in_chat_at
  return next
}

export async function handleAutofixResult(r: AutofixResult): Promise<{ status: number; body: Record<string, unknown> }> {
  const db = createServiceClient()
  const { data } = await db
    .from('bug_reports')
    .select('id, reporter_user_id, reporter_role, route, description, context, probable_cause, autofix_attempts')
    .eq('id', r.reportId)
    .maybeSingle()
  const report = data as ReportRow | null
  if (!report) return { status: 404, body: { error: 'report not found' } }

  const role = (['owner', 'member'].includes(report.reporter_role ?? '') ? report.reporter_role : 'unknown') as ReporterRole
  const reported = String(report.description ?? '')
  const setStatus = (fields: Record<string, unknown>) => db.from('bug_reports').update(fields).eq('id', report.id)
  const attempts = Math.max(1, Number(report.autofix_attempts ?? 0))
  // Why the fix agent stopped, kept on the report for the command center (no shared column for it).
  const note = (extra: Record<string, unknown>) => ({
    ...(report.context ?? {}),
    autofix_last: { outcome: r.outcome, reason: r.reason ?? null, question: r.question ?? null, at: new Date().toISOString(), ...extra },
  })
  const redispatch = async (feedback: string): Promise<boolean> => {
    if (!process.env.GITHUB_DISPATCH_TOKEN) return false
    const ctx = report.context ?? {}
    const input: BugReportInput = { userId: report.reporter_user_id, role, description: reported, route: report.route, context: ctx }
    const ok = await dispatchAutofix(
      report.id,
      input,
      String(report.probable_cause ?? ''),
      formatTrace(ctx.crumbs ?? ctx.trace),
      { attempt: attempts + 1, feedback },
    ).catch(() => false)
    if (ok) await setStatus({ status: 'dispatched', github_dispatched: true, autofix_attempts: attempts + 1 })
    return ok
  }

  switch (r.outcome) {
    case 'live': {
      const summary = reporterSummary(r.summary)
      const remaining = String(r.remaining ?? '').replace(/\s+/g, ' ').trim()
      if (remaining) {
        // Claim this PR's partial result once: a workflow re-run reports the same PR again.
        let claim = db
          .from('bug_reports')
          .update({ fix_summary: summary, fix_pr_url: r.link ?? null, context: untold(note({ remaining })) })
          .eq('id', report.id)
          .neq('status', 'fixed')
        // Quoted: a URL's ":" and "." are reserved inside a PostgREST or=(…) filter.
        if (r.link && GITHUB_LINK.test(r.link)) claim = claim.or(`fix_pr_url.is.null,fix_pr_url.neq."${r.link}"`)
        const { data: claimed } = await claim.select('id').maybeSingle()
        if (!claimed) return { status: 200, body: { already: 'reported' } }

        const feedback = `A fix for part of this report is already merged and live${r.link ? ` (${r.link})` : ''}: ${summary} Still to fix: ${remaining}`
        const retried = attempts < MAX_TOTAL_ATTEMPTS && (await redispatch(feedback))
        if (!retried) await setStatus({ status: 'partly_fixed' })
        return { status: 200, body: { partial: true, remaining, retried, ...(retried ? { attempt: attempts + 1 } : {}) } }
      }
      // Claim the transition once, so a re-run of the workflow never records it twice.
      const { data: claimed } = await db
        .from('bug_reports')
        .update({ status: 'fixed', fixed_at: new Date().toISOString(), fix_summary: summary, fix_pr_url: r.link ?? null, context: untold(note({})) })
        .eq('id', report.id)
        .neq('status', 'fixed')
        .select('id')
        .maybeSingle()
      if (!claimed) return { status: 200, body: { already: 'fixed' } }
      return { status: 200, body: { fixed: true } }
    }
    case 'decision': {
      await setStatus({ status: 'needs_decision', fix_pr_url: r.link ?? null, context: note({}) })
      return { status: 200, body: { asked: true } }
    }
    case 'rejected': {
      if (attempts < MAX_ATTEMPTS && (await redispatch(r.reason ?? ''))) {
        return { status: 200, body: { retried: true, attempt: attempts + 1 } }
      }
      await setStatus({ status: 'fix_failed', fix_pr_url: r.link ?? null, context: note({}) })
      return { status: 200, body: { retried: false } }
    }
    case 'no_fix': {
      await setStatus({ status: 'no_fix', fix_pr_url: r.link ?? null, context: note({}) })
      return { status: 200, body: { recorded: true } }
    }
    case 'reverted': {
      await setStatus({ status: 'fix_failed', fix_pr_url: r.link ?? null, context: note({}) })
      return { status: 200, body: { recorded: true } }
    }
    case 'deploy_failed':
    case 'stuck': {
      await setStatus({ ...(r.link ? { fix_pr_url: r.link } : {}), context: note({}) })
      return { status: 200, body: { recorded: true } }
    }
  }
}
