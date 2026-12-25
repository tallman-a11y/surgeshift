/**
 * The server half of "Help Shift learn" (the wording and the pure rules are
 * learning-consent.ts; the record is migration 014, public.learning_consent).
 *
 *  - readLearningConsent: the caller's row, read with the service role after the route
 *    has identified the caller. Fails CLOSED: a missing table or a read error comes back
 *    as `available: false`, so nobody is asked and learning stays off rather than a
 *    deploy that outruns the migration recording nothing behind a sheet.
 *  - recordLearnAnswer / withdrawLearning: the only writers (POST and DELETE
 *    /api/learning-consent). Service role and server clock; the table has no insert,
 *    update or delete policy, so a browser session cannot write it.
 *
 *  - mayLearnFrom / accountsWithYes / onlyFromYesAccounts: THE GATE. Anything that would
 *    use an account's work across accounts, or to train a model, asks here first. True only
 *    while that person's row says learn_answer = 'yes'. No row, a no, a withdrawn yes, a
 *    missing table or any read error is a no.
 *
 * Nothing here sends anything anywhere.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { createServiceClient } from '@/lib/supabase/service'
import {
  LEARN_ASK_VERSION, learningOn,
  type LearnAnswer, type LearnSurface, type LearningConsentRow,
} from '@/lib/learning-consent'

const TABLE = 'learning_consent'
const COLUMNS = 'user_id, terms_accepted_at, terms_version, learn_answer, learn_answered_at, learn_version, learn_surface, learn_withdrawn_at, created_at, updated_at'

type Db = Pick<SupabaseClient, 'from'>

export type ConsentRead =
  | { available: true; row: LearningConsentRow | null }
  | { available: false; row: null }

export type ConsentWrite =
  | { ok: true; row: LearningConsentRow }
  | { ok: false; error: string }

/** The caller's row, or null when they have none. `available: false` when it could not be read. */
export async function readLearningConsent(userId: string, db: Db = createServiceClient()): Promise<ConsentRead> {
  try {
    const { data, error } = await db.from(TABLE).select(COLUMNS).eq('user_id', userId).maybeSingle()
    if (error) {
      console.error('[learning-consent] read failed (treated as not asked, learning off):', error.message)
      return { available: false, row: null }
    }
    return { available: true, row: (data as LearningConsentRow | null) ?? null }
  } catch (e) {
    console.error('[learning-consent] read threw (treated as not asked, learning off):', e instanceof Error ? e.message : String(e))
    return { available: false, row: null }
  }
}

/**
 * Record a yes or a no. A yes after a withdrawal is a new yes: learn_withdrawn_at keeps
 * the time of the last switch-off as history. A no given to a saved yes is a withdrawal
 * and is stamped as one.
 */
export async function recordLearnAnswer(
  userId: string,
  answer: LearnAnswer,
  surface: LearnSurface,
  db: Db = createServiceClient(),
): Promise<ConsentWrite> {
  const before = await readLearningConsent(userId, db)
  if (!before.available) return { ok: false, error: 'The record could not be read.' }
  const now = new Date().toISOString()
  const withdrawing = answer === 'no' && learningOn(before.row)
  const { data, error } = await db
    .from(TABLE)
    .upsert({
      user_id: userId,
      learn_answer: answer,
      learn_answered_at: now,
      learn_version: LEARN_ASK_VERSION,
      learn_surface: surface,
      ...(withdrawing ? { learn_withdrawn_at: now } : {}),
      updated_at: now,
    }, { onConflict: 'user_id' })
    .select(COLUMNS)
    .single()
  if (error || !data) {
    console.error('[learning-consent] write failed:', error?.message ?? 'no row returned')
    return { ok: false, error: 'The answer could not be saved.' }
  }
  return { ok: true, row: data as LearningConsentRow }
}

/**
 * Switch a yes off. Sets learn_answer to 'no' and stamps learn_withdrawn_at, so a reader
 * that checks only learn_answer never treats a withdrawn yes as a yes. With no saved yes
 * there is nothing to withdraw and the row is left exactly as it is (in particular an
 * account that was never asked is still asked).
 */
export async function withdrawLearning(
  userId: string,
  surface: LearnSurface = 'settings',
  db: Db = createServiceClient(),
): Promise<ConsentWrite | { ok: true; row: LearningConsentRow | null; unchanged: true }> {
  const before = await readLearningConsent(userId, db)
  if (!before.available) return { ok: false, error: 'The record could not be read.' }
  if (!learningOn(before.row)) return { ok: true, row: before.row, unchanged: true }
  return recordLearnAnswer(userId, 'no', surface, db)
}

// ── The gate ─────────────────────────────────────────────────────────────────────────────
//
// What waits for a yes: anything that saves or reads an account's work so it can shape what
// OTHER accounts get, or so it can train a model. In SurgeShift that is the accept / edit /
// reject record (shift_feedback), the distill job into shift_collective_patterns, the
// patterns going into a prompt, and the fine-tune export.
//
// What does not: an account's own data used only for that same account (its drafts, its
// results and calibration on the Performance page, Shift's memory of it). That is running
// the product, and the privacy page says so.
//
// SurgeShift has no kind of account that is never asked (no students, borrowers, clients
// or under-18 marker), so there is no such exclusion here. If one is ever added, it goes in
// accountsWithYes, which every check below passes through.

const IN_CHUNK = 100

/**
 * Of these people, the ones whose answer is yes right now. Fails CLOSED: if any read
 * errors or throws, nobody is returned. Never throws.
 */
export async function accountsWithYes(
  userIds: Iterable<string | null | undefined>,
  db?: Db,
): Promise<Set<string>> {
  const ids = [...new Set([...userIds].filter((id): id is string => typeof id === 'string' && id.length > 0))]
  const yes = new Set<string>()
  if (ids.length === 0) return yes
  try {
    const client = db ?? createServiceClient()
    for (let i = 0; i < ids.length; i += IN_CHUNK) {
      const { data, error } = await client
        .from(TABLE)
        .select('user_id, learn_answer')
        .in('user_id', ids.slice(i, i + IN_CHUNK))
        .eq('learn_answer', 'yes')
      if (error) {
        console.error('[learning-consent] gate read failed (treated as no):', error.message)
        return new Set()
      }
      for (const row of (data ?? []) as Array<Pick<LearningConsentRow, 'user_id' | 'learn_answer'>>) {
        if (learningOn(row)) yes.add(row.user_id)
      }
    }
    return yes
  } catch (e) {
    console.error('[learning-consent] gate read threw (treated as no):', e instanceof Error ? e.message : String(e))
    return new Set()
  }
}

/** May this person's work be used across accounts or for training? Any read error = false. */
export async function mayLearnFrom(userId: string | null | undefined, db?: Db): Promise<boolean> {
  if (!userId) return false
  return (await accountsWithYes([userId], db)).has(userId)
}

/**
 * The people a learning signal belongs to: the account it is filed under (the workspace
 * owner, whose drafts and threads it holds) and, in a shared workspace, the member whose
 * judgement it records (metadata.actor_id). Each answers for themself, so BOTH must have
 * said yes.
 */
export function signalPeople(row: { user_id?: string | null; metadata?: unknown }): string[] {
  const actor = (row.metadata as { actor_id?: unknown } | null | undefined)?.actor_id
  return [...new Set([row.user_id, typeof actor === 'string' ? actor : null]
    .filter((id): id is string => typeof id === 'string' && id.length > 0))]
}

/** True only when every person given has a yes right now (and at least one was given). */
export async function mayLearnFromAll(userIds: Array<string | null | undefined>, db?: Db): Promise<boolean> {
  const ids = userIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
  if (ids.length === 0) return false
  const yes = await accountsWithYes(ids, db)
  return ids.every((id) => yes.has(id))
}

/**
 * For the distill job and the export: keep only the signals whose people all have a yes
 * right now. Rows from accounts that never answered, said no, or later switched it off are
 * left out (and left in the table: nothing is deleted). A row with no account is left out.
 */
export async function onlyFromYesAccounts<T extends { user_id?: string | null; metadata?: unknown }>(
  rows: T[],
  db?: Db,
): Promise<T[]> {
  if (rows.length === 0) return []
  const yes = await accountsWithYes(rows.flatMap(signalPeople), db)
  return rows.filter((row) => {
    const people = signalPeople(row)
    return !!row.user_id && people.length > 0 && people.every((id) => yes.has(id))
  })
}
