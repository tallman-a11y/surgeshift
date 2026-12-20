import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { isWorkspaceMember } from '@/lib/workspace'
import { cookies } from 'next/headers'
import { GMAIL_SCOPES } from '@/lib/outreach/gmail'

/**
 * Connect the mailbox outbound email goes out from.
 *
 * Returns through the YouTube callback URL on purpose: that redirect URI is the
 * one already registered on the Google OAuth client, so connecting Gmail needs
 * no change in Google Cloud. The callback tells the two apart by the state
 * prefix ("gmail.").
 */
export async function GET() {
  const appUrl = process.env.NEXT_PUBLIC_APP_URL!
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.redirect(`${appUrl}/login?next=/outreach`)
  // Posting accounts belong to the workspace owner. Members post through them but never connect or replace them.
  if (await isWorkspaceMember(supabase, user.id)) return NextResponse.redirect(`${appUrl}/outreach?gmail=owner_only`)

  const state = `gmail.${crypto.randomUUID()}`
  const cookieStore = await cookies()
  cookieStore.set('gmail_oauth_state', state, { httpOnly: true, secure: true, maxAge: 600, path: '/' })

  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID!,
    redirect_uri: `${appUrl}/api/auth/youtube/callback`,
    response_type: 'code',
    scope: GMAIL_SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'false',
    state,
  })
  return NextResponse.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`)
}
