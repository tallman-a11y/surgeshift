import type { SupabaseClient, User } from '@supabase/supabase-js'

/**
 * Shared workspace (migration 012). Tyler owns every brand row; a member (Angela, Maureen) is a separate sign-in
 * with full access to the owner's workspace. Every data read/write keys on `ownerId`; who acted is `user.id`.
 *
 * RLS enforces the same rule in the database (public.workspace_owner()), so a route that forgets this helper
 * shows a member nothing rather than leaking anything — but it must still use ownerId, or a member sees an
 * empty app. Use `ownerId` for data, `user.id` for "who did it" (approved_by, dismissed_by, chat memory).
 */
export type Walkthrough = { step?: number; done?: boolean; updated_at?: string }

export type Workspace = {
  user: User
  /** The workspace owner — the member's owner, or the caller themselves. */
  ownerId: string
  isOwner: boolean
  member: { firstName: string | null; ownerName: string; walkthrough: Walkthrough } | null
}

export async function getWorkspace(supabase: SupabaseClient): Promise<Workspace | null> {
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return null
  const { data: m } = await supabase
    .from('workspace_members')
    .select('owner_id, first_name, owner_name, walkthrough')
    .eq('member_id', user.id)
    .maybeSingle()
  if (!m) return { user, ownerId: user.id, isOwner: true, member: null }
  const row = m as { owner_id: string; first_name: string | null; owner_name: string | null; walkthrough: Walkthrough | null }
  return {
    user,
    ownerId: row.owner_id,
    isOwner: false,
    member: { firstName: row.first_name, ownerName: row.owner_name || 'Tyler', walkthrough: row.walkthrough ?? {} },
  }
}

/** A short "who" for notes and reasons: "Angela", or the email's local part. */
export function actorName(ws: Workspace): string {
  return ws.member?.firstName || ws.user.email?.split('@')[0] || 'someone'
}

/** How Shift names the workspace owner to whoever is signed in. */
export function ownerLabel(ws: Workspace): string {
  return ws.member?.ownerName ?? 'you'
}

/** True when this sign-in is a member of someone else's workspace (not an owner). */
export async function isWorkspaceMember(supabase: SupabaseClient, userId: string): Promise<boolean> {
  const { data } = await supabase.from('workspace_members').select('member_id').eq('member_id', userId).maybeSingle()
  return !!data
}
