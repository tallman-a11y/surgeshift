import { describe, it, expect, vi, beforeEach } from 'vitest'

// The self-healing intake must never fail silently: RealShift's triage failed every call for 18 days (a bad model
// name), the catch swallowed it, and no report reached the fix agent. And nothing here may email anyone
// (Tyler 2026-12-19: report mail was burning Resend credits).

const { updates, inserts, create } = vi.hoisted(() => ({
  updates: [] as Record<string, unknown>[],
  inserts: [] as Record<string, unknown>[],
  create: vi.fn(),
}))
vi.mock('@anthropic-ai/sdk', () => ({ default: class { messages = { create } } }))
vi.mock('next/server', () => ({ after: (fn: () => unknown) => { void fn() } }))
vi.mock('@/lib/supabase/service', () => {
  const chain = () => {
    const q: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'gte', 'order', 'limit']) q[m] = () => q
    q.maybeSingle = async () => ({ data: null })
    q.single = async () => ({ data: { id: 'rep-1' }, error: null })
    q.insert = (row: Record<string, unknown>) => { inserts.push(row); return q }
    q.update = (row: Record<string, unknown>) => { updates.push(row); return q }
    q.then = (res: (v: { data: unknown[]; error: null }) => unknown) => res({ data: [], error: null })
    return q
  }
  return { createServiceClient: () => ({ from: () => chain() }) }
})

import { cleanRoute, dispatchPayload, fileBugReport, formatTrace, parseTriage, triagePrompt } from './bugs'

const flush = () => new Promise((r) => setTimeout(r, 20))

beforeEach(() => {
  updates.length = 0
  inserts.length = 0
  create.mockReset()
  process.env.GITHUB_DISPATCH_TOKEN = 'test'
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })))
})

describe('bug triage', () => {
  it("records a failed triage on the report and still sends a person's report to the fix agent", async () => {
    create.mockRejectedValue(new Error('model: claude-opus-5 not found'))
    await fileBugReport({ userId: 'u1', role: 'member', description: "The Post button doesn't do anything" })
    await flush()
    const row = updates.at(-1)!
    expect(String(row.probable_cause)).toMatch(/^Triage failed: model: claude-opus-5 not found/)
    expect(row.status).toBe('dispatched')
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/repos/tallman-a11y/surgeshift/dispatches'), expect.anything())
  })

  it('does not send auto-detected noise to the fix agent when triage fails', async () => {
    create.mockRejectedValue(new Error('boom'))
    await fileBugReport({ userId: 'u1', role: 'owner', description: '[auto-detected · freeze] UI froze', context: { auto: true } })
    await flush()
    expect(updates.at(-1)!.status).toBe('triaged')
    expect(fetch).not.toHaveBeenCalled()
  })

  it("dispatches a triaged code bug with the model's diagnosis", async () => {
    create.mockResolvedValue({ content: [{ type: 'text', text: '{"severity":"high","probable_cause":"Picks page drops the draft","is_code_bug":true}' }] })
    await fileBugReport({ userId: 'u1', role: 'owner', description: 'draft lost' })
    await flush()
    expect(updates.at(-1)).toMatchObject({ severity: 'high', probable_cause: 'Picks page drops the draft', status: 'dispatched', autofix_attempts: 1 })
  })

  it('never dispatches a self-test report, even when triage calls it a code bug', async () => {
    create.mockResolvedValue({ content: [{ type: 'text', text: '{"severity":"low","probable_cause":"x","is_code_bug":true}' }] })
    await fileBugReport({ userId: 'u1', role: 'owner', description: '[shift-selftest] nothing is broken', context: { test: true } })
    await flush()
    expect(updates.at(-1)).toMatchObject({ status: 'triaged', github_dispatched: false })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('without a dispatch token: triaged, not dispatched, and no email goes anywhere', async () => {
    delete process.env.GITHUB_DISPATCH_TOKEN
    create.mockResolvedValue({ content: [{ type: 'text', text: '{"severity":"low","probable_cause":"x","is_code_bug":true}' }] })
    await fileBugReport({ userId: 'u1', role: 'owner', description: 'something' })
    await flush()
    expect(updates.at(-1)).toMatchObject({ status: 'triaged', github_dispatched: false })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('files the report with the exact family columns', async () => {
    create.mockResolvedValue({ content: [{ type: 'text', text: '{"severity":"low","probable_cause":"x","is_code_bug":false}' }] })
    await fileBugReport({ userId: 'u1', role: 'member', description: 'd', route: '/picks', context: { a: 1 }, fingerprint: 'api:x' })
    expect(Object.keys(inserts[0]).sort()).toEqual(['context', 'description', 'reporter_role', 'reporter_user_id', 'route'])
    expect(inserts[0].context).toEqual({ a: 1, fingerprint: 'api:x' })
  })
})

describe('triage parsing, prompt and the dispatch payload', () => {
  it('clamps a malformed verdict to safe values', () => {
    expect(parseTriage('sure: {"severity":"apocalyptic","probable_cause":"","is_code_bug":"yes"}')).toEqual({ severity: 'medium', probable_cause: 'Untriaged', is_code_bug: false })
    expect(() => parseTriage('no json here')).toThrow(/no JSON/)
  })

  it('names SurgeShift and who reported it', () => {
    const p = triagePrompt({ userId: 'u', role: 'member', description: 'x', route: '/picks' }, null)
    expect(p).toMatch(/SurgeShift/)
    expect(p).toMatch(/team member/)
    expect(p).toMatch(/Route: \/picks/)
  })

  it("stays within GitHub's 10-key client_payload cap and caps the long fields", () => {
    const p = dispatchPayload('id-1', { userId: null, role: 'owner', description: 'x'.repeat(5000), context: { auto: true, build: 'abc', detail: { ms: 3000 } } }, 'd'.repeat(900), 't'.repeat(5000))
    expect(Object.keys(p.client_payload)).toHaveLength(10)
    expect(p.client_payload.description).toHaveLength(3000)
    expect(p.client_payload.diagnosis).toHaveLength(500)
    expect(p.client_payload.trace.length).toBeLessThanOrEqual(2200)
    expect(p.client_payload.trace.startsWith('Monitor detail:')).toBe(true)
    expect(p.client_payload.auto).toBe(true)
  })

  it('renders a trace relative to its last step', () => {
    expect(formatTrace([{ t: 1000, k: 'route', d: '/dashboard' }, { t: 13000, k: 'click', d: 'button Save' }])).toBe('-12s  route: /dashboard\n  0s  click: button Save')
    expect(formatTrace([])).toBeNull()
  })

  it('keeps a route to a bare path and never lets an unsubscribe token travel', () => {
    expect(cleanRoute('/picks?x=1#y')).toBe('/picks')
    expect(cleanRoute('/u/abc.def-123')).toBe('/u/[token]')
    expect(cleanRoute('https://evil.example/x')).toBeNull()
    expect(cleanRoute('//evil.example')).toBeNull()
    expect(cleanRoute(42)).toBeNull()
  })
})
