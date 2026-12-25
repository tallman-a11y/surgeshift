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
 * Nothing here sends anything anywhere. This build asks, records and shows the choice.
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
