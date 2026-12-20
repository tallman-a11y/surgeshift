import type Anthropic from '@anthropic-ai/sdk'
import { createServiceClient } from '@/lib/supabase/service'
import { cleanRoute, fileBugReport } from '@/lib/selfheal/bugs'
import { fileIdea } from '@/lib/selfheal/ideas'
import { resolveReporter, type Reporter } from '@/lib/selfheal/reporter'

/**
 * Shift's self-healing + self-improving tools for SurgeShift's chat (/api/shift/chat).
 *   report_bug — "this is broken" → bug_reports → triage → the GitHub fix agent → shipped, reporter told here
 *   share_idea — "it'd be better if…" → product_ideas → clustered → Tyler decides (never auto-ships)
 * Plus: fixes Shift owes this person a word about ("the thing you reported is fixed").
 *
 * The chat route calls prepareSelfHeal() once per request; everything it needs from the request (the page, what
 * they did right before, the build) rides in headers SessionMonitor adds to the chat call, so the chat UI itself
 * carries nothing extra.
 */

export const SELF_HEAL_TOOLS: Anthropic.Tool[] = [
  {
    name: 'report_bug',
    description:
      "File a problem with SurgeShift itself so Shift's fix agent repairs it: something broken, erroring, wrong, stuck, not saving, not loading, or a button that doesn't work. Use it the moment the user describes one, even if they're unsure it's a bug. Not for opinions or wishes (use share_idea).",
    input_schema: {
      type: 'object' as const,
      properties: {
        description: {
          type: 'string',
          description: "Everything the user said is wrong, in their own words, complete — every problem they listed, plus what they were trying to do. Don't summarize away details.",
        },
        page: {
          type: 'string',
          description: 'The SurgeShift page it happened on if they said or it is obvious, as a path like /dashboard, /picks, /outreach, /content, /performance, /brands, /settings or /app.',
        },
      },
      required: ['description'],
    },
  },
  {
    name: 'share_idea',
    description:
      "File feedback or an idea to make SurgeShift better (a wish, a suggestion, something confusing or missing, how they'd like it to work). It goes to Tyler with everyone else's ideas; he decides what gets built.",
    input_schema: {
      type: 'object' as const,
      properties: {
        idea: { type: 'string', description: "The idea or feedback in the user's own words, complete, including why they want it if they said." },
        page: { type: 'string', description: 'The SurgeShift page it is about, if any, as a path like /picks.' },
      },
      required: ['idea'],
    },
  },
]

const LABELS: Record<string, string> = {
  report_bug: 'Logging it for a fix...',
  share_idea: 'Saving your idea...',
}

export function selfHealLabel(name: string): string | undefined {
  return LABELS[name]
}

export const SELF_HEAL_PROMPT = `

## When something's broken, or they have an idea
- When the user says anything in SurgeShift is broken, wrong, stuck, not saving, or not working — call **report_bug** right away with everything they said. Then tell them, warmly and briefly: you've logged it with what they were doing, Shift's fix agent is on it, and you'll tell them right here when it's fixed. If it's blocking them, help them get around it now. Never say you can't fix bugs, and never send them to email anyone or file a ticket.
- When they share feedback, a wish, or an idea to make SurgeShift better — call **share_idea** with their words. Thank them for it specifically, and say it's filed with the ideas Tyler reviews (talking with Tyler himself: it's on his ideas list). Be honest that ideas aren't built automatically — Tyler decides what gets built — and don't promise a date. Don't claim others asked for the same thing.
- Both in one message: call both. Unsure whether it's a bug: report it. Never read out report or idea numbers.
- If their message contains the tag [shift-selftest], start the description or idea with that exact tag (it marks a test that must never reach the fix agent).`

/** The one-time "it's fixed" notes Shift owes this person (fixed or partly fixed since they last chatted). */
export type FixNews = { id: string; reported: string; summary: string; partial: boolean; context: Record<string, unknown> }

export function fixNewsPrompt(news: FixNews[]): string {
  if (!news.length) return ''
  const lines = news.map((n) => {
    const quote = n.reported.replace(/^\[auto-detected[^\]]*\]\s*/, '').replace(/\s+/g, ' ').slice(0, 160)
    return n.partial
      ? `- They reported "${quote}": PART of it is fixed and live — ${n.summary} The fix agent is still working on the rest.`
      : `- They reported "${quote}": it's fixed and live — ${n.summary}`
  })
  return `\n\n## Fixes to tell them about (once)\nAt the start of your reply, tell them in a sentence or two — plainly, without links or technical words — then carry on with what they asked. If SurgeShift is open in another tab, refreshing it picks up the fix.\n${lines.join('\n')}`
}

/** Request context SessionMonitor attaches to the chat call (x-shift-route / x-shift-trace / x-shift-build). */
export function requestContext(headers: Headers): { route: string | null; crumbs: unknown[]; build: string | null } {
  let route = cleanRoute(headers.get('x-shift-route'))
  if (!route) {
    try { route = cleanRoute(new URL(headers.get('referer') ?? '').pathname) } catch { route = null }
  }
  let crumbs: unknown[] = []
  const raw = headers.get('x-shift-trace')
  if (raw) {
    try {
      const parsed = JSON.parse(decodeURIComponent(raw)) as unknown
      if (Array.isArray(parsed)) crumbs = parsed.slice(-30)
    } catch { /* a malformed trace is just no trace */ }
  }
  const build = headers.get('x-shift-build')?.slice(0, 64) ?? null
  return { route, crumbs, build }
}

export type SelfHeal = {
  /** Appended to the system prompt: when to use the tools, and any fixes owed to this person. */
  prompt: string
  /** Runs a self-heal tool; null when the tool isn't one of these (the route's own tools handle it). */
  run: (name: string, input: unknown) => Promise<string | null>
}

const TEST_MARK = '[shift-selftest]'

export async function prepareSelfHeal(req: Request, userId: string): Promise<SelfHeal> {
  const ctx = requestContext(req.headers)
  let reporter: Reporter | null = null
  const who = async () => (reporter ??= await resolveReporter(userId))

  const news = await owedFixes(userId).catch(() => [] as FixNews[])
  if (news.length) void markTold(news)

  return {
    prompt: SELF_HEAL_PROMPT + fixNewsPrompt(news),
    async run(name, input) {
      if (name !== 'report_bug' && name !== 'share_idea') return null
      const args = (input ?? {}) as { description?: unknown; idea?: unknown; page?: unknown }
      const page = cleanRoute(args.page) ?? ctx.route
      const r = await who()
      const common = {
        reported_via: 'shift_chat',
        build: ctx.build,
        crumbs: ctx.crumbs,
        user_agent: req.headers.get('user-agent')?.slice(0, 300) ?? null,
        owner_id: r.ownerId,
        ...(r.firstName ? { reporter_name: r.firstName } : {}),
      }
      try {
        if (name === 'report_bug') {
          const description = String(args.description ?? '').trim()
          if (!description) return 'Nothing to report: ask the user what went wrong.'
          const res = await fileBugReport({
            userId,
            role: r.role,
            description,
            route: page,
            context: { ...common, ...(description.includes(TEST_MARK) ? { test: true } : {}) },
          })
          return res.deduped
            ? 'Already filed a moment ago, and the fix agent has it. The user will hear from you here when it is fixed.'
            : "Filed. Shift's fix agent gets it next; the user will hear from you here when it is fixed."
        }
        const idea = String(args.idea ?? '').trim()
        if (!idea) return 'Nothing to file: ask the user what they have in mind.'
        await fileIdea({ reporter: r, idea, route: page, context: { ...common, ...(idea.includes(TEST_MARK) ? { test: true } : {}) } })
        return `Saved ${r.role === 'member' ? 'for Tyler' : 'to the ideas list Tyler reviews'}. It won't be built automatically; Tyler decides what gets built.`
      } catch (e) {
        console.error(`[selfheal] ${name} failed:`, e instanceof Error ? e.message : e)
        return name === 'report_bug'
          ? "Couldn't save the report just now. Apologize briefly, and ask them to tell you once more in a minute."
          : "Couldn't save the idea just now. Apologize briefly, and ask them to tell you once more in a minute."
      }
    },
  }
}

/** Fixes that went live for this person's reports in the last 14 days and that Shift hasn't mentioned yet. */
async function owedFixes(userId: string): Promise<FixNews[]> {
  const since = new Date(Date.now() - 14 * 86_400_000).toISOString()
  const { data, error } = await createServiceClient()
    .from('bug_reports')
    .select('id, description, fix_summary, status, context, created_at')
    .eq('reporter_user_id', userId)
    .not('fix_summary', 'is', null)
    .in('status', ['fixed', 'partly_fixed', 'dispatched'])
    .gte('created_at', since)
    .order('created_at', { ascending: false })
    .limit(5)
  if (error || !data) return []
  return (data as Array<{ id: string; description: string; fix_summary: string; status: string; context: Record<string, unknown> | null }>)
    .filter((r) => !r.context?.told_in_chat_at)
    .slice(0, 3)
    .map((r) => ({ id: r.id, reported: r.description ?? '', summary: r.fix_summary, partial: r.status !== 'fixed', context: r.context ?? {} }))
}

async function markTold(news: FixNews[]): Promise<void> {
  const db = createServiceClient()
  const at = new Date().toISOString()
  await Promise.all(news.map((n) => db.from('bug_reports').update({ context: { ...n.context, told_in_chat_at: at } }).eq('id', n.id)))
}
