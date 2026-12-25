import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Deleting an account (Settings → Delete account): the route and the deletion itself.
 *
 * A small in-memory supabase stands in for the database. It removes child rows the way
 * the foreign keys written in this repo's migrations do (CASCADES below), and nothing
 * more: a table with no foreign key keeps its rows unless the code deletes them by name.
 */
type Row = Record<string, unknown>
const tables: Record<string, Row[]> = {}
const failing = new Set<string>()
const missing = new Set<string>()
const log: string[] = []
let authUsers = new Set<string>()
let deleteUserFails = false
let sessionUser: { id: string } | null = null
let signedOut = false

// parent table -> [child table, child column], as in migrations 004, 007 and 011.
const CASCADES: Record<string, Array<[string, string]>> = {
  outreach_prospects: [['outreach_messages', 'prospect_id']],
  tracked_links: [['link_visits', 'link_id'], ['link_conversions', 'link_id']],
  opportunities: [['reply_outcomes', 'opportunity_id']],
}

function read(row: Row, key: string): unknown {
  const [col, inner] = key.split('->>')
  return inner ? (row[col] as Row | undefined)?.[inner] : row[col]
}

function query(table: string) {
  const filters: Array<(r: Row) => boolean> = []
  let op: 'select' | 'delete' = 'select'
  let single = false
  const b = {
    select() { return b },
    delete() { op = 'delete'; return b },
    eq(k: string, v: unknown) { filters.push((r) => read(r, k) === v); return b },
    in(k: string, v: unknown[]) { filters.push((r) => v.includes(read(r, k))); return b },
    maybeSingle() { single = true; return b },
    then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) { return Promise.resolve(run()).then(res, rej) },
  }
  function run() {
    if (missing.has(table)) return { data: null, error: { code: 'PGRST205', message: `Could not find the table 'public.${table}'` } }
    if (failing.has(table)) return { data: null, error: { code: '57014', message: `${table}: statement timeout` } }
    const rows = (tables[table] ??= [])
    const hit = rows.filter((r) => filters.every((f) => f(r)))
    if (op === 'delete') {
      log.push(`delete ${table}`)
      tables[table] = rows.filter((r) => !hit.includes(r))
      for (const [child, col] of CASCADES[table] ?? []) {
        const ids = hit.map((r) => r.id)
        tables[child] = (tables[child] ?? []).filter((r) => !ids.includes(r[col]))
      }
      return { data: null, error: null }
    }
    return { data: single ? (hit[0] ?? null) : hit, error: null }
  }
  return b
}

const db = {
  from: (t: string) => query(t),
  auth: {
    admin: {
      deleteUser: async (id: string) => {
        log.push('delete sign-in')
        if (deleteUserFails) return { data: null, error: { message: 'auth is unreachable' } }
        authUsers.delete(id)
        return { data: {}, error: null }
      },
    },
  },
}

vi.mock('@/lib/supabase/service', () => ({ createServiceClient: () => db }))
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: sessionUser } }),
      signOut: async () => { signedOut = true; return { error: null } },
    },
  }),
}))

import { deleteAccount } from './account-delete'
import { resetRateLimits } from './rate-limit'
import { POST } from '@/app/api/account/delete/route'

const OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const MEMBER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const SOLO = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const OTHER = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'

/** Every table that holds something for these people. */
function seed() {
  tables.workspace_members = [{ member_id: MEMBER, owner_id: OWNER }]
  tables.brands = [
    { id: 'brand-owner', user_id: OWNER }, { id: 'brand-solo', user_id: SOLO }, { id: 'brand-other', user_id: OTHER },
  ]
  tables.platform_connections = [
    { id: 'c1', user_id: SOLO, platform: 'youtube', access_token: 'a-yt', refresh_token: 'r-yt' },
    { id: 'c2', user_id: SOLO, platform: 'gmail', access_token: 'a-gm', refresh_token: 'r-gm' },
    { id: 'c3', user_id: SOLO, platform: 'reddit', access_token: 'a-rd', refresh_token: 'r-rd' },
    { id: 'c4', user_id: OWNER, platform: 'youtube', access_token: 'a-own', refresh_token: 'r-own' },
    { id: 'c5', user_id: OTHER, platform: 'gmail', access_token: 'a-oth', refresh_token: 'r-oth' },
  ]
  const perBrand = (table: string, extra: Row = {}) => {
    tables[table] = ['owner', 'solo', 'other'].map((who) => ({ id: `${table}-${who}`, brand_id: `brand-${who}`, ...extra }))
  }
  perBrand('opportunities')
  perBrand('outreach_prospects')
  perBrand('outreach_searches')
  perBrand('tracked_links')
  perBrand('content_pieces')
  perBrand('content_themes')
  perBrand('scan_runs')
  for (const t of ['content_pieces', 'content_themes', 'scan_runs']) {
    tables[t].forEach((r) => { r.user_id = { owner: OWNER, solo: SOLO, other: OTHER }[String(r.brand_id).slice(6)] })
  }
  tables.outreach_messages = ['owner', 'solo', 'other'].map((who) => ({ id: `m-${who}`, prospect_id: `outreach_prospects-${who}` }))
  tables.reply_outcomes = ['owner', 'solo', 'other'].map((who) => ({ id: `ro-${who}`, opportunity_id: `opportunities-${who}` }))
  tables.link_visits = ['owner', 'solo', 'other'].map((who) => ({ id: `lv-${who}`, link_id: `tracked_links-${who}` }))
  tables.link_conversions = ['owner', 'solo', 'other'].map((who) => ({ id: `lc-${who}`, link_id: `tracked_links-${who}` }))
  const perUser = (table: string, column = 'user_id') => {
    tables[table] = [OWNER, MEMBER, SOLO, OTHER].map((u, i) => ({ id: `${table}-${i}`, [column]: u }))
  }
  perUser('subreddit_policies')
  perUser('notification_log')
  perUser('shift_memory')
  perUser('shift_learning_outcomes')
  perUser('learning_consent')
  perUser('bug_reports', 'reporter_user_id')
  perUser('product_ideas', 'reporter_user_id')
  tables.shift_feedback = [
    { id: 'f-owner', user_id: OWNER, metadata: { actor_id: OWNER } },
    { id: 'f-owner-by-member', user_id: OWNER, metadata: { actor_id: MEMBER } },
    { id: 'f-solo', user_id: SOLO, metadata: { actor_id: SOLO } },
    { id: 'f-other', user_id: OTHER, metadata: {} },
  ]
  // The do-not-email list: no foreign key to anything.
  tables.outreach_suppressions = [
    { id: 's1', user_id: SOLO, email: 'stop@example.com', reason: 'unsubscribed' },
    { id: 's2', user_id: SOLO, email: 'gone@example.com', reason: 'bounced' },
    { id: 's3', user_id: OWNER, email: 'no@example.com', reason: 'unsubscribed' },
  ]
}

const count = (table: string, where: (r: Row) => boolean = () => true) => (tables[table] ?? []).filter(where).length
const snapshot = () => JSON.stringify(tables)

let fetchMock: ReturnType<typeof vi.fn>

function request(body: unknown = { confirm: 'DELETE' }, headers: Record<string, string> = {}) {
  return new Request('https://surgeshift.test/api/account/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'sec-fetch-site': 'same-origin', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  }) as never
}

beforeEach(() => {
  for (const k of Object.keys(tables)) delete tables[k]
  failing.clear()
  missing.clear()
  log.length = 0
  authUsers = new Set([OWNER, MEMBER, SOLO, OTHER])
  deleteUserFails = false
  sessionUser = null
  signedOut = false
  resetRateLimits()
  seed()
  process.env.REDDIT_CLIENT_ID = 'test-reddit-id'
  process.env.REDDIT_CLIENT_SECRET = 'test-reddit-secret'
  fetchMock = vi.fn(async () => new Response('{}', { status: 200 }))
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('POST /api/account/delete', () => {
  it('refuses a signed-out request and deletes nothing', async () => {
    const before = snapshot()
    const res = await POST(request())
    expect(res.status).toBe(401)
    expect(snapshot()).toBe(before)
    expect(authUsers.size).toBe(4)
  })

  it('refuses a request another site started, even from a signed-in person', async () => {
    sessionUser = { id: SOLO }
    const before = snapshot()
    const res = await POST(request({ confirm: 'DELETE' }, { 'sec-fetch-site': 'cross-site' }))
    expect(res.status).toBe(403)
    expect(snapshot()).toBe(before)
    expect(authUsers.has(SOLO)).toBe(true)
  })

  it('needs the typed word', async () => {
    sessionUser = { id: SOLO }
    const before = snapshot()
    expect((await POST(request({ confirm: 'delete' }))).status).toBe(400)
    expect((await POST(request({}))).status).toBe(400)
    expect((await POST(request('not json'))).status).toBe(400)
    expect(snapshot()).toBe(before)
  })

  it('deletes the person in the session, never an id sent in the body', async () => {
    sessionUser = { id: SOLO }
    const res = await POST(request({ confirm: 'DELETE', userId: OTHER, user_id: OTHER, id: OTHER }))
    expect(res.status).toBe(200)
    expect(authUsers.has(SOLO)).toBe(false)
    expect(authUsers.has(OTHER)).toBe(true)
    expect(count('brands', (r) => r.user_id === OTHER)).toBe(1)
    expect(count('platform_connections', (r) => r.user_id === OTHER)).toBe(1)
    expect(signedOut).toBe(true)
  })

  it('refuses an owner whose workspace other people still sign in to', async () => {
    sessionUser = { id: OWNER }
    const before = snapshot()
    const res = await POST(request())
    expect(res.status).toBe(409)
    expect((await res.json() as { error: string }).error).toMatch(/One other person still signs in to your workspace/)
    expect(snapshot()).toBe(before)
    expect(authUsers.has(OWNER)).toBe(true)
    expect(authUsers.has(MEMBER)).toBe(true)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(signedOut).toBe(false)
  })

  it('limits how often one person can try', async () => {
    sessionUser = { id: OWNER }
    for (let i = 0; i < 5; i++) expect((await POST(request())).status).toBe(409)
    expect((await POST(request())).status).toBe(429)
  })
})

describe('deleteAccount', () => {
  it('a member leaves: their own rows and membership go, the workspace stays', async () => {
    const result = await deleteAccount(MEMBER)
    expect(result).toMatchObject({ ok: true, kind: 'member' })
    expect(authUsers.has(MEMBER)).toBe(false)
    expect(count('workspace_members')).toBe(0)
    for (const t of ['shift_memory', 'shift_learning_outcomes', 'learning_consent', 'subreddit_policies', 'notification_log']) {
      expect(count(t, (r) => r.user_id === MEMBER), t).toBe(0)
    }
    expect(count('bug_reports', (r) => r.reporter_user_id === MEMBER)).toBe(0)
    // What the member did with the owner's drafts, filed under the owner with the member named inside.
    expect(tables.shift_feedback.map((r) => r.id)).toEqual(['f-owner', 'f-solo', 'f-other'])

    // The owner's workspace is untouched.
    expect(authUsers.has(OWNER)).toBe(true)
    expect(count('brands', (r) => r.user_id === OWNER)).toBe(1)
    expect(count('platform_connections', (r) => r.user_id === OWNER)).toBe(1)
    for (const t of ['opportunities', 'outreach_prospects', 'outreach_searches', 'tracked_links', 'content_pieces', 'content_themes', 'scan_runs']) {
      expect(count(t, (r) => r.brand_id === 'brand-owner'), t).toBe(1)
    }
    expect(count('outreach_messages')).toBe(3)
    expect(count('reply_outcomes')).toBe(3)
    expect(count('shift_memory', (r) => r.user_id === OWNER)).toBe(1)
    expect(count('learning_consent', (r) => r.user_id === OWNER)).toBe(1)
    // A member has no connected accounts, so nothing is cancelled anywhere.
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('a sole owner: the workspace goes, the learning rows go, the do-not-email list stays', async () => {
    const suppressions = JSON.stringify(tables.outreach_suppressions)
    const result = await deleteAccount(SOLO)
    expect(result).toEqual({ ok: true, kind: 'owner', revokeFailures: [] })

    expect(authUsers.has(SOLO)).toBe(false)
    for (const t of ['brands', 'platform_connections', 'content_pieces', 'content_themes', 'scan_runs', 'subreddit_policies',
      'notification_log', 'shift_memory', 'shift_feedback', 'shift_learning_outcomes', 'learning_consent']) {
      expect(count(t, (r) => r.user_id === SOLO), t).toBe(0)
    }
    for (const t of ['opportunities', 'outreach_prospects', 'outreach_searches', 'tracked_links', 'content_pieces', 'content_themes', 'scan_runs']) {
      expect(count(t, (r) => r.brand_id === 'brand-solo'), t).toBe(0)
    }
    expect(count('outreach_messages', (r) => r.id === 'm-solo')).toBe(0)
    expect(count('reply_outcomes', (r) => r.id === 'ro-solo')).toBe(0)
    expect(count('link_visits', (r) => r.id === 'lv-solo')).toBe(0)
    expect(count('link_conversions', (r) => r.id === 'lc-solo')).toBe(0)
    expect(count('bug_reports', (r) => r.reporter_user_id === SOLO)).toBe(0)
    expect(count('product_ideas', (r) => r.reporter_user_id === SOLO)).toBe(0)

    // Learning rows gone, by name.
    expect(tables.shift_feedback.some((r) => r.user_id === SOLO)).toBe(false)
    expect(tables.shift_learning_outcomes.some((r) => r.user_id === SOLO)).toBe(false)

    // The do-not-email list is exactly as it was, still under the deleted account's id.
    expect(JSON.stringify(tables.outreach_suppressions)).toBe(suppressions)
    expect(count('outreach_suppressions', (r) => r.user_id === SOLO)).toBe(2)

    // Everyone else is exactly as they were.
    expect(authUsers).toEqual(new Set([OWNER, MEMBER, OTHER]))
    expect(count('brands')).toBe(2)
    expect(count('platform_connections')).toBe(2)
    expect(count('opportunities')).toBe(2)
    expect(count('outreach_messages')).toBe(2)
    expect(count('shift_feedback')).toBe(3)
    expect(count('learning_consent')).toBe(3)
    expect(count('workspace_members')).toBe(1)
  })

  it('never touches the do-not-email table', async () => {
    await deleteAccount(SOLO)
    await deleteAccount(MEMBER)
    expect(log).not.toContain('delete outreach_suppressions')
    const source = readFileSync(fileURLToPath(new URL('./account-delete.ts', import.meta.url)), 'utf8')
    expect(source).not.toMatch(/['"`]outreach_suppressions['"`]/)
  })

  it('cancels access at Google and Reddit before the keys are deleted, and deletes the sign-in last', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      log.push(`revoke ${new URL(url).host}`)
      return new Response('{}', { status: 200 })
    })
    await deleteAccount(SOLO)
    const calls = fetchMock.mock.calls.map((c) => ({ url: String(c[0]), body: String((c[1] as RequestInit).body) }))
    expect(calls.filter((c) => c.url === 'https://oauth2.googleapis.com/revoke').map((c) => c.body).sort())
      .toEqual(['token=r-gm', 'token=r-yt'])
    expect(calls.filter((c) => c.url === 'https://www.reddit.com/api/v1/revoke_token').map((c) => c.body))
      .toEqual(['token=r-rd&token_type_hint=refresh_token'])
    expect(log.slice(0, 4)).toEqual([
      'revoke oauth2.googleapis.com', 'revoke oauth2.googleapis.com', 'revoke www.reddit.com', 'delete platform_connections',
    ])
    expect(log[log.length - 1]).toBe('delete sign-in')
    expect(log.filter((l) => l === 'delete sign-in')).toHaveLength(1)
  })

  it('a platform that does not answer is logged and does not stop the deletion', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).includes('google')) throw new Error('network down')
      return new Response('', { status: 500 })
    })
    const result = await deleteAccount(SOLO)
    expect(result).toEqual({ ok: true, kind: 'owner', revokeFailures: ['YouTube', 'Gmail', 'Reddit'] })
    expect(count('platform_connections', (r) => r.user_id === SOLO)).toBe(0)
    expect(authUsers.has(SOLO)).toBe(false)
  })

  it('Google saying the access is already gone counts as cancelled', async () => {
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ error: 'invalid_token' }), { status: 400 }))
    tables.platform_connections = tables.platform_connections.filter((r) => r.platform !== 'reddit')
    const result = await deleteAccount(SOLO)
    expect(result).toMatchObject({ ok: true, revokeFailures: [] })
  })

  it('a failed step stops there, keeps the sign-in and says what is left', async () => {
    failing.add('opportunities')
    const result = await deleteAccount(SOLO)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.status).toBe(500)
    expect(result.left).toContain('drafts and their results')
    expect(result.left).toContain('brands')
    expect(result.left).toContain('your sign-in')
    expect(result.left).not.toContain('connected account keys')
    expect(result.error).toMatch(/Your sign-in still works/)
    // The sign-in and everything after the failed step are still there.
    expect(authUsers.has(SOLO)).toBe(true)
    expect(log).not.toContain('delete sign-in')
    expect(count('brands', (r) => r.user_id === SOLO)).toBe(1)
    expect(count('shift_memory', (r) => r.user_id === SOLO)).toBe(1)

    // Trying again finishes the job.
    failing.clear()
    expect(await deleteAccount(SOLO)).toMatchObject({ ok: true })
    expect(authUsers.has(SOLO)).toBe(false)
    expect(count('brands', (r) => r.user_id === SOLO)).toBe(0)
  })

  it('a table that is not there yet is not a failure', async () => {
    missing.add('learning_consent')
    missing.add('product_ideas')
    expect(await deleteAccount(SOLO)).toMatchObject({ ok: true })
    expect(authUsers.has(SOLO)).toBe(false)
  })

  it('when the account cannot be read, nothing is deleted', async () => {
    failing.add('brands')
    const before = snapshot()
    const result = await deleteAccount(SOLO)
    expect(result).toMatchObject({ ok: false, status: 500 })
    expect(snapshot()).toBe(before)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(authUsers.has(SOLO)).toBe(true)
  })

  it('says so when the data is gone but the sign-in could not be removed', async () => {
    deleteUserFails = true
    const result = await deleteAccount(SOLO)
    expect(result).toMatchObject({ ok: false, status: 500, left: ['your sign-in'] })
    expect(count('brands', (r) => r.user_id === SOLO)).toBe(0)
  })
})
