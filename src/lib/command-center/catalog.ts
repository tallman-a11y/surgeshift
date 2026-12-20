import { actorName, getWorkspace, type Workspace } from '@/lib/workspace'
import { dismissOpportunity, markOpportunityPosted } from '@/lib/opportunity-actions'
import { postReply } from '@/lib/post-reply'
import { evaluatePosting, type PolicyBrand } from '@/lib/posting-policy'
import { ActError, catalogOf, centralDay, obj, plural, runDef, validate, type Ctx, type Def, type Schema, type Table, type WriteResult } from './kit'

/**
 * SurgeShift's catalog for Shift Command. Every handler runs on ctx.db — a real session signed
 * in AS the persona — through SurgeShift's own functions (dismissOpportunity, markOpportunityPosted,
 * postReply and its posting governor), so the workspace RLS rule decides what each one can touch.
 * Test-account clicks never feed the learning genome, and posting is off for the test account.
 */

const VIA = 'shift-command'
const STATUSES = ['pending', 'posted', 'dismissed', 'archived'] as const
const STATUS_LABEL: Record<string, string> = { pending: 'Waiting', posted: 'Posted', dismissed: 'Dismissed', archived: 'Archived' }
const PLATFORM: Record<string, string> = { reddit: 'Reddit', youtube: 'YouTube', twitter: 'X', linkedin: 'LinkedIn' }
const platformName = (p: string | null | undefined) => PLATFORM[String(p ?? '')] ?? String(p ?? '')
const day = (iso: string | null | undefined) => (iso ? centralDay(new Date(iso)) : null)
const clip = (s: string | null | undefined, n: number) => {
  const t = (s ?? '').replace(/\s+/g, ' ').trim()
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t
}
const where = (o: { platform: string; subreddit: string | null }) => (o.platform === 'reddit' && o.subreddit ? `r/${o.subreddit}` : platformName(o.platform))

// ── shared lookups (all on the persona's own session) ──────────────────────────────────────────
async function workspace(ctx: Ctx): Promise<Workspace> {
  const ws = await getWorkspace(ctx.db)
  if (!ws || ws.user.id !== ctx.persona.userId) throw new ActError('The SurgeShift sign-in for this account didn’t hold. Try again.', 500)
  if (!ws.isOwner) throw new ActError("That account is a member of another workspace, so Shift Command won't act as it.", 409)
  return ws
}

type Brand = PolicyBrand & { name: string; url: string; active: boolean | null; created_at: string | null }

async function brandsOf(ctx: Ctx, ws: Workspace): Promise<Brand[]> {
  const { data, error } = await ctx.db
    .from('brands')
    .select('id, user_id, name, url, active, subreddits, max_posts_per_day, subreddit_cooldown_days, created_at')
    .eq('user_id', ws.ownerId)
    .order('created_at', { ascending: true })
  if (error) throw new ActError(`Couldn't read the brands: ${error.message}`, 500)
  return (data ?? []) as Brand[]
}

type Opp = {
  id: string; brand_id: string; platform: string; title: string | null; subreddit: string | null; status: string
  drafted_reply: string | null; thread_url: string; posted_comment_id: string | null; source_published_at: string | null
}

async function oppOf(ctx: Ctx, id: string): Promise<Opp> {
  const { data } = await ctx.db
    .from('opportunities')
    .select('id, brand_id, platform, title, subreddit, status, drafted_reply, thread_url, posted_comment_id, source_published_at')
    .eq('id', id)
    .maybeSingle()
  if (!data) throw new ActError("That thread isn't in this workspace.", 404)
  return data as Opp
}

const titled = (o: { title: string | null }) => `“${clip(o.title, 90) || 'Untitled thread'}”`

async function countOf(q: PromiseLike<{ count: number | null; error: { message: string } | null }>): Promise<number> {
  const { count, error } = await q
  if (error) throw new ActError(error.message, 500)
  return count ?? 0
}

/** Take back the learning signal Shift Command's own click recorded (an undo is a reversed judgement). */
async function forgetSignal(ctx: Ctx, ws: Workspace, opportunityId: string, signals: string[]) {
  if (ctx.persona.test) return
  const { data } = await ctx.admin
    .from('shift_feedback')
    .select('id')
    .eq('user_id', ws.ownerId)
    .in('signal', signals)
    .eq('metadata->>opportunity_id', opportunityId)
    .eq('metadata->>via', VIA)
    .order('created_at', { ascending: false })
    .limit(1)
  const row = (data ?? [])[0] as { id: string } | undefined
  if (row) await ctx.admin.from('shift_feedback').delete().eq('id', row.id)
}

// ── reads ─────────────────────────────────────────────────────────────────────────────────────
const account: Def = {
  name: 'surgeshift.account', title: 'Account', risk: 'read', tester: 'yes', input: obj(),
  summary: 'Who Shift Command is signed in as, the workspace, brands, connected accounts and the last scan.',
  async run(ctx) {
    const ws = await workspace(ctx)
    const brands = await brandsOf(ctx, ws)
    const ids = brands.map((b) => b.id)
    const [members, pending, conns, scan] = await Promise.all([
      countOf(ctx.admin.from('workspace_members').select('member_id', { count: 'exact', head: true }).eq('owner_id', ws.ownerId)),
      ids.length ? countOf(ctx.db.from('opportunities').select('id', { count: 'exact', head: true }).in('brand_id', ids).eq('status', 'pending')) : 0,
      ctx.db.from('platform_connections').select('platform, username').eq('user_id', ws.ownerId),
      ctx.db.from('scan_runs').select('ran_at').eq('user_id', ws.ownerId).order('ran_at', { ascending: false }).limit(1).maybeSingle(),
    ])
    const connected = ((conns.data ?? []) as Array<{ platform: string; username: string | null }>)
      .map((c) => (c.username ? `${platformName(c.platform)} (${c.platform === 'reddit' ? 'u/' : ''}${c.username})` : platformName(c.platform)))
    const on = brands.filter((b) => b.active).length
    const rows = [
      { id: 'who', item: 'Signed in as', value: ctx.persona.email },
      { id: 'workspace', item: 'Workspace', value: members ? `Owner, with ${plural(members, 'member')}` : 'Owner' },
      { id: 'brands', item: 'Brands', value: brands.length ? `${brands.length} (${on} on${brands.length - on ? `, ${brands.length - on} paused` : ''})` : 'None yet' },
      { id: 'pending', item: 'Threads waiting', value: pending.toLocaleString('en-US') },
      { id: 'connections', item: 'Connected accounts', value: connected.join(', ') || 'None' },
      { id: 'scan', item: 'Last scan', value: day((scan.data as { ran_at?: string } | null)?.ran_at) ?? 'Never' },
    ]
    return { kind: 'table', title: 'SurgeShift account', summary: `${plural(brands.length, 'brand')} · ${plural(pending, 'thread')} waiting`, columns: [{ key: 'item', label: 'What' }, { key: 'value', label: '' }], rows }
  },
}

const brandsRead: Def = {
  name: 'surgeshift.brands', title: 'Brands', risk: 'read', tester: 'yes', input: obj(),
  summary: 'Each brand, whether it is on, what is waiting, what was posted in the last 30 days, and its last scan.',
  async run(ctx) {
    const ws = await workspace(ctx)
    const brands = await brandsOf(ctx, ws)
    const since = new Date(Date.now() - 30 * 86_400_000).toISOString()
    const rows = await Promise.all(brands.map(async (b) => {
      const [pending, posted, scan] = await Promise.all([
        countOf(ctx.db.from('opportunities').select('id', { count: 'exact', head: true }).eq('brand_id', b.id).eq('status', 'pending')),
        countOf(ctx.db.from('opportunities').select('id', { count: 'exact', head: true }).eq('brand_id', b.id).eq('status', 'posted').gte('posted_at', since)),
        ctx.db.from('scan_runs').select('ran_at').eq('brand_id', b.id).order('ran_at', { ascending: false }).limit(1).maybeSingle(),
      ])
      return {
        id: b.id, name: b.name, state: b.active ? 'On' : 'Paused', pending, posted, flip: !b.active,
        last_scan: day((scan.data as { ran_at?: string } | null)?.ran_at), url: b.url,
      }
    }))
    const pending = rows.reduce((s, r) => s + r.pending, 0)
    return {
      kind: 'table', title: 'Brands', summary: `${plural(rows.length, 'brand')} · ${plural(pending, 'thread')} waiting`,
      columns: [
        { key: 'name', label: 'Brand' }, { key: 'state', label: 'State', kind: 'pill' }, { key: 'pending', label: 'Waiting', kind: 'number' },
        { key: 'posted', label: 'Posted (30 days)', kind: 'number' }, { key: 'last_scan', label: 'Last scan', kind: 'date' }, { key: 'url', label: 'Site' },
      ],
      rows,
      rowActions: [{ action: 'brand.active', label: 'Pause or resume', bind: { id: 'id', active: 'flip' } }],
    }
  },
}

const opportunities: Def = {
  name: 'surgeshift.opportunities', title: 'Threads', risk: 'read', tester: 'yes',
  input: obj({
    status: { type: 'string', title: 'Which', enum: [...STATUSES] },
    brand: { type: 'string', title: 'Brand', maxLength: 80 },
    limit: { type: 'integer', title: 'How many', minimum: 1, maximum: 100 },
  }),
  summary: 'Threads SurgeShift found, best first, with the drafted reply. Waiting ones can be posted, marked posted, or dismissed.',
  async run(ctx, input) {
    const ws = await workspace(ctx)
    const status = (input.status as string | undefined) ?? 'pending'
    const brands = await brandsOf(ctx, ws)
    // A brand by name (any part of it, any case), or its id.
    const want = ((input.brand as string | undefined) ?? '').toLowerCase()
    const pick = want ? brands.filter((b) => b.id === want || b.name.toLowerCase().includes(want)) : brands
    if (want && !pick.length) throw new ActError(`No brand here matches “${input.brand}”.`, 404)
    const names = new Map(brands.map((b) => [b.id, b.name]))
    const ids = pick.map((b) => b.id)
    const limit = (input.limit as number | undefined) ?? 25
    let data: unknown[] = []
    let total = 0
    if (ids.length) {
      let q = ctx.db
        .from('opportunities')
        .select('id, brand_id, platform, title, subreddit, score, found_at, posted_at, drafted_reply, posted_reply_text, status')
        .in('brand_id', ids)
        .eq('status', status)
      q = status === 'pending' ? q.order('score', { ascending: false }).order('found_at', { ascending: false }) : q.order(status === 'posted' ? 'posted_at' : 'found_at', { ascending: false })
      const [got, n] = await Promise.all([
        q.limit(limit),
        countOf(ctx.db.from('opportunities').select('id', { count: 'exact', head: true }).in('brand_id', ids).eq('status', status)),
      ])
      if (got.error) throw new ActError(`Couldn't read the threads: ${got.error.message}`, 500)
      data = got.data ?? []
      total = n
    }
    type Row = { id: string; brand_id: string; platform: string; title: string | null; subreddit: string | null; score: number | null; found_at: string | null; posted_at: string | null; drafted_reply: string | null; posted_reply_text: string | null; status: string }
    const rows = (data as Row[]).map((o) => ({
      id: o.id, title: clip(o.title, 120) || 'Untitled thread', brand: names.get(o.brand_id) ?? '', platform: platformName(o.platform),
      where: where(o), score: o.score ?? 0, found: day(status === 'posted' ? o.posted_at : o.found_at),
      reply: clip(status === 'posted' ? o.posted_reply_text ?? o.drafted_reply : o.drafted_reply, 220), status: STATUS_LABEL[o.status] ?? o.status,
    }))
    const label = STATUS_LABEL[status].toLowerCase()
    return {
      kind: 'table',
      title: `${STATUS_LABEL[status]} threads${want ? ` · ${pick.map((b) => b.name).join(', ')}` : ''}`,
      summary: total > rows.length ? `Showing ${rows.length} of ${total.toLocaleString('en-US')} ${label}` : `${plural(total, 'thread')} ${label}`,
      columns: [
        { key: 'title', label: 'Thread' }, { key: 'brand', label: 'Brand' }, { key: 'where', label: 'Where' }, { key: 'score', label: 'Score', kind: 'number' },
        { key: 'found', label: status === 'posted' ? 'Posted' : 'Found', kind: 'date' }, { key: 'reply', label: status === 'posted' ? 'What went out' : 'Drafted reply' },
      ],
      rows,
      rowActions: status === 'pending' ? [
        { action: 'opportunity.post', label: 'Post it', bind: { id: 'id' } },
        { action: 'opportunity.mark_posted', label: 'I posted it', bind: { id: 'id' } },
        { action: 'opportunity.dismiss', label: 'Dismiss', bind: { id: 'id' } },
      ] : undefined,
    }
  },
}

const performance: Def = {
  name: 'surgeshift.performance', title: 'Performance', risk: 'read', tester: 'yes',
  input: obj({ days: { type: 'integer', title: 'Days', minimum: 1, maximum: 90 } }),
  summary: 'Per brand over the last N days (30 by default): threads found, replies posted, and scans run.',
  async run(ctx, input) {
    const ws = await workspace(ctx)
    const days = (input.days as number | undefined) ?? 30
    const since = new Date(Date.now() - days * 86_400_000).toISOString()
    const brands = await brandsOf(ctx, ws)
    const rows = await Promise.all(brands.map(async (b) => {
      const [found, posted, scans] = await Promise.all([
        countOf(ctx.db.from('opportunities').select('id', { count: 'exact', head: true }).eq('brand_id', b.id).gte('found_at', since)),
        countOf(ctx.db.from('opportunities').select('id', { count: 'exact', head: true }).eq('brand_id', b.id).eq('status', 'posted').gte('posted_at', since)),
        countOf(ctx.db.from('scan_runs').select('id', { count: 'exact', head: true }).eq('brand_id', b.id).gte('ran_at', since)),
      ])
      return { id: b.id, name: b.name, found, posted, rate: found ? Math.round((posted / found) * 1000) / 10 : 0, scans }
    }))
    const t = rows.reduce((s, r) => ({ found: s.found + r.found, posted: s.posted + r.posted }), { found: 0, posted: 0 })
    return {
      kind: 'table', title: `Last ${plural(days, 'day')}`, summary: `${plural(t.found, 'thread')} found · ${plural(t.posted, 'reply', 'replies')} posted`,
      columns: [
        { key: 'name', label: 'Brand' }, { key: 'found', label: 'Found', kind: 'number' }, { key: 'posted', label: 'Posted', kind: 'number' },
        { key: 'rate', label: 'Posted share', kind: 'percent' }, { key: 'scans', label: 'Scans', kind: 'number' },
      ],
      rows,
    }
  },
}

const content: Def = {
  name: 'surgeshift.content', title: 'Content', risk: 'read', tester: 'yes',
  input: obj({ limit: { type: 'integer', title: 'How many', minimum: 1, maximum: 100 } }),
  summary: 'The latest content pieces SurgeShift drafted, scheduled or published.',
  async run(ctx, input) {
    const ws = await workspace(ctx)
    const brands = await brandsOf(ctx, ws)
    const names = new Map(brands.map((b) => [b.id, b.name]))
    const { data, error } = await ctx.db
      .from('content_pieces')
      .select('id, brand_id, content_type, title, status, scheduled_for, published_at, created_at')
      .eq('user_id', ws.ownerId)
      .order('created_at', { ascending: false })
      .limit((input.limit as number | undefined) ?? 25)
    if (error) throw new ActError(`Couldn't read the content: ${error.message}`, 500)
    type Row = { id: string; brand_id: string; content_type: string; title: string | null; status: string | null; scheduled_for: string | null; published_at: string | null; created_at: string | null }
    const rows = ((data ?? []) as Row[]).map((c) => ({
      id: c.id, title: clip(c.title, 120) || 'Untitled', type: c.content_type.replace(/_/g, ' '), brand: names.get(c.brand_id) ?? '',
      status: c.status ? c.status[0].toUpperCase() + c.status.slice(1) : 'Draft', date: day(c.published_at ?? c.scheduled_for ?? c.created_at),
    }))
    return {
      kind: 'table', title: 'Content', summary: rows.length ? plural(rows.length, 'piece') : 'No content yet',
      columns: [{ key: 'title', label: 'Title' }, { key: 'type', label: 'Type' }, { key: 'brand', label: 'Brand' }, { key: 'status', label: 'Status', kind: 'pill' }, { key: 'date', label: 'Date', kind: 'date' }],
      rows,
    }
  },
}

const connections: Def = {
  name: 'surgeshift.connections', title: 'Connected accounts', risk: 'read', tester: 'yes', input: obj(),
  summary: 'The platform accounts SurgeShift posts with. Tokens never leave SurgeShift.',
  async run(ctx) {
    const ws = await workspace(ctx)
    const { data, error } = await ctx.db.from('platform_connections').select('id, platform, username, expires_at, created_at').eq('user_id', ws.ownerId)
    if (error) throw new ActError(`Couldn't read the connections: ${error.message}`, 500)
    type Row = { id: string; platform: string; username: string | null; expires_at: string | null; created_at: string | null }
    const rows = ((data ?? []) as Row[]).map((c) => ({
      id: c.id, platform: platformName(c.platform), account: c.username ? `${c.platform === 'reddit' ? 'u/' : ''}${c.username}` : '—',
      since: day(c.created_at), token_until: day(c.expires_at),
    }))
    return {
      kind: 'table', title: 'Connected accounts', summary: rows.length ? plural(rows.length, 'account') : 'No accounts connected',
      columns: [{ key: 'platform', label: 'Platform' }, { key: 'account', label: 'Account' }, { key: 'since', label: 'Connected', kind: 'date' }, { key: 'token_until', label: 'Token good until', kind: 'date' }],
      rows,
    }
  },
}

// ── writes ────────────────────────────────────────────────────────────────────────────────────
const dismiss: Def = {
  name: 'opportunity.dismiss', title: 'Dismiss a thread', risk: 'write', tester: 'yes', undo: 'opportunity.restore',
  input: obj({ id: { type: 'string', title: 'Thread', format: 'uuid' }, reason: { type: 'string', title: 'Why (optional)', maxLength: 500 } }, ['id']),
  summary: 'Takes a thread out of the queue. On Tyler’s account the reason teaches SurgeShift what to stop surfacing.',
  async run(ctx, input) {
    const ws = await workspace(ctx)
    const o = await oppOf(ctx, input.id as string)
    if (o.status === 'dismissed') throw new ActError('That thread is already dismissed.', 409)
    if (o.status === 'posted') throw new ActError("That thread was posted. Dismissing it won't take the reply down.", 409)
    const r = await dismissOpportunity(ctx.db, ws, { opportunityId: o.id, reason: (input.reason as string | undefined) ?? null, via: VIA, learn: !ctx.persona.test })
    if (!r.ok) throw new ActError(r.error, r.status)
    return {
      kind: 'write', detail: `Dismissed ${titled(o)}.`, target: `opportunity:${o.id}`,
      before: { status: o.status }, after: { status: 'dismissed', reason: input.reason ?? null },
      undo: { kind: 'opportunity.restore', input: { id: o.id, status: o.status }, label: 'Put it back' },
    }
  },
}

const markPosted: Def = {
  name: 'opportunity.mark_posted', title: 'I posted it', risk: 'write', tester: 'yes', undo: 'opportunity.unpost',
  input: obj({ id: { type: 'string', title: 'Thread', format: 'uuid' }, reply_text: { type: 'string', title: 'What you posted (optional)', maxLength: 10_000 } }, ['id']),
  summary: 'Records a reply you pasted by hand as posted, with the text that went out. Nothing is posted from here.',
  async run(ctx, input) {
    const ws = await workspace(ctx)
    const o = await oppOf(ctx, input.id as string)
    if (o.status === 'posted') throw new ActError('That thread is already marked posted.', 409)
    const r = await markOpportunityPosted(ctx.db, ws, { opportunityId: o.id, replyText: (input.reply_text as string | undefined) ?? null, via: VIA, learn: !ctx.persona.test })
    if (!r.ok) throw new ActError(r.error, r.status)
    if (r.value.already) throw new ActError('That thread is already marked posted.', 409)
    return {
      kind: 'write', detail: `Marked ${titled(o)} as posted by hand. Nothing was posted from here.`, target: `opportunity:${o.id}`,
      before: { status: o.status }, after: { status: 'posted' },
      undo: { kind: 'opportunity.unpost', input: { id: o.id, status: o.status }, label: 'Take the posted mark off' },
    }
  },
}

async function setBrandActive(ctx: Ctx, input: Record<string, unknown>): Promise<WriteResult> {
  const ws = await workspace(ctx)
  const active = input.active as boolean
  const b = (await brandsOf(ctx, ws)).find((x) => x.id === input.id)
  if (!b) throw new ActError("That brand isn't in this workspace.", 404)
  if (!!b.active === active) throw new ActError(active ? `“${b.name}” is already on.` : `“${b.name}” is already paused.`, 409)
  if (active && ctx.persona.test) throw new ActError('The test brand stays paused, so the daily scan and brief never run for it.', 403)
  const { error } = await ctx.db.from('brands').update({ active, updated_at: new Date().toISOString() }).eq('id', b.id).eq('user_id', ws.ownerId)
  if (error) throw new ActError(error.message, 500)
  return {
    kind: 'write',
    detail: active ? `Switched “${b.name}” back on. The daily scan picks it up again.` : `Paused “${b.name}”. The daily scan and morning brief skip it until it’s switched back on.`,
    target: `brand:${b.id}`, before: { active: !!b.active }, after: { active },
    undo: { kind: 'brand.active', input: { id: b.id, active: !active }, label: active ? 'Pause it again' : 'Switch it back on' },
  }
}

const BRAND_ACTIVE_INPUT = obj({ id: { type: 'string', title: 'Brand', format: 'uuid' }, active: { type: 'boolean', title: 'On' } }, ['id', 'active'])

const brandActive: Def = {
  name: 'brand.active', title: 'Pause or resume a brand', risk: 'write', tester: 'yes', undo: 'brand.active', input: BRAND_ACTIVE_INPUT,
  summary: 'A paused brand is skipped by the daily scan, the morning brief and outreach. Its threads stay.',
  run: setBrandActive,
}

// ── public: posting ───────────────────────────────────────────────────────────────────────────
async function postFacts(ctx: Ctx, input: Record<string, unknown>) {
  const ws = await workspace(ctx)
  const o = await oppOf(ctx, input.id as string)
  if (o.status === 'posted') throw new ActError('That thread is already posted.', 409)
  const b = (await brandsOf(ctx, ws)).find((x) => x.id === o.brand_id)
  if (!b) throw new ActError("That thread's brand isn't in this workspace.", 404)
  const text = ((input.reply_text as string | undefined) ?? o.drafted_reply ?? '').trim()
  if (!text) throw new ActError('There is no drafted reply to post. Send the text to post.', 400)
  return { ws, o, b, text }
}

const post: Def = {
  name: 'opportunity.post', title: 'Post a reply', risk: 'confirm', tester: 'no',
  input: obj({ id: { type: 'string', title: 'Thread', format: 'uuid' }, reply_text: { type: 'string', title: 'Reply (optional, the draft by default)', maxLength: 10_000 } }, ['id']),
  summary: 'Posts the reply publicly with the workspace’s connected account, through SurgeShift’s posting rules. It can’t be taken back from here.',
  async preview(ctx, input) {
    const { ws, o, b, text } = await postFacts(ctx, input)
    const [verdict, conn] = await Promise.all([
      evaluatePosting(ctx.db, b, { id: o.id, platform: o.platform, subreddit: o.subreddit, source_published_at: o.source_published_at }),
      ctx.db.from('platform_connections').select('username').eq('user_id', ws.ownerId).eq('platform', o.platform).maybeSingle(),
    ])
    const user = (conn.data as { username?: string | null } | null)?.username
    const as = conn.data ? (user ? ` as ${o.platform === 'reddit' ? 'u/' : ''}${user}` : ' with the connected account') : ''
    const lines = [
      `Posts this reply publicly on ${platformName(o.platform)}${o.platform === 'reddit' && o.subreddit ? ` in r/${o.subreddit}` : ''}${as}, under ${titled(o)} for ${b.name}:`,
      `“${clip(text, 600)}”`,
      'SurgeShift tags its link for tracking and marks the thread posted. It can’t be taken back from here.',
    ]
    if (!conn.data) lines.push(`No ${platformName(o.platform)} account is connected, so SurgeShift will refuse it until one is connected in Settings.`)
    const blocks = verdict.reasons.filter((r) => r.severity === 'block').map((r) => r.message)
    const cautions = verdict.reasons.filter((r) => r.severity !== 'block').map((r) => r.message)
    if (blocks.length) lines.push(`SurgeShift’s posting rules will refuse it: ${blocks.join(' ')}`)
    else if (cautions.length) lines.push(`Heads up: ${cautions.join(' ')}`)
    return lines.join('\n\n')
  },
  async run(ctx, input) {
    const { ws, o, text } = await postFacts(ctx, input)
    const r = await postReply(ctx.db, { opportunityId: o.id, replyText: text, ownerId: ws.ownerId, actorId: ws.user.id, actorName: actorName(ws) })
    if (!r.ok) throw new ActError(r.error, r.status)
    return {
      kind: 'write', detail: `Posted on ${platformName(r.platform)}${r.permalink ? `: ${r.permalink}` : '.'}`, target: `opportunity:${o.id}`,
      before: { status: o.status }, after: { status: 'posted', permalink: r.permalink }, undo: null,
    }
  },
}

const DEFS: Def[] = [account, brandsRead, opportunities, performance, content, connections, dismiss, markPosted, brandActive, post]

export const catalog = () => catalogOf('surgeshift', 'SurgeShift', DEFS)

export const runAction = (ctx: Ctx, name: string, input: unknown, confirmed: boolean) => runDef(DEFS, ctx, name, input, confirmed)

// ── undo ──────────────────────────────────────────────────────────────────────────────────────
const UNDO: Record<string, Schema> = {
  'opportunity.restore': obj({ id: { type: 'string', title: 'Thread', format: 'uuid' }, status: { type: 'string', title: 'Status', enum: ['pending', 'archived'] } }, ['id', 'status']),
  'opportunity.unpost': obj({ id: { type: 'string', title: 'Thread', format: 'uuid' }, status: { type: 'string', title: 'Status', enum: ['pending', 'archived', 'dismissed'] } }, ['id', 'status']),
  'brand.active': BRAND_ACTIVE_INPUT,
}

export async function runUndo(ctx: Ctx, undo: { kind?: unknown; input?: unknown }): Promise<{ detail: string }> {
  const kind = String(undo?.kind ?? '')
  const schema = UNDO[kind]
  if (!schema) throw new ActError("That can't be undone.", 400)
  const input = validate(schema, undo.input)

  if (kind === 'brand.active') return { detail: (await setBrandActive(ctx, input)).detail }

  const ws = await workspace(ctx)
  const o = await oppOf(ctx, input.id as string)
  const status = input.status as string
  if (kind === 'opportunity.restore') {
    if (o.status !== 'dismissed') throw new ActError(`It isn't dismissed any more (it's ${STATUS_LABEL[o.status]?.toLowerCase() ?? o.status}), so it was left as it is.`, 409)
    const { error } = await ctx.db.from('opportunities').update({ status, dismiss_reason: null, dismissed_by: null }).eq('id', o.id)
    if (error) throw new ActError(error.message, 500)
    await forgetSignal(ctx, ws, o.id, ['reject'])
    return { detail: status === 'pending' ? `Put ${titled(o)} back in the queue.` : `Put ${titled(o)} back as it was.` }
  }
  // opportunity.unpost
  if (o.status !== 'posted') throw new ActError(`It isn't marked posted any more, so it was left as it is.`, 409)
  if (o.posted_comment_id) throw new ActError('SurgeShift has a live comment on record for that thread, so it stays posted.', 409)
  const { error } = await ctx.db.from('opportunities').update({ status, posted_at: null, posted_reply_text: null, approved_by: null }).eq('id', o.id)
  if (error) throw new ActError(error.message, 500)
  await forgetSignal(ctx, ws, o.id, ['accept', 'edit'])
  return { detail: `Took the posted mark off ${titled(o)}.` }
}

export { ActError }
export type { Table }
