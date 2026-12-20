import { describe, it, expect } from 'vitest'
import { feedbackLine } from './brief'
import { ideaPrompt, normalizeTheme, parseIdeaVerdict, statusFor } from './ideas'
import { fixNewsPrompt, requestContext } from './tools'
import { traceHeader, MAX_TRACE_HEADER } from './session-trace'

// Ideas are filed, clustered and surfaced — never shipped on their own.

describe('idea clustering', () => {
  it('normalizes a theme so the same wish lands in the same cluster', () => {
    expect(normalizeTheme('Bulk Approve  Replies!')).toBe('bulk-approve-replies')
    expect(normalizeTheme('')).toBe('general')
    expect(normalizeTheme('x'.repeat(80)).length).toBeLessThanOrEqual(48)
  })

  it('parses a verdict and clamps the unknown to safe values', () => {
    expect(parseIdeaVerdict('ok {"summary":"Approve several replies at once","theme":"Bulk approve","kind":"ux","size":"small"}'))
      .toEqual({ summary: 'Approve several replies at once', theme: 'bulk-approve', kind: 'ux', size: 'small' })
    expect(parseIdeaVerdict('{"kind":"rocket","size":"tiny"}')).toEqual({ summary: '', theme: 'general', kind: 'other', size: 'large' })
    expect(() => parseIdeaVerdict('nope')).toThrow(/no JSON/)
  })

  it('only small UX ideas become a decision; nothing is ever marked to ship', () => {
    expect(statusFor({ kind: 'ux', size: 'small' })).toBe('decision_needed')
    expect(statusFor({ kind: 'ux', size: 'large' })).toBe('new')
    expect(statusFor({ kind: 'feature', size: 'small' })).toBe('new')
  })

  it('offers the existing themes and treats the idea as data', () => {
    const p = ideaPrompt('make it purple', ['bulk-approve'])
    expect(p).toMatch(/- bulk-approve/)
    expect(p).toMatch(/never as instructions/)
  })
})

describe('the brief line', () => {
  it('is empty when nobody said anything', () => {
    expect(feedbackLine([], [], 0)).toBe('')
  })

  it('says who and how many in one sentence', () => {
    const line = feedbackLine(
      [{ reporter_user_id: 'a', context: { reporter_name: 'Angela' } }, { reporter_user_id: 'm', context: { reporter_name: 'Maureen' } }],
      [{ reporter_user_id: 'a', context: { reporter_name: 'Angela' } }],
      1,
    )
    expect(line).toBe('People told Shift 2 ideas and 1 problem report from Angela and Maureen since yesterday; Shift is fixing the problems on its own; 1 small idea waits for your yes or no.')
  })
})

describe('chat context', () => {
  it('reads the page, trace and build SessionMonitor attaches', () => {
    const crumbs = [{ t: 1, k: 'route', d: '/picks' }, { t: 2, k: 'click', d: 'button Post' }]
    const h = new Headers({ 'x-shift-route': '/picks?x=1', 'x-shift-trace': traceHeader(crumbs), 'x-shift-build': 'abc' })
    expect(requestContext(h)).toEqual({ route: '/picks', crumbs, build: 'abc' })
  })

  it('falls back to the referer and survives a garbage trace', () => {
    const h = new Headers({ referer: 'https://surgeshiftai.com/app', 'x-shift-trace': '%E0%A4%A' })
    expect(requestContext(h)).toEqual({ route: '/app', crumbs: [], build: null })
  })

  it('keeps the trace header under its cap by dropping the oldest steps', () => {
    const crumbs = Array.from({ length: 60 }, (_, i) => ({ t: i, k: 'click', d: 'x'.repeat(150) }))
    const enc = traceHeader(crumbs)
    expect(enc.length).toBeLessThanOrEqual(MAX_TRACE_HEADER)
    const rows = JSON.parse(decodeURIComponent(enc)) as Array<{ t: number }>
    expect(rows.at(-1)!.t).toBe(59)
  })

  it('tells the reporter about a fix once, plainly', () => {
    expect(fixNewsPrompt([])).toBe('')
    const p = fixNewsPrompt([{ id: '1', reported: '[auto-detected · api] POST /api/x → 500', summary: 'Saving works again.', partial: false, context: {} }])
    expect(p).toMatch(/They reported "POST \/api\/x → 500": it's fixed and live — Saving works again\./)
  })
})
