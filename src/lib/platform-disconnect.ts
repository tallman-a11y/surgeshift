import type { SupabaseClient } from '@supabase/supabase-js'
import { createServiceClient } from '@/lib/supabase/service'
import { getValidToken, revokeConnection, type PlatformConnection } from '@/lib/platform-tokens'

/**
 * Disconnect one outside account (Settings → Disconnect), for the workspace owner.
 *
 *   1. Gmail only: end the outreach sequences still under way. Their follow-ups were to
 *      go out as replies inside threads that live in this mailbox; with it gone they
 *      cannot be sent, and a different mailbox connected later could not reply in those
 *      threads either (Gmail would refuse every hourly try). So each person mid-sequence
 *      is marked finished and their unsent follow-up drafts are cancelled. People
 *      approved but not yet emailed are left as they are: nothing has gone out to them,
 *      and the sender simply reports "connect a mailbox" until one is connected.
 *   2. Ask the platform to cancel the access it gave us. A platform that does not answer
 *      is logged and does not stop the disconnect.
 *   3. Delete the stored keys.
 *   4. YouTube and Gmail share one Google app. If both were connected with the same
 *      Google account, cancelling one cancels the other at Google, so check the other
 *      and say so instead of leaving it to fail later.
 */

export const DISCONNECTABLE = ['reddit', 'youtube', 'gmail'] as const
export type Disconnectable = typeof DISCONNECTABLE[number]
export const PLATFORM_LABEL: Record<Disconnectable, string> = { reddit: 'Reddit', youtube: 'YouTube', gmail: 'Gmail' }

export function isDisconnectable(v: unknown): v is Disconnectable {
  return typeof v === 'string' && (DISCONNECTABLE as readonly string[]).includes(v)
}

export const STOPPED_REASON = 'Gmail was disconnected before the follow-ups went out'

export type DisconnectResult =
  | {
      ok: true
      wasConnected: boolean
      /** The platform confirmed it cancelled our access (or it was already gone). */
      revoked: boolean
      /** Gmail only: how many people mid-sequence had their remaining follow-ups cancelled. */
      stoppedSequences: number
      /** The other Google connection, when there is one: did it survive? */
      sibling: null | { platform: Disconnectable; live: boolean }
      message: string
    }
  | { ok: false; error: string }

const chunks = <T,>(list: T[], size = 100): T[][] =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size))

/** End every outreach sequence under way for this owner. Returns how many, or an error. */
async function stopOpenSequences(db: SupabaseClient, ownerId: string): Promise<{ stopped: number } | { error: string }> {
  const brands = await db.from('brands').select('id').eq('user_id', ownerId)
  if (brands.error) return { error: brands.error.message }
  const brandIds = (brands.data ?? []).map((b) => (b as { id: string }).id)
  if (!brandIds.length) return { stopped: 0 }

  const open = await db.from('outreach_prospects').select('id').in('brand_id', brandIds).eq('status', 'active')
  if (open.error) return { error: open.error.message }
  const ids = (open.data ?? []).map((p) => (p as { id: string }).id)

  for (const part of chunks(ids)) {
    const drafts = await db.from('outreach_messages').update({ status: 'cancelled' }).in('prospect_id', part).eq('status', 'draft')
    if (drafts.error) return { error: drafts.error.message }
    const people = await db.from('outreach_prospects').update({
      status: 'finished', next_send_at: null, skip_reason: STOPPED_REASON, updated_at: new Date().toISOString(),
    }).in('id', part)
    if (people.error) return { error: people.error.message }
  }
  return { stopped: ids.length }
}

export async function disconnectPlatform(
  ownerId: string,
  platform: Disconnectable,
  db: SupabaseClient = createServiceClient(),
): Promise<DisconnectResult> {
  const label = PLATFORM_LABEL[platform]
  const tryAgain = `${label} was not disconnected. Please try again.`

  const found = await db.from('platform_connections').select('*').eq('user_id', ownerId).eq('platform', platform).maybeSingle()
  if (found.error) return { ok: false, error: tryAgain }
  const conn = found.data as PlatformConnection | null
  if (!conn) {
    return { ok: true, wasConnected: false, revoked: true, stoppedSequences: 0, sibling: null, message: `${label} is not connected.` }
  }

  let stoppedSequences = 0
  if (platform === 'gmail') {
    const stopped = await stopOpenSequences(db, ownerId)
    if ('error' in stopped) {
      console.error(`[disconnect] could not end the open outreach sequences: ${stopped.error}`)
      return { ok: false, error: tryAgain }
    }
    stoppedSequences = stopped.stopped
  }

  const revoked = await revokeConnection(conn)
  if (!revoked.ok) console.error(`[disconnect] ${label} did not confirm cancelling access: ${revoked.detail ?? 'no detail'}`)

  const removed = await db.from('platform_connections').delete().eq('user_id', ownerId).eq('platform', platform)
  if (removed.error) return { ok: false, error: tryAgain }

  let sibling: null | { platform: Disconnectable; live: boolean } = null
  if (platform !== 'reddit') {
    const other: Disconnectable = platform === 'gmail' ? 'youtube' : 'gmail'
    const { data } = await db.from('platform_connections').select('*').eq('user_id', ownerId).eq('platform', other).maybeSingle()
    if (data) {
      let live = true
      try { await getValidToken(db, data as PlatformConnection, { force: true }) } catch { live = false }
      sibling = { platform: other, live }
    }
  }

  const parts = [`${label} disconnected.`]
  if (!revoked.ok) {
    parts.push(platform === 'reddit'
      ? 'The stored keys are deleted. Reddit did not confirm it cancelled access; you can also remove SurgeShift at reddit.com/prefs/apps.'
      : 'The stored keys are deleted. Google did not confirm it cancelled access; you can also remove SurgeShift at myaccount.google.com/permissions.')
  }
  if (stoppedSequences > 0) {
    parts.push(`${stoppedSequences === 1 ? '1 person was' : `${stoppedSequences} people were`} part-way through their emails: the follow-ups that had not gone out are cancelled.`)
  }
  if (sibling) {
    const otherLabel = PLATFORM_LABEL[sibling.platform]
    parts.push(sibling.live
      ? `If ${otherLabel} was connected with the same Google account, Google may cancel its access too. This page will show Reconnect if that happens.`
      : `${otherLabel} used the same Google account, so Google cancelled its access too. Reconnect ${otherLabel} to keep using it.`)
  }

  return { ok: true, wasConnected: true, revoked: revoked.ok, stoppedSequences, sibling, message: parts.join(' ') }
}
