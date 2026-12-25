import { beforeEach, describe, expect, it, vi } from 'vitest'

// ── a tiny in-memory supabase: enough of the query builder for the catalog's paths ──────────────
type Row = Record<string, unknown>
const tables: Record<string, Row[]> = {}
const pick = (r: Row, path: string) => {
  const m = path.match(/^(\w+)->>(\w+)$/)
  return m ? String(((r[m[1]] ?? {}) as Row)[m[2]] ?? '') : r[path]
}

function query(table: string) {
  const filters: Array<(r: Row) => boolean> = []
  let op: 'select' | 'update' | 'delete' | 'insert' = 'select'
  let values: Row | Row[] = {}
  let head = false
  let limit = Infinity
  let single: 'one' | 'maybe' | null = null
  const rows = () => (tables[table] ??= [])
  const b = {
    select(_cols?: string, opts?: { count?: string; head?: boolean }) { if (op === 'select') head = !!opts?.head; return b },
    eq(k: string, v: unknown) { filters.push((r) => pick(r, k) === v); return b },
    in(k: string, v: unknown[]) { filters.push((r) => v.includes(pick(r, k))); return b },
    gte(k: string, v: string) { filters.push((r) => String(r[k] ?? '') >= v); return b },
    order() { return b },
    limit(n: number) { limit = n; return b },
    update(v: Row) { op = 'update'; values = v; return b },
    delete() { op = 'delete'; return b },
    insert(v: Row | Row[]) { op = 'insert'; values = v; return b },
    maybeSingle() { single = 'maybe'; return b },
    single() { single = 'one'; return b },
    then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) { return Promise.resolve(run()).then(res, rej) },
  }
  function run() {
    if (op === 'insert') {
      const list = (Array.isArray(values) ? values : [values]).map((v) => ({ id: crypto.randomUUID(), created_at: new Date().toISOString(), ...v }))
      rows().push(...list)
      return { data: single ? list[0] : list, error: null }
    }
    const hit = rows().filter((r) => filters.every((f) => f(r)))
    if (op === 'update') { hit.forEach((r) => Object.assign(r, values)); return { data: null, error: null } }
    if (op === 'delete') { tables[table] = rows().filter((r) => !hit.includes(r)); return { data: null, error: null } }
    const got = hit.slice(0, limit).map((r) => structuredClone(r)) // a copy, like a real response
    if (head) return { data: null, count: hit.length, error: null }
    if (single) return got[0] ? { data: got[0], error: null } : { data: null, error: single === 'one' ? { message: 'no rows' } : null }
    return { data: got, count: hit.length, error: null }
  }
  return b
}

const OWNER = '11111111-1111-4111-8111-111111111111'
const TESTER = '22222222-2222-4222-8222-222222222222'
const fakeDb = (uid: string, email: string) => ({
  from: (t: string) => query(t),
  auth: { getUser: async () => ({ data: { user: { id: uid, email, app_metadata: {} } } }) },
})
const admin = { from: (t: string) => query(t) }

vi.mock('@/lib/supabase/service', () => ({ createServiceClient: () => admin }))

import { ActError, isActKey, runDef, validate, obj, type Ctx, type Def } from './kit'
import { personaRefusal } from './personas'
import { catalog, runAction, runUndo } from './catalog'

const ctxFor = (key: 'owner' | 'tester'): Ctx => {
  const uid = key === 'owner' ? OWNER : TESTER
  const email = key === 'owner' ? 't.allman@allshiftai.com' : 't.allman+tester@allshiftai.com'
  return {
    persona: { key, userId: uid, email, label: key === 'owner' ? 'Tyler' : 'Tester', test: key === 'tester' },
    db: fakeDb(uid, email) as never, admin: admin as never, today: '2026-12-19',
  }
}

const BRAND = '33333333-3333-4333-8333-333333333333'
const TBRAND = '44444444-4444-4444-8444-444444444444'
const OPP = '55555555-5555-4555-8555-555555555555'
const TOPP = '66666666-6666-4666-8666-666666666666'

beforeEach(() => {
  for (const k of Object.keys(tables)) delete tables[k]
  tables.brands = [
    { id: BRAND, user_id: OWNER, name: 'RealShift', url: 'https://realshiftapp.com', active: true, subreddits: [], created_at: '2026-01-01' },
    { id: TBRAND, user_id: TESTER, name: 'Shift Command test brand', url: 'https://example.com', active: false, subreddits: [], created_at: '2026-12-19' },
  ]
  tables.opportunities = [
    { id: OPP, brand_id: BRAND, platform: 'reddit', title: 'A real thread', subreddit: 'landlord', status: 'pending', drafted_reply: 'Draft', thread_url: 'https://reddit.com/r/landlord/comments/abc/x', score: 80 },
    { id: TOPP, brand_id: TBRAND, platform: 'reddit', title: '[Test] thread', subreddit: 'shiftcommandtest', status: 'pending', drafted_reply: 'Test draft', thread_url: 'https://example.com/shift-command-test/1', score: 60 },
  ]
  tables.workspace_members = [{ member_id: 'm1', owner_id: OWNER }]
  tables.shift_feedback = []
  // The owner has said yes to "Help Shift learn"; without it no signal is written at all.
  tables.learning_consent = [{ user_id: OWNER, learn_answer: 'yes' }]
})

describe('act door key', () => {
  const secret = 'x'.repeat(40)
  it('accepts the key alone or as Bearer, and fails closed', () => {
    expect(isActKey(secret, secret)).toBe(true)
    expect(isActKey(`Bearer ${secret}`, secret)).toBe(true)
    expect(isActKey('nope', secret)).toBe(false)
    expect(isActKey(secret, '')).toBe(false)
    expect(isActKey('short', 'short')).toBe(false)
    expect(isActKey(null, secret)).toBe(false)
  })
})

describe('input schemas', () => {
  const s = obj({ id: { type: 'string', title: 'Id', format: 'uuid' }, n: { type: 'integer', title: 'N', minimum: 1, maximum: 5 }, on: { type: 'boolean', title: 'On' } }, ['id'])
  it('checks types, formats, ranges and unknown keys', () => {
    expect(validate(s, { id: OPP, n: 3, on: true })).toEqual({ id: OPP, n: 3, on: true })
    expect(() => validate(s, {})).toThrow('id: required')
    expect(() => validate(s, { id: 'abc' })).toThrow('must be a uuid')
    expect(() => validate(s, { id: OPP, n: 9 })).toThrow('at most 5')
    expect(() => validate(s, { id: OPP, n: 1.5 })).toThrow('whole number')
    expect(() => validate(s, { id: OPP, extra: 1 })).toThrow('not an input')
    expect(() => validate(s, [])).toThrow('must be an object')
  })
})

describe('personas', () => {
  const ok = { exists: true, member: false, flagged: true, liveBrands: 0 }
  it('never uses App Review, a member, an unflagged or a live test account', () => {
    expect(personaRefusal('owner', 'appreview@allshiftai.com', ok)).toMatch(/App Review/)
    expect(personaRefusal('owner', 't.allman@allshiftai.com', ok)).toBeNull()
    expect(personaRefusal('owner', 't.allman@allshiftai.com', { ...ok, member: true })).toMatch(/member/)
    expect(personaRefusal('tester', 't.allman+tester@allshiftai.com', ok)).toBeNull()
    expect(personaRefusal('tester', 'someone@gmail.com', ok)).toMatch(/Tyler/)
    expect(personaRefusal('tester', 't.allman+tester@allshiftai.com', { ...ok, flagged: false })).toMatch(/marked/)
    expect(personaRefusal('tester', 't.allman+tester@allshiftai.com', { ...ok, liveBrands: 1 })).toMatch(/paused/)
    expect(personaRefusal('tester', 't.allman+tester@allshiftai.com', { ...ok, exists: false })).toMatch(/no SurgeShift test account/)
  })
})

describe('catalog', () => {
  it('lists typed actions with risk classes; posting is confirm-only and off for the tester', () => {
    const c = catalog()
    expect(c.product).toBe('surgeshift')
    const by = Object.fromEntries(c.actions.map((a) => [a.name, a]))
    expect(by['opportunity.post']).toMatchObject({ risk: 'confirm', tester: 'no', undo: null })
    expect(by['opportunity.dismiss']).toMatchObject({ risk: 'write', undo: 'opportunity.restore' })
    expect(c.actions.filter((a) => a.risk === 'read').length).toBe(6)
    for (const a of c.actions) expect(a.input.additionalProperties).toBe(false)
  })

  it('returns the preview until a confirm action is confirmed', async () => {
    let ran = 0
    const defs: Def[] = [{ name: 'x.go', title: 'Go', summary: 'Does it.', risk: 'confirm', tester: 'yes', input: obj(), preview: async () => 'Exactly this', run: async () => { ran++; return { kind: 'write', detail: 'Done', target: null, before: null, after: null, undo: null } } }]
    expect(await runDef(defs, ctxFor('owner'), 'x.go', {}, false)).toEqual({ kind: 'preview', preview: 'Exactly this' })
    expect(ran).toBe(0)
    expect(await runDef(defs, ctxFor('owner'), 'x.go', {}, true)).toMatchObject({ kind: 'write' })
    expect(ran).toBe(1)
  })

  it('refuses posting for the tester before anything is read', async () => {
    await expect(runAction(ctxFor('tester'), 'opportunity.post', { id: TOPP }, true)).rejects.toThrow('test account')
    await expect(runAction(ctxFor('owner'), 'nope', {}, false)).rejects.toBeInstanceOf(ActError)
  })
})

describe('writes and undo', () => {
  it('owner dismiss records the reject signal; undo puts the thread back and takes the signal back', async () => {
    const r = await runAction(ctxFor('owner'), 'opportunity.dismiss', { id: OPP, reason: 'off topic' }, false)
    expect(r).toMatchObject({ kind: 'write', before: { status: 'pending' }, undo: { kind: 'opportunity.restore', input: { id: OPP, status: 'pending' } } })
    expect(tables.opportunities.find((o) => o.id === OPP)!.status).toBe('dismissed')
    expect(tables.shift_feedback).toHaveLength(1)
    expect(tables.shift_feedback[0]).toMatchObject({ signal: 'reject', user_id: OWNER })

    const u = await runUndo(ctxFor('owner'), (r as { undo: { kind: string; input: unknown } }).undo)
    expect(u.detail).toMatch(/back in the queue/)
    expect(tables.opportunities.find((o) => o.id === OPP)).toMatchObject({ status: 'pending', dismiss_reason: null, dismissed_by: null })
    expect(tables.shift_feedback).toHaveLength(0)
    await expect(runUndo(ctxFor('owner'), { kind: 'opportunity.restore', input: { id: OPP, status: 'pending' } })).rejects.toThrow(/left as it is/)
  })

  it('with no yes to "Help Shift learn" the dismissal still works and no signal is written', async () => {
    tables.learning_consent = []
    const r = await runAction(ctxFor('owner'), 'opportunity.dismiss', { id: OPP, reason: 'off topic' }, false)
    expect(tables.opportunities.find((o) => o.id === OPP)!.status).toBe('dismissed')
    expect(tables.shift_feedback).toHaveLength(0)
    const u = await runUndo(ctxFor('owner'), (r as { undo: { kind: string; input: unknown } }).undo)
    expect(u.detail).toMatch(/back in the queue/)
    expect(tables.opportunities.find((o) => o.id === OPP)).toMatchObject({ status: 'pending' })
  })

  it('tester clicks never reach the learning genome', async () => {
    await runAction(ctxFor('tester'), 'opportunity.dismiss', { id: TOPP }, false)
    expect(tables.opportunities.find((o) => o.id === TOPP)!.status).toBe('dismissed')
    expect(tables.shift_feedback).toHaveLength(0)
  })

  it('mark posted keeps the text that went out and can be taken back', async () => {
    const r = await runAction(ctxFor('owner'), 'opportunity.mark_posted', { id: OPP, reply_text: 'What I posted' }, false) as unknown as { undo: { kind: string; input: unknown } }
    expect(tables.opportunities.find((o) => o.id === OPP)).toMatchObject({ status: 'posted', posted_reply_text: 'What I posted', approved_by: OWNER })
    expect(tables.shift_feedback[0]).toMatchObject({ signal: 'edit' })
    await runUndo(ctxFor('owner'), r.undo)
    expect(tables.opportunities.find((o) => o.id === OPP)).toMatchObject({ status: 'pending', posted_at: null, posted_reply_text: null })
    expect(tables.shift_feedback).toHaveLength(0)
  })

  it('the test brand can never be switched on; a real brand pauses and resumes', async () => {
    await expect(runAction(ctxFor('tester'), 'brand.active', { id: TBRAND, active: true }, false)).rejects.toThrow(/stays paused/)
    const r = await runAction(ctxFor('owner'), 'brand.active', { id: BRAND, active: false }, false) as unknown as { undo: { kind: string; input: unknown } }
    expect(tables.brands.find((b) => b.id === BRAND)!.active).toBe(false)
    await runUndo(ctxFor('owner'), r.undo)
    expect(tables.brands.find((b) => b.id === BRAND)!.active).toBe(true)
  })

  it('reads are scoped to the persona’s workspace', async () => {
    const t = await runAction(ctxFor('owner'), 'surgeshift.opportunities', {}, false) as unknown as { rows: Array<{ id: string }>; rowActions: unknown[] }
    expect(t.rows.map((r) => r.id)).toEqual([OPP])
    expect(t.rowActions).toHaveLength(3)
    const byName = await runAction(ctxFor('owner'), 'surgeshift.opportunities', { brand: 'real' }, false) as unknown as { rows: Array<{ id: string }>; title: string }
    expect(byName.rows.map((r) => r.id)).toEqual([OPP])
    expect(byName.title).toBe('Waiting threads · RealShift')
    await expect(runAction(ctxFor('owner'), 'surgeshift.opportunities', { brand: 'Shift Command test' }, false)).rejects.toThrow(/No brand here matches/)
    const a = await runAction(ctxFor('owner'), 'surgeshift.account', {}, false) as unknown as { rows: Array<{ id: string; value: string }> }
    expect(a.rows.find((r) => r.id === 'workspace')!.value).toBe('Owner, with 1 member')
  })

  it('unknown or malformed undos are refused', async () => {
    await expect(runUndo(ctxFor('owner'), { kind: 'drop.tables', input: {} })).rejects.toThrow("can't be undone")
    await expect(runUndo(ctxFor('owner'), { kind: 'opportunity.restore', input: { id: OPP, status: 'posted' } })).rejects.toThrow(/must be one of/)
  })
})
