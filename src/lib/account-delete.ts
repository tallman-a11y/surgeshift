import type { SupabaseClient } from '@supabase/supabase-js'
import { createServiceClient } from '@/lib/supabase/service'
import { SUPPORT_EMAIL } from '@/lib/learning-consent'
import { revokeConnection, type PlatformConnection } from '@/lib/platform-tokens'

/**
 * Delete one account, asked for by the person signed in to it (Settings → Delete account).
 *
 * The rule for what goes: every row keyed to THIS person's own user id, and nothing
 * else. For a workspace owner that is the workspace (brands and everything under them).
 * For a member of someone else's workspace it is their own sign-in, memory and answers;
 * the owner's workspace is keyed to the owner's id, so it is never in reach of this code.
 *
 * The order: look first, then delete the data, then the sign-in last.
 *   - An owner whose workspace other people still sign in to is refused before anything
 *     is touched. Their access is theirs; this never removes it for them.
 *   - Connected accounts are cancelled at Reddit / Google first. A platform that does not
 *     answer is logged and does not stop the deletion: the stored keys are deleted anyway.
 *   - Each delete is checked. If one fails, nothing after it runs, the sign-in is still
 *     there, and the answer says what is left. Running it again picks up where it stopped.
 *   - The sign-in (auth user) goes only after every data step succeeded, so there is
 *     never data left behind with no owner.
 *
 * The one thing kept on purpose is the do-not-email list (outreach_suppressions): an
 * address that unsubscribed or bounced stays on it. That table has no foreign key to the
 * account or to a brand, so no cascade can reach it, and this file never names it in a
 * delete. The test in account-delete.test.ts holds that line.
 *
 * Tables whose foreign keys are written in this repo's migrations are removed through
 * their parents (outreach_messages with their prospect, link_visits and link_conversions
 * with their link, reply_outcomes with their opportunity). The four oldest tables
 * (brands, opportunities, platform_connections, scan_runs) have no migration here, so
 * nothing is assumed about them: their rows are deleted by name before the sign-in.
 */

export type DeleteAccountResult =
  | { ok: true; kind: 'owner' | 'member'; revokeFailures: string[] }
  | { ok: false; status: number; error: string; left: string[] }

type DbError = { code?: string; message?: string } | null

/** A table that is not there yet (a migration not applied) holds nothing to delete. */
function missingTable(error: DbError): boolean {
  return !!error && (error.code === '42P01' || error.code === 'PGRST205')
}

const PLATFORM_LABEL: Record<string, string> = { reddit: 'Reddit', youtube: 'YouTube', gmail: 'Gmail' }

function fail(status: number, error: string, left: string[] = []): DeleteAccountResult {
  return { ok: false, status, error, left }
}

export async function deleteAccount(userId: string, db: SupabaseClient = createServiceClient()): Promise<DeleteAccountResult> {
  const cannotRead = () => fail(500, `We could not read your account just now, so nothing was deleted. Try again, or email ${SUPPORT_EMAIL}.`)
  if (!userId) return cannotRead()

  // ── 1. Look first. Nothing is changed in this block. ──
  let isMember = false
  let brandIds: string[] = []
  let connections: PlatformConnection[] = []
  try {
    const mine = await db.from('workspace_members').select('member_id').eq('member_id', userId).maybeSingle()
    if (mine.error && !missingTable(mine.error)) return cannotRead()
    isMember = !!mine.data

    const others = await db.from('workspace_members').select('member_id').eq('owner_id', userId)
    if (others.error && !missingTable(others.error)) return cannotRead()
    const count = (others.data ?? []).length
    if (count > 0) {
      return fail(409,
        `${count === 1 ? 'One other person still signs' : `${count} other people still sign`} in to your workspace. `
        + `Their access has to be removed before you can delete your account, and SurgeShift will not remove it for you. `
        + `There is no button for that yet: email ${SUPPORT_EMAIL} and we will remove it, then delete your account here.`)
    }

    const brands = await db.from('brands').select('id').eq('user_id', userId)
    if (brands.error) return cannotRead()
    brandIds = (brands.data ?? []).map((b) => (b as { id: string }).id)

    const conns = await db.from('platform_connections').select('*').eq('user_id', userId)
    if (conns.error) return cannotRead()
    connections = (conns.data ?? []) as PlatformConnection[]
  } catch {
    return cannotRead()
  }

  // ── 2. Cancel the access Reddit and Google gave us. Logged, never blocking. ──
  const revokeFailures: string[] = []
  for (const conn of connections) {
    const label = PLATFORM_LABEL[conn.platform] ?? conn.platform
    const revoked = await revokeConnection(conn)
    if (!revoked.ok) {
      revokeFailures.push(label)
      console.error(`[account-delete] ${label} did not confirm cancelling access: ${revoked.detail ?? 'no detail'}`)
    }
  }

  // ── 3. Delete the data, each step checked. ──
  const byBrand = (table: string) => async (): Promise<DbError> =>
    brandIds.length ? (await db.from(table).delete().in('brand_id', brandIds)).error : null
  const byUser = (table: string, column = 'user_id') => async (): Promise<DbError> =>
    (await db.from(table).delete().eq(column, userId)).error

  const steps: Array<{ what: string; run: () => Promise<DbError> }> = [
    { what: 'connected account keys', run: byUser('platform_connections') },
    { what: 'outreach prospects and the emails sent to them', run: byBrand('outreach_prospects') },
    { what: 'outreach searches', run: byBrand('outreach_searches') },
    { what: 'tracked links and their visits', run: byBrand('tracked_links') },
    { what: 'posts', run: byBrand('content_pieces') },
    { what: 'posts', run: byUser('content_pieces') },
    { what: 'post ideas', run: byBrand('content_themes') },
    { what: 'post ideas', run: byUser('content_themes') },
    { what: 'drafts and their results', run: byBrand('opportunities') },
    { what: 'scan history', run: byBrand('scan_runs') },
    { what: 'scan history', run: byUser('scan_runs') },
    { what: 'community posting rules', run: byUser('subreddit_policies') },
    { what: 'the record of notices sent to you', run: byUser('notification_log') },
    { what: 'learning records', run: byUser('shift_feedback') },
    // What a member did with a draft is filed under the workspace owner, with the member named inside.
    { what: 'learning records', run: byUser('shift_feedback', 'metadata->>actor_id') },
    { what: 'learning records', run: byUser('shift_learning_outcomes') },
    { what: "Shift's memory", run: byUser('shift_memory') },
    { what: 'problem reports', run: byUser('bug_reports', 'reporter_user_id') },
    { what: 'ideas you sent', run: byUser('product_ideas', 'reporter_user_id') },
    { what: 'ideas you sent', run: byUser('product_ideas', 'owner_id') },
    { what: 'brands', run: byUser('brands') },
    { what: 'your Help Shift learn answer', run: byUser('learning_consent') },
    { what: 'your place in the workspace', run: byUser('workspace_members', 'member_id') },
  ]

  for (let i = 0; i < steps.length; i++) {
    let error: DbError
    try {
      error = await steps[i].run()
    } catch (e) {
      error = { message: e instanceof Error ? e.message : String(e) }
    }
    if (error && !missingTable(error)) {
      console.error(`[account-delete] stopped at "${steps[i].what}": ${error.code ?? ''} ${error.message ?? ''}`)
      const left = [...new Set(steps.slice(i).map((s) => s.what)), 'your sign-in']
      return fail(500,
        `We could not finish deleting your account. Still there: ${left.join(', ')}. `
        + `Your sign-in still works. Try again, or email ${SUPPORT_EMAIL} and we will finish it.`,
        left)
    }
  }

  // ── 4. The sign-in, last. ──
  try {
    const { error } = await db.auth.admin.deleteUser(userId)
    if (error) throw error
  } catch (e) {
    console.error(`[account-delete] data deleted, sign-in not removed: ${e instanceof Error ? e.message : String(e)}`)
    return fail(500,
      `Your data was deleted, but the sign-in itself could not be removed. Try again, or email ${SUPPORT_EMAIL} and we will remove it.`,
      ['your sign-in'])
  }

  return { ok: true, kind: isMember ? 'member' : 'owner', revokeFailures }
}
