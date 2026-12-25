import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { deleteAccount } from '@/lib/account-delete'
import { DELETE_CONFIRM_WORD } from '@/lib/account-delete-confirm'
import { allow } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 60

/**
 * Settings → Delete account. POST only; the person deletes their OWN account.
 *
 * Who is deleted comes from the session cookie and nowhere else: the body carries only
 * the typed confirmation word, and any id sent in it is ignored. A request another site
 * started is refused, and a few tries per ten minutes is the limit for one person.
 * What is removed, and in what order, is in src/lib/account-delete.ts.
 */

const NO_STORE = { 'Cache-Control': 'no-store' }
const TRIES = 5
const WINDOW_MS = 10 * 60_000

export async function POST(req: NextRequest) {
  if (req.headers.get('sec-fetch-site') === 'cross-site') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers: NO_STORE })
  }
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })

  if (!allow(`account-delete:${user.id}`, TRIES, WINDOW_MS)) {
    return NextResponse.json({ error: 'Too many tries. Wait ten minutes and try again.' }, { status: 429, headers: NO_STORE })
  }

  let body: { confirm?: unknown }
  try {
    body = await req.json() as { confirm?: unknown }
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400, headers: NO_STORE })
  }
  if (body.confirm !== DELETE_CONFIRM_WORD) {
    return NextResponse.json({ error: `Type ${DELETE_CONFIRM_WORD} to confirm.` }, { status: 400, headers: NO_STORE })
  }

  const result = await deleteAccount(user.id)
  if (!result.ok) {
    return NextResponse.json({ error: result.error, left: result.left }, { status: result.status, headers: NO_STORE })
  }

  // The sign-in is gone; clear this browser's session cookies so the next page is the public one.
  try { await supabase.auth.signOut({ scope: 'local' }) } catch { /* nothing left to sign out of */ }
  return NextResponse.json({ ok: true, revokeFailures: result.revokeFailures }, { headers: NO_STORE })
}
