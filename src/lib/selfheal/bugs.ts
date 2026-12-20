import Anthropic from '@anthropic-ai/sdk'
import { after } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import type { ReporterRole } from '@/lib/selfheal/reporter'

/**
 * Self-healing intake for SurgeShift (ported from FundShift lib/bugs.ts, which came from RealShift).
 * Tyler's rule (2026-12-02, RealShift): "the only stuff I want to approve is if you are unsure because it's a
 * decision rather than a fix" — fixes are written, reviewed and shipped automatically.
 *
 * No email anywhere in this pipeline (Tyler 2026-12-19: report mail was burning Resend credits). Reports live in
 * bug_reports, which the AllShift developer command center reads; family reporters hear back by text
 * (shift-ops/family-report-texts.mjs), and everyone hears back from Shift in chat (lib/selfheal/tools.ts).
 */

export type Crumb = { t: number; k: string; d?: string }

/**
 * Render a session trace (lib/selfheal/session-trace.ts) as readable lines, oldest first, with seconds relative
 * to the LAST crumb — "-12s click button Post" reads as "twelve seconds before the issue".
 */
export function formatTrace(crumbs: unknown, max = 25): string | null {
  if (!Array.isArray(crumbs) || crumbs.length === 0) return null
  const rows = (crumbs as Crumb[]).slice(-max).filter((c) => c && typeof c.k === 'string')
  if (rows.length === 0) return null
  const end = rows[rows.length - 1].t
  return rows
    .map((c) => {
      const dt = typeof c.t === 'number' && typeof end === 'number' ? Math.round((c.t - end) / 1000) : 0
      return `${dt === 0 ? '  0s' : `${dt}s`.padStart(4)}  ${c.k}${c.d ? ': ' + String(c.d).slice(0, 160) : ''}`
    })
    .join('\n')
}

/** A route as it may travel to GitHub: a path only, never a query string or a token-bearing link. */
export function cleanRoute(route: unknown): string | null {
  if (typeof route !== 'string' || !route.startsWith('/') || route.startsWith('//')) return null
  const path = route.split(/[?#]/)[0].slice(0, 300)
  // /u/<token> is a prospect's unsubscribe link: keep the shape, drop the token.
  return path.replace(/^\/u\/[^/]+/, '/u/[token]')
}

export interface BugReportInput {
  userId: string | null
  role: ReporterRole
  description: string
  route?: string | null
  context?: Record<string, unknown> | null
  /** Auto-detected issues carry a fingerprint; a repeat within 15 min folds into the earlier report. */
  fingerprint?: string | null
}

/**
 * File the report, then (after the response) triage it against the session trace and — when it's a code bug —
 * dispatch the GitHub fix agent (.github/workflows/shift-autofix.yml).
 */
export async function fileBugReport(opts: BugReportInput): Promise<{ id: string; deduped: boolean }> {
  const db = createServiceClient()
  if (opts.fingerprint) {
    const since = new Date(Date.now() - 15 * 60_000).toISOString()
    const { data: dup } = await db
      .from('bug_reports')
      .select('id')
      .eq('context->>fingerprint', opts.fingerprint)
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (dup?.id) return { id: dup.id as string, deduped: true }
  }

  const context = { ...(opts.context ?? {}), ...(opts.fingerprint ? { fingerprint: opts.fingerprint } : {}) }
  const { data: report, error } = await db
    .from('bug_reports')
    .insert({
      reporter_user_id: opts.userId,
      reporter_role: opts.role,
      route: opts.route ?? null,
      description: opts.description.slice(0, 4000),
      context,
    })
    .select('id')
    .single()
  if (error || !report) throw new Error(error?.message ?? 'bug insert failed')

  // Triage runs after the response so the reporter gets an instant answer. after() keeps the serverless function
  // alive; outside a request (scripts, tests) it throws, so fall back to a detached promise.
  const job = () => triage(report.id as string, { ...opts, context }).catch((e) => console.error('[bugs] triage failed:', e))
  try { after(job) } catch { void job() }

  return { id: report.id as string, deduped: false }
}

/** The session monitor's measurements for an auto-detected issue (freeze length, the failing request…). */
export function detailLine(opts: Pick<BugReportInput, 'context'>): string {
  const detail = opts.context?.detail
  if (!detail || typeof detail !== 'object') return ''
  return `Monitor detail: ${JSON.stringify(detail).slice(0, 700)}`
}

export type TriageVerdict = { severity: string; probable_cause: string; is_code_bug: boolean }

const WHO: Record<ReporterRole, string> = {
  owner: 'workspace owner (runs the marketing for their brands)',
  member: 'team member (approves and posts replies inside the owner\'s workspace)',
  unknown: 'user',
}

const PRODUCT = 'SurgeShift (Next.js + Supabase marketing OS: finds conversations about a brand\'s product on Reddit/YouTube/LinkedIn, drafts replies for a person to approve and post, writes content, and tracks results)'

export function triagePrompt(opts: BugReportInput, trace: string | null): string {
  const auto = opts.context?.auto === true
  const who = WHO[opts.role] ?? 'user'
  return (
    (auto
      ? `${PRODUCT}'s in-app session monitor auto-detected an issue for a ${who}:\n"${opts.description}"\n`
      : `A ${who} using ${PRODUCT} told Shift:\n"${opts.description}"\n`) +
    `Route: ${opts.route ?? 'unknown'}\nBuild: ${String(opts.context?.build ?? 'unknown')}\n` +
    (detailLine(opts) ? `${detailLine(opts)}\n` : '') +
    `\nWhat the user did right before it (oldest first, seconds relative to the last line):\n${trace ?? 'no trace'}\n` +
    `\n\nTriage this. Respond ONLY with JSON: {"severity":"critical|high|medium|low","probable_cause":"<1-2 sentences naming the likely component or interaction>","is_code_bug":<true if this looks like a software defect worth a coding-agent investigation, false if user confusion/expected behavior/data issue/transient network/a feature request>}`
  )
}

export function parseTriage(text: string): TriageVerdict {
  const json = text.match(/\{[\s\S]*\}/)?.[0]
  if (!json) throw new Error(`no JSON in triage reply: ${text.slice(0, 120)}`)
  const v = JSON.parse(json) as Partial<TriageVerdict>
  return {
    severity: ['critical', 'high', 'medium', 'low'].includes(String(v.severity)) ? String(v.severity) : 'medium',
    probable_cause: typeof v.probable_cause === 'string' && v.probable_cause.trim() ? v.probable_cause.trim().slice(0, 600) : 'Untriaged',
    is_code_bug: v.is_code_bug === true,
  }
}

async function triage(reportId: string, opts: BugReportInput): Promise<void> {
  const db = createServiceClient()
  const auto = opts.context?.auto === true
  const trace = formatTrace(opts.context?.crumbs ?? opts.context?.trace)

  let verdict: TriageVerdict = { severity: 'medium', probable_cause: 'Untriaged', is_code_bug: false }
  let triageError: string | null = null
  try {
    const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })
    const msg = await anthropic.messages.create({
      // The model the family's triage runs on. RealShift's 11/14 switch to an unavailable model failed every call
      // silently for 18 days — so failures are never hidden: they're logged and written onto the report.
      model: 'claude-sonnet-4-6',
      max_tokens: 600,
      messages: [{ role: 'user', content: triagePrompt(opts, trace) }],
    })
    const text = msg.content[0]?.type === 'text' ? msg.content[0].text : ''
    verdict = parseTriage(text)
  } catch (e) {
    triageError = e instanceof Error ? e.message : String(e)
    console.error('[bugs] triage model call failed:', triageError)
    verdict.probable_cause = `Triage failed: ${triageError.slice(0, 300)}`
  }

  // A person's report still reaches the fix agent when triage itself fails; only auto-detected noise waits for a
  // working diagnosis. A report marked as a test never dispatches.
  const sendToFixAgent = opts.context?.test !== true && (verdict.is_code_bug || (triageError !== null && !auto))
  let dispatched = false
  if (sendToFixAgent && process.env.GITHUB_DISPATCH_TOKEN) {
    dispatched = await dispatchAutofix(reportId, opts, verdict.probable_cause, trace).catch((e) => {
      console.error('[bugs] dispatch failed:', e instanceof Error ? e.message : e)
      return false
    })
  } else if (sendToFixAgent) {
    console.error('[bugs] GITHUB_DISPATCH_TOKEN is not set: report', reportId, 'triaged but not sent to the fix agent')
  }

  const { error } = await db
    .from('bug_reports')
    .update({
      severity: verdict.severity,
      probable_cause: verdict.probable_cause,
      is_code_bug: verdict.is_code_bug,
      status: dispatched ? 'dispatched' : 'triaged',
      github_dispatched: dispatched,
      autofix_attempts: dispatched ? 1 : 0,
    })
    .eq('id', reportId)
  if (error) console.error('[bugs] triage write failed:', error.message)
}

/** The repository_dispatch payload. client_payload is capped at 10 keys by GitHub. */
export function dispatchPayload(
  reportId: string,
  opts: BugReportInput,
  diagnosis: string,
  trace: string | null,
  retry?: { attempt: number; feedback: string },
) {
  return {
    event_type: 'shift-autofix',
    client_payload: {
      bug_id: reportId,
      // The whole report: the reviewer checks the fix against everything in it.
      description: opts.description.slice(0, 3000),
      route: opts.route ?? 'unknown',
      diagnosis: diagnosis.slice(0, 500),
      role: opts.role,
      auto: opts.context?.auto === true,
      build: String(opts.context?.build ?? ''),
      // The monitor's detail rides at the top of the trace (the 10-key cap).
      trace: [detailLine(opts), trace ?? ''].filter(Boolean).join('\n').slice(0, 2200),
      attempt: retry?.attempt ?? 1,
      feedback: (retry?.feedback ?? '').slice(0, 2000),
    },
  }
}

export const AUTOFIX_REPO = process.env.GITHUB_AUTOFIX_REPO || 'tallman-a11y/surgeshift'

/**
 * Fire the GitHub fix agent. `retry.feedback` carries the reviewer's reason after a rejection, or the part of the
 * report a merged fix left open.
 */
export async function dispatchAutofix(
  reportId: string,
  opts: BugReportInput,
  diagnosis: string,
  trace: string | null,
  retry?: { attempt: number; feedback: string },
): Promise<boolean> {
  const res = await fetch(`https://api.github.com/repos/${AUTOFIX_REPO}/dispatches`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.GITHUB_DISPATCH_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(dispatchPayload(reportId, opts, diagnosis, trace, retry)),
  })
  if (res.status !== 204) console.error('[bugs] GitHub dispatch answered', res.status, (await res.text().catch(() => '')).slice(0, 200))
  return res.status === 204
}
