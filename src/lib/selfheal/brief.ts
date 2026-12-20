import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * The morning brief's ONE line about what people told Shift (Tyler 2026-12-19: ideas surface in the developer
 * command center, and at most one line in the existing brief — no new email). It never causes a brief to send on
 * its own; it rides along when there's already something to send.
 */

type Row = { reporter_user_id: string | null; context: Record<string, unknown> | null }

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`
}

export function feedbackLine(ideas: Row[], reports: Row[], decisions: number): string {
  if (!ideas.length && !reports.length && !decisions) return ''
  const names = [...new Set([...ideas, ...reports].map((r) => r.context?.reporter_name).filter((n): n is string => typeof n === 'string' && !!n))]
  const parts: string[] = []
  if (ideas.length) parts.push(plural(ideas.length, 'idea'))
  if (reports.length) parts.push(plural(reports.length, 'problem report'))
  const who = names.length ? ` from ${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]}` : ''
  const head = parts.length ? `People told Shift ${parts.join(' and ')}${who} since yesterday` : ''
  const tail = [
    reports.length ? 'Shift is fixing the problems on its own' : '',
    decisions ? `${plural(decisions, 'small idea')} ${decisions === 1 ? 'waits' : 'wait'} for your yes or no` : '',
  ].filter(Boolean)
  return [head, ...tail].filter(Boolean).join('; ') + '.'
}

export async function teamFeedbackLine(db: SupabaseClient, since: string): Promise<string> {
  try {
    const [ideas, reports, decisions] = await Promise.all([
      db.from('product_ideas').select('reporter_user_id, context').gte('created_at', since).limit(200),
      // People's reports only: the session monitor's auto reports are the pipeline's business.
      db.from('bug_reports').select('reporter_user_id, context').gte('created_at', since).or('context->>auto.is.null,context->>auto.neq.true').limit(200),
      db.from('product_ideas').select('id', { count: 'exact', head: true }).eq('status', 'decision_needed'),
    ])
    const notTest = (r: Row) => r.context?.test !== true
    return feedbackLine(
      ((ideas.data ?? []) as Row[]).filter(notTest),
      ((reports.data ?? []) as Row[]).filter(notTest),
      decisions.count ?? 0,
    )
  } catch {
    return ''
  }
}
