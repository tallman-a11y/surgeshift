import { randomUUID } from 'node:crypto'
import type { SupabaseClient, User } from '@supabase/supabase-js'
import { createServiceClient } from '@/lib/supabase/service'
import { ActError, findUser, forgetUser, isAppReview, ownerEmail, testerEmail, TESTER_ADDRESS, type Persona, type PersonaKey } from './kit'

/**
 * Who Shift Command acts as inside SurgeShift. Two personas, both chosen HERE from fixed
 * addresses — the caller only says "owner" or "tester", never an id or an email:
 *   owner  — Tyler's own workspace (COMMAND_CENTER_OWNER_EMAIL), the one Angela and Maureen
 *            are members of. Shift Command acts as the owner, never as a member.
 *   tester — Tyler's SurgeShift test account (COMMAND_CENTER_TESTER_EMAIL), marked in its
 *            app_metadata (only the service role can set that). It owns one PAUSED test brand
 *            with made-up threads: every cron (scan, brief, outreach) selects active brands
 *            only, it has no connected platform account, and posting is off for it — so
 *            nothing it does reaches Reddit, YouTube, an inbox, or the learning genome.
 * App Review accounts (appreview@…) are never a persona.
 */

export const TEST_BRAND = 'Shift Command test brand'
export const TEST_FLAG = 'shift_command_tester'

export type AccountFacts = { exists: boolean; member: boolean; flagged: boolean; liveBrands: number }

/** Why this account can't be the persona, or null when it can. Pure. */
export function personaRefusal(key: PersonaKey, email: string, f: AccountFacts): string | null {
  if (isAppReview(email)) return 'App Review accounts are never used from Shift Command.'
  if (!f.exists) return key === 'tester' ? "There's no SurgeShift test account yet." : "Tyler's SurgeShift account wasn't found."
  if (f.member) return key === 'owner'
    ? "Tyler's account is a member of another workspace here, so Shift Command won't act as it."
    : "The test account can't be a member of a real workspace."
  if (key === 'tester') {
    if (!TESTER_ADDRESS.test(email)) return 'The test account must be one of Tyler’s own addresses.'
    if (!f.flagged) return "That account isn't marked as a test account."
    if (f.liveBrands > 0) return 'The test account has a brand switched on. It must stay paused so the daily scan and brief never run for it.'
  }
  return null
}

const cache = new Map<PersonaKey, { at: number; persona: Persona }>()
const label = (k: PersonaKey) => (k === 'owner' ? 'Tyler' : 'Tester')
const emailOf = (k: PersonaKey) => (k === 'owner' ? ownerEmail() : testerEmail())

async function factsFor(admin: SupabaseClient, user: User | null): Promise<AccountFacts> {
  if (!user) return { exists: false, member: false, flagged: false, liveBrands: 0 }
  const [{ data: m }, { count }] = await Promise.all([
    admin.from('workspace_members').select('member_id').eq('member_id', user.id).maybeSingle(),
    admin.from('brands').select('id', { count: 'exact', head: true }).eq('user_id', user.id).eq('active', true),
  ])
  return { exists: true, member: !!m, flagged: user.app_metadata?.[TEST_FLAG] === true, liveBrands: count ?? 0 }
}

export async function resolvePersona(key: PersonaKey, admin: SupabaseClient = createServiceClient()): Promise<Persona> {
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.persona
  const email = emailOf(key)
  const user = await findUser(admin, email)
  const why = personaRefusal(key, email, await factsFor(admin, user))
  if (why || !user) throw new ActError(why ?? 'Account not found.', 409)
  const persona: Persona = { key, userId: user.id, email, label: label(key), test: key === 'tester' }
  cache.set(key, { at: Date.now(), persona })
  return persona
}

/** Forget a cached persona (after the test account is set up, or its brand changes). */
export const forgetPersona = (key: PersonaKey) => cache.delete(key)

export type PersonaCard = { key: PersonaKey; label: string; email: string; test: boolean; ready: boolean; note: string | null }

export async function listPersonas(admin: SupabaseClient = createServiceClient()): Promise<PersonaCard[]> {
  const out: PersonaCard[] = []
  for (const key of ['owner', 'tester'] as const) {
    const base = { key, label: label(key), email: emailOf(key), test: key === 'tester' }
    try {
      await resolvePersona(key, admin)
      out.push({ ...base, ready: true, note: null })
    } catch (e) {
      out.push({ ...base, ready: false, note: e instanceof Error ? e.message : String(e) })
    }
  }
  return out
}

/** Made-up threads for the test brand. Their drafts carry no link, so no tracked code is ever minted. */
const SEED = [
  { title: '[Test] Looking for a simpler way to track rent payments', subreddit: 'shiftcommandtest', score: 82, reply: 'We switched to keeping every lease, payment and repair in one place and it cut our month-end down to an hour. Happy to share what we track.' },
  { title: '[Test] What do you use to find threads worth answering?', subreddit: 'shiftcommandtest', score: 67, reply: 'I keep a short list of keywords per product and check them each morning. The trick is answering the question first and only mentioning a tool if someone asks.' },
  { title: '[Test] Best way to stay on top of maintenance requests?', subreddit: 'shiftcommandtest', score: 54, reply: 'A shared list with photos and a due date per request helped us most. Tenants see the status, so the follow-up texts stopped.' },
]

/** Pending test threads, topped back up whenever the test account has used them all. */
async function seedThreads(admin: SupabaseClient, brandId: string): Promise<number> {
  const { count } = await admin.from('opportunities').select('id', { count: 'exact', head: true }).eq('brand_id', brandId).eq('status', 'pending')
  if (count) return 0
  const stamp = Date.now().toString(36)
  const now = new Date().toISOString()
  const rows = SEED.map((s, i) => ({
    brand_id: brandId,
    platform: 'reddit',
    thread_url: `https://example.com/shift-command-test/${stamp}-${i + 1}`,
    thread_id: `shift-command-test-${stamp}-${i + 1}`,
    title: s.title,
    body: 'A made-up thread for trying SurgeShift from Shift Command. It is not on Reddit.',
    author: 'shift-command-test',
    subreddit: s.subreddit,
    score: s.score,
    score_reason: 'Test data from Shift Command.',
    drafted_reply: s.reply,
    status: 'pending',
    found_at: now,
    source_published_at: now,
  }))
  const { error } = await admin.from('opportunities').insert(rows)
  if (error) throw new ActError(`Couldn't add the test threads: ${error.message}`, 500)
  return rows.length
}

/**
 * Create the SurgeShift test account if it isn't there yet: an auth user created by the service
 * role (address pre-confirmed, random password never kept, no email sent), flagged in app_metadata,
 * owning one paused test brand with made-up threads. Idempotent; tops the threads back up.
 */
export async function setupTester(admin: SupabaseClient = createServiceClient()): Promise<{ created: boolean; seeded: boolean; persona: Persona }> {
  const email = testerEmail()
  if (!TESTER_ADDRESS.test(email) || isAppReview(email)) throw new ActError('The test account must be one of Tyler’s own addresses.', 409)

  forgetUser(email)
  let user = await findUser(admin, email)
  let created = false
  if (!user) {
    const { data, error } = await admin.auth.admin.createUser({
      email,
      email_confirm: true,
      password: `${randomUUID()}${randomUUID()}`, // never stored; the account is driven from Shift Command
      app_metadata: { [TEST_FLAG]: true },
    })
    if (error || !data.user) throw new ActError(`Couldn't create the test account: ${error?.message ?? 'no user'}`, 500)
    user = data.user
    created = true
  } else if (user.app_metadata?.[TEST_FLAG] !== true) {
    // Only an address that already matches Tyler's plus-address pattern gets here.
    const { error } = await admin.auth.admin.updateUserById(user.id, { app_metadata: { ...user.app_metadata, [TEST_FLAG]: true } })
    if (error) throw new ActError(`Couldn't mark the test account: ${error.message}`, 500)
  }
  forgetUser(email)

  const { data: m } = await admin.from('workspace_members').select('member_id').eq('member_id', user.id).maybeSingle()
  if (m) throw new ActError("The test account can't be a member of a real workspace.", 409)

  const { data: brands } = await admin.from('brands').select('id, name, active').eq('user_id', user.id)
  let brand = (brands ?? []).find((b) => b.name === TEST_BRAND) as { id: string; active: boolean } | undefined
  if (!brand) {
    const { data, error } = await admin.from('brands').insert({
      user_id: user.id,
      name: TEST_BRAND,
      tagline: 'Test data for Shift Command',
      description: 'A paused brand that only exists so Shift Command can try SurgeShift as a tester. It is never scanned.',
      url: 'https://example.com',
      keywords: ['shift command test'],
      subreddits: [],
      active: false,
    }).select('id, active').single()
    if (error || !data) throw new ActError(`Couldn't add the test brand: ${error?.message ?? 'no row'}`, 500)
    brand = data as { id: string; active: boolean }
  }
  // Every brand the test account owns stays paused, or the daily scan would spend on it.
  await admin.from('brands').update({ active: false }).eq('user_id', user.id).eq('active', true)

  const added = await seedThreads(admin, brand.id)
  forgetPersona('tester')
  return { created, seeded: added > 0, persona: await resolvePersona('tester', admin) }
}
