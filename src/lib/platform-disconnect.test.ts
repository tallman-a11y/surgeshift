import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Settings → Disconnect (Reddit, YouTube, Gmail): cancel the access at the platform,
 * delete the stored keys, and for Gmail end the outreach sequences still under way.
 * An in-memory supabase stands in for the database; `fetch` stands in for the platforms.
 */
type Row = Record<string, unknown>
const tables: Record<string, Row[]> = {}
const failing = new Set<string>()
const log: string[] = []
let sessionUser: { id: string } | null = null

function query(table: string) {
  const filters: Array<(r: Row) => boolean> = []
  let op: 'select' | 'delete' | 'update' = 'select'
  let values: Row = {}
  let single = false
  const b = {
    select() { return b },
    delete() { op = 'delete'; return b },
    update(v: Row) { op = 'update'; values = v; return b },
    eq(k: string, v: unknown) { filters.push((r) => r[k] === v); return b },
    in(k: string, v: unknown[]) { filters.push((r) => v.includes(r[k])); return b },
    not(k: string, _op: string, v: unknown) { filters.push((r) => (r[k] ?? null) !== v); return b },
    gte(k: string, v: string) { filters.push((r) => String(r[k] ?? '') >= v); return b },
    lt(k: string, v: number) { filters.push((r) => Number(r[k]) < v); return b },
    lte(k: string, v: string) { filters.push((r) => r[k] != null && String(r[k]) <= v); return b },
    order() { return b },
    limit() { return b },
    maybeSingle() { single = true; return b },
    then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) { return Promise.resolve(run()).then(res, rej) },
  }
  function run() {
    if (failing.has(`${op} ${table}`)) return { data: null, error: { message: `${table} is unreachable` } }
    const rows = (tables[table] ??= [])
    const hit = rows.filter((r) => filters.every((f) => f(r)))
    if (op === 'delete') { log.push(`delete ${table}`); tables[table] = rows.filter((r) => !hit.includes(r)); return { data: null, error: null } }
    if (op === 'update') { log.push(`update ${table}`); hit.forEach((r) => Object.assign(r, values)); return { data: null, error: null } }
    return { data: single ? (hit[0] ?? null) : hit, error: null }
  }
  return b
}

const db = { from: (t: string) => query(t) }

vi.mock('@/lib/supabase/service', () => ({ createServiceClient: () => db }))
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: sessionUser } }) },
    from: (t: string) => query(t),
  }),
}))

import { disconnectPlatform, STOPPED_REASON } from './platform-disconnect'
import { resetRateLimits } from './rate-limit'
import { runSends, type SendBrand } from './outreach/send'
import { POST } from '@/app/api/platform-connections/disconnect/route'

const OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const MEMBER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const OTHER = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const SOON = '2026-12-28T15:00:00.000Z'

let fetchMock: ReturnType<typeof vi.fn>
let googleRevoked = false

function request(body: unknown, headers: Record<string, string> = {}) {
  return new Request('https://surgeshift.test/api/platform-connections/disconnect', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'sec-fetch-site': 'same-origin', ...headers },
    body: JSON.stringify(body),
  }) as never
}

const conn = (user: string, platform: string) =>
  ({ id: `${platform}-${user.slice(0, 1)}`, user_id: user, platform, access_token: `a-${platform}`, refresh_token: `r-${platform}`, expires_at: null, username: platform })
const prospect = (id: string, brand: string, status: string, step: number) =>
  ({ id, brand_id: brand, status, step, next_send_at: status === 'active' ? SOON : null, gmail_thread_id: step ? `t-${id}` : null, skip_reason: null })

beforeEach(() => {
  for (const k of Object.keys(tables)) delete tables[k]
  failing.clear()
  log.length = 0
  sessionUser = null
  googleRevoked = false
  resetRateLimits()
  tables.workspace_members = [{ member_id: MEMBER, owner_id: OWNER }]
  tables.brands = [{ id: 'b-owner', user_id: OWNER }, { id: 'b-other', user_id: OTHER }]
  tables.platform_connections = [conn(OWNER, 'reddit'), conn(OWNER, 'youtube'), conn(OWNER, 'gmail'), conn(OTHER, 'gmail')]
  tables.outreach_prospects = [
    prospect('p-mid1', 'b-owner', 'active', 1),
    prospect('p-mid2', 'b-owner', 'active', 2),
    prospect('p-approved', 'b-owner', 'approved', 0),
    prospect('p-drafted', 'b-owner', 'drafted', 0),
    prospect('p-replied', 'b-owner', 'replied', 1),
    prospect('p-other', 'b-other', 'active', 1),
  ]
  tables.outreach_messages = [
    { id: 'm1', prospect_id: 'p-mid1', step: 1, status: 'sent' },
    { id: 'm2', prospect_id: 'p-mid1', step: 2, status: 'draft' },
    { id: 'm3', prospect_id: 'p-mid1', step: 3, status: 'draft' },
    { id: 'm4', prospect_id: 'p-mid2', step: 3, status: 'draft' },
    { id: 'm5', prospect_id: 'p-approved', step: 1, status: 'draft' },
    { id: 'm6', prospect_id: 'p-other', step: 2, status: 'draft' },
  ]
  process.env.REDDIT_CLIENT_ID = 'test-reddit-id'
  process.env.REDDIT_CLIENT_SECRET = 'test-reddit-secret'
  process.env.GOOGLE_CLIENT_ID = 'test-google-id'
  process.env.GOOGLE_CLIENT_SECRET = 'test-google-secret'
  // Google: a revoke ends the whole grant, so a refresh after it is refused.
  fetchMock = vi.fn(async (url: string) => {
    const u = String(url)
    log.push(`fetch ${new URL(u).host}${new URL(u).pathname}`)
    if (u === 'https://oauth2.googleapis.com/revoke') { googleRevoked = true; return new Response('{}', { status: 200 }) }
    if (u === 'https://oauth2.googleapis.com/token') {
      return googleRevoked
        ? new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })
        : new Response(JSON.stringify({ access_token: 'fresh' }), { status: 200 })
    }
    return new Response(null, { status: 204 })
  })
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const status = (id: string) => tables.outreach_prospects.find((p) => p.id === id)!
const message = (id: string) => tables.outreach_messages.find((m) => m.id === id)!.status
const has = (user: string, platform: string) => tables.platform_connections.some((c) => c.user_id === user && c.platform === platform)

describe('disconnectPlatform', () => {
  it('Gmail: cancels the access at Google, deletes the stored keys, shows as disconnected', async () => {
    const result = await disconnectPlatform(OWNER, 'gmail')
    expect(result).toMatchObject({ ok: true, wasConnected: true, revoked: true })
    const revoke = fetchMock.mock.calls.find((c) => String(c[0]) === 'https://oauth2.googleapis.com/revoke')!
    expect(String((revoke[1] as RequestInit).body)).toBe('token=r-gmail')
    expect(has(OWNER, 'gmail')).toBe(false)
    // Someone else's mailbox, and this owner's Reddit, are untouched.
    expect(has(OTHER, 'gmail')).toBe(true)
    expect(has(OWNER, 'reddit')).toBe(true)
    // Asked Google before deleting the keys.
    expect(log.indexOf('fetch oauth2.googleapis.com/revoke')).toBeLessThan(log.indexOf('delete platform_connections'))
  })

  it('Gmail: sequences under way end, with their unsent follow-ups cancelled', async () => {
    const result = await disconnectPlatform(OWNER, 'gmail')
    expect(result).toMatchObject({ ok: true, stoppedSequences: 2 })
    for (const id of ['p-mid1', 'p-mid2']) {
      expect(status(id)).toMatchObject({ status: 'finished', next_send_at: null, skip_reason: STOPPED_REASON })
    }
    expect([message('m1'), message('m2'), message('m3'), message('m4')]).toEqual(['sent', 'cancelled', 'cancelled', 'cancelled'])
    if (result.ok) expect(result.message).toMatch(/2 people were part-way through their emails: the follow-ups that had not gone out are cancelled\./)

    // Not yet emailed, already answered, or somebody else's: left exactly as they were.
    expect(status('p-approved')).toMatchObject({ status: 'approved' })
    expect(message('m5')).toBe('draft')
    expect(status('p-drafted')).toMatchObject({ status: 'drafted' })
    expect(status('p-replied')).toMatchObject({ status: 'replied' })
    expect(status('p-other')).toMatchObject({ status: 'active', next_send_at: SOON })
    expect(message('m6')).toBe('draft')
  })

  it('after Gmail is disconnected the sender has nothing to do and nothing to fail on', async () => {
    await disconnectPlatform(OWNER, 'gmail')
    fetchMock.mockClear()
    const brand: SendBrand = {
      id: 'b-owner', user_id: OWNER, name: 'Brand', outreach_daily_new: 5,
      mailing_address: '1 Main Street, Springfield', sender_name: 'Sam', sender_email: 'sam@example.com',
    }
    for (let hour = 0; hour < 3; hour++) {
      const report = await runSends(db as never, brand, 'https://surgeshift.test')
      expect(report.blocked).toEqual(['Connect the mailbox the emails go out from'])
      expect(report.errors).toEqual([])
      expect(report.sent).toEqual([])
    }
    expect(fetchMock).not.toHaveBeenCalled()
    expect(message('m5')).toBe('draft')
  })

  it('a different mailbox connected later: the old threads are not in it, and the reply check stays quiet', async () => {
    await disconnectPlatform(OWNER, 'gmail')
    tables.platform_connections.push({ ...conn(OWNER, 'gmail'), expires_at: new Date(Date.now() + 3_600_000).toISOString() })
    const asked: string[] = []
    fetchMock.mockImplementation(async (url: string) => {
      asked.push(new URL(String(url)).pathname)
      return new Response(JSON.stringify({ error: { message: 'Requested entity was not found.' } }), { status: 404 })
    })
    const brand: SendBrand = {
      id: 'b-owner', user_id: OWNER, name: 'Brand', outreach_daily_new: 0,
      mailing_address: '1 Main Street, Springfield', sender_name: 'Sam', sender_email: 'sam@example.com',
    }
    const report = await runSends(db as never, brand, 'https://surgeshift.test')
    expect(report.blocked).toBeUndefined()
    expect(report.checked).toBe(2)
    expect(asked).toEqual(['/gmail/v1/users/me/threads/t-p-mid1', '/gmail/v1/users/me/threads/t-p-mid2'])
    expect(report.errors).toEqual([])
    expect(report.sent).toEqual([])
    // The ended sequences stay ended: no follow-up is tried in a thread this mailbox does not have.
    expect([message('m2'), message('m3'), message('m4')]).toEqual(['cancelled', 'cancelled', 'cancelled'])
  })

  it('says so when the other Google connection went with it', async () => {
    const result = await disconnectPlatform(OWNER, 'gmail')
    expect(result).toMatchObject({ ok: true, sibling: { platform: 'youtube', live: false } })
    if (result.ok) expect(result.message).toMatch(/YouTube used the same Google account, so Google cancelled its access too\. Reconnect YouTube/)
    // The YouTube keys are not deleted for them: Settings shows Reconnect.
    expect(has(OWNER, 'youtube')).toBe(true)
  })

  it('YouTube: same steps, and no outreach sequence is touched', async () => {
    const result = await disconnectPlatform(OWNER, 'youtube')
    expect(result).toMatchObject({ ok: true, revoked: true, stoppedSequences: 0, sibling: { platform: 'gmail', live: false } })
    expect(has(OWNER, 'youtube')).toBe(false)
    expect(status('p-mid1')).toMatchObject({ status: 'active', next_send_at: SOON })
    expect(log).not.toContain('update outreach_prospects')
  })

  it('Reddit: asks Reddit to cancel the access, then deletes the keys', async () => {
    const result = await disconnectPlatform(OWNER, 'reddit')
    expect(result).toMatchObject({ ok: true, revoked: true, sibling: null })
    const revoke = fetchMock.mock.calls.find((c) => String(c[0]) === 'https://www.reddit.com/api/v1/revoke_token')!
    expect(String((revoke[1] as RequestInit).body)).toBe('token=r-reddit&token_type_hint=refresh_token')
    expect(has(OWNER, 'reddit')).toBe(false)
    expect(has(OWNER, 'gmail')).toBe(true)
  })

  it('a platform that does not answer does not stop the disconnect, and the person is told', async () => {
    fetchMock.mockImplementation(async () => { throw new Error('network down') })
    tables.platform_connections = tables.platform_connections.filter((c) => c.platform !== 'youtube')
    const result = await disconnectPlatform(OWNER, 'gmail')
    expect(result).toMatchObject({ ok: true, revoked: false })
    expect(has(OWNER, 'gmail')).toBe(false)
    if (result.ok) expect(result.message).toMatch(/Google did not confirm it cancelled access/)
  })

  it('if the sequences cannot be ended, nothing else happens and the mailbox stays connected', async () => {
    failing.add('update outreach_messages')
    const result = await disconnectPlatform(OWNER, 'gmail')
    expect(result).toEqual({ ok: false, error: 'Gmail was not disconnected. Please try again.' })
    expect(has(OWNER, 'gmail')).toBe(true)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('nothing connected is not an error', async () => {
    tables.platform_connections = []
    expect(await disconnectPlatform(OWNER, 'gmail')).toMatchObject({ ok: true, wasConnected: false, stoppedSequences: 0 })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(status('p-mid1')).toMatchObject({ status: 'active' })
  })
})

describe('POST /api/platform-connections/disconnect', () => {
  it('refuses signed-out, cross-site, a member, and a platform it does not know', async () => {
    expect((await POST(request({ platform: 'gmail' }))).status).toBe(401)
    sessionUser = { id: OWNER }
    expect((await POST(request({ platform: 'gmail' }, { 'sec-fetch-site': 'cross-site' }))).status).toBe(403)
    expect((await POST(request({ platform: 'facebook' }))).status).toBe(400)
    expect((await POST(request({}))).status).toBe(400)
    sessionUser = { id: MEMBER }
    expect((await POST(request({ platform: 'gmail' }))).status).toBe(403)
    expect(has(OWNER, 'gmail')).toBe(true)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('disconnects the signed-in owner’s own Gmail, whatever id the body carries', async () => {
    sessionUser = { id: OWNER }
    const res = await POST(request({ platform: 'gmail', user_id: OTHER }))
    expect(res.status).toBe(200)
    expect(has(OWNER, 'gmail')).toBe(false)
    expect(has(OTHER, 'gmail')).toBe(true)
  })
})
