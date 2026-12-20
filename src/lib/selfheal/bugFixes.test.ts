import { describe, it, expect, vi, beforeEach } from 'vitest'

// The end of the self-healing pipeline: a live fix is recorded exactly once with a plain summary Shift tells the
// reporter; a partial fix is never called fixed; a rejected fix goes back to the agent once; a decision is
// recorded for Tyler. No email anywhere.

const h = vi.hoisted(() => ({
  report: null as Record<string, unknown> | null,
  updates: [] as Record<string, unknown>[],
  ors: [] as string[],
  claimed: true,
  dispatch: vi.fn(async () => true),
}))

vi.mock('@/lib/selfheal/bugs', () => ({ dispatchAutofix: h.dispatch, formatTrace: () => null }))
vi.mock('@/lib/supabase/service', () => {
  const chain = () => {
    const q: Record<string, unknown> = {}
    let isUpdate = false
    for (const m of ['select', 'eq', 'neq']) q[m] = () => q
    q.or = (f: string) => { h.ors.push(f); return q }
    q.update = (row: Record<string, unknown>) => { isUpdate = true; h.updates.push(row); return q }
    q.maybeSingle = async () => (isUpdate ? { data: h.claimed ? { id: 'r1' } : null } : { data: h.report })
    q.then = (res: (v: { error: null }) => unknown) => res({ error: null })
    return q
  }
  return { createServiceClient: () => ({ from: () => chain() }) }
})

import { handleAutofixResult, reporterSummary } from './bugFixes'

const RID = '8a7116dc-30da-40da-9947-c079e6e0d232'

beforeEach(() => {
  h.report = { id: RID, reporter_user_id: 'u1', reporter_role: 'member', route: '/picks', description: "the Post button doesn't work", context: { told_in_chat_at: 'earlier', reporter_name: 'Angela' }, probable_cause: 'x', autofix_attempts: 1 }
  h.updates.length = 0
  h.ors.length = 0
  h.claimed = true
  h.dispatch.mockClear()
  process.env.GITHUB_DISPATCH_TOKEN = 'test'
})

describe('reporterSummary', () => {
  it('strips links and markup and ends with a full stop', () => {
    expect(reporterSummary('The **Post** button now posts — see https://github.com/x/y/pull/1')).toBe('The Post button now posts — see.')
    expect(reporterSummary('')).toBe('The problem you reported has been fixed.')
    expect(reporterSummary('x'.repeat(400)).length).toBeLessThanOrEqual(221)
  })
})

describe('handleAutofixResult', () => {
  it('live: marks the report fixed once, with a summary, and clears the "told" mark so Shift says so', async () => {
    const r = await handleAutofixResult({ reportId: RID, outcome: 'live', summary: 'The Post button posts again', link: 'https://github.com/tallman-a11y/surgeshift/pull/3' })
    expect(r.body).toEqual({ fixed: true })
    const row = h.updates[0]
    expect(row).toMatchObject({ status: 'fixed', fix_summary: 'The Post button posts again.', fix_pr_url: 'https://github.com/tallman-a11y/surgeshift/pull/3' })
    expect((row.context as Record<string, unknown>).told_in_chat_at).toBeUndefined()
    expect((row.context as Record<string, unknown>).reporter_name).toBe('Angela')
  })

  it('live twice: the second run changes nothing', async () => {
    h.claimed = false
    const r = await handleAutofixResult({ reportId: RID, outcome: 'live', summary: 'fixed it now' })
    expect(r.body).toEqual({ already: 'fixed' })
  })

  it('live with something left: never called fixed, and the rest goes back to the fix agent', async () => {
    const r = await handleAutofixResult({ reportId: RID, outcome: 'live', summary: 'Posting works', remaining: 'The copy button is still broken', link: 'https://github.com/tallman-a11y/surgeshift/pull/4' })
    expect(r.body).toMatchObject({ partial: true, retried: true, attempt: 2 })
    expect(h.updates.some((u) => u.status === 'fixed')).toBe(false)
    expect(h.dispatch).toHaveBeenCalledOnce()
    const retry = (h.dispatch.mock.calls[0] as unknown[])[4] as { attempt: number; feedback: string }
    expect(retry.attempt).toBe(2)
    expect(retry.feedback).toMatch(/Still to fix: The copy button/)
    expect(h.ors[0]).toBe('fix_pr_url.is.null,fix_pr_url.neq."https://github.com/tallman-a11y/surgeshift/pull/4"')
  })

  it('live with something left after the last attempt: partly_fixed', async () => {
    h.report!.autofix_attempts = 3
    const r = await handleAutofixResult({ reportId: RID, outcome: 'live', summary: 'Posting works', remaining: 'copy still broken' })
    expect(r.body).toMatchObject({ partial: true, retried: false })
    expect(h.updates.at(-1)).toEqual({ status: 'partly_fixed' })
  })

  it('rejected: one more try with the reason, then fix_failed', async () => {
    const first = await handleAutofixResult({ reportId: RID, outcome: 'rejected', reason: 'touches too much' })
    expect(first.body).toEqual({ retried: true, attempt: 2 })
    h.report!.autofix_attempts = 2
    const second = await handleAutofixResult({ reportId: RID, outcome: 'rejected', reason: 'still wrong' })
    expect(second.body).toEqual({ retried: false })
    expect(h.updates.at(-1)).toMatchObject({ status: 'fix_failed' })
  })

  it('decision: needs_decision, with the question kept for the command center', async () => {
    await handleAutofixResult({ reportId: RID, outcome: 'decision', question: 'Should members connect accounts?', link: 'https://github.com/tallman-a11y/surgeshift/issues/5' })
    const row = h.updates.at(-1)!
    expect(row.status).toBe('needs_decision')
    expect((row.context as { autofix_last: { question: string } }).autofix_last.question).toBe('Should members connect accounts?')
  })

  it('an unknown report is a 404', async () => {
    h.report = null
    expect((await handleAutofixResult({ reportId: RID, outcome: 'no_fix' })).status).toBe(404)
  })
})
