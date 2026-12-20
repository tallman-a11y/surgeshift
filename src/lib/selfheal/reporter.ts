import { createServiceClient } from '@/lib/supabase/service'

export type ReporterRole = 'owner' | 'member' | 'unknown'

/** The founder's sign-ins. Tyler is never sent his own "it's fixed" note twice, and his reports skip nothing. */
const FOUNDER_EMAILS = new Set(['t.allman@allshiftai.com', 't.allman@allsupholdings.com'])

export function isFounderEmail(email: string | null | undefined): boolean {
  return !!email && FOUNDER_EMAILS.has(email.trim().toLowerCase())
}

export type Reporter = {
  userId: string
  role: ReporterRole
  /** The workspace the reporter works in: a member's owner, else themselves. */
  ownerId: string
  /** First name for a member (workspace_members.first_name), else null. */
  firstName: string | null
}

/**
 * Who is telling Shift something. A member (Angela, Maureen — migration 012) works inside Tyler's workspace;
 * everyone else is the owner of their own. Read with the service client: this runs server-side only, and a
 * missing workspace_members table (before 012) just means "owner".
 */
export async function resolveReporter(userId: string): Promise<Reporter> {
  try {
    const { data, error } = await createServiceClient()
      .from('workspace_members')
      .select('owner_id, first_name')
      .eq('member_id', userId)
      .maybeSingle()
    if (!error && data) {
      const row = data as { owner_id: string; first_name: string | null }
      return { userId, role: 'member', ownerId: row.owner_id, firstName: row.first_name }
    }
  } catch {
    /* fall through: treat as the owner of their own workspace */
  }
  return { userId, role: 'owner', ownerId: userId, firstName: null }
}
