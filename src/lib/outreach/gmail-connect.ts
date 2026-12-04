import { NextRequest, NextResponse } from 'next/server'
import { cookies } from 'next/headers'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createServiceClient } from '@/lib/supabase/service'
import { gmailProfile, listSendAs } from './gmail'

/**
 * Second half of "Connect Gmail" (see /api/auth/gmail): exchange the code, prove
 * the mailbox works, store the grant, and pick the sending address — an alias on
 * the brand's own domain when the mailbox has one, else the mailbox itself.
 */
export async function handleGmailCallback(req: NextRequest, supabase: SupabaseClient, userId: string): Promise<NextResponse> {
  const appUrl = process.env.NEXT_PUBLIC_APP_URL!
  const back = (q: string) => NextResponse.redirect(`${appUrl}/outreach?${q}`)
  const { searchParams } = req.nextUrl
  const code = searchParams.get('code')
  const state = searchParams.get('state')

  const cookieStore = await cookies()
  const saved = cookieStore.get('gmail_oauth_state')?.value
  cookieStore.delete('gmail_oauth_state')
  if (searchParams.get('error') || !code) return back('gmail=denied')
  if (!state || state !== saved) return back('gmail=state')

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: process.env.GOOGLE_CLIENT_ID!,
      client_secret: process.env.GOOGLE_CLIENT_SECRET!,
      redirect_uri: `${appUrl}/api/auth/youtube/callback`,
      grant_type: 'authorization_code',
    }),
  })
  if (!tokenRes.ok) return back('gmail=token')
  const tokens = await tokenRes.json() as { access_token: string; refresh_token?: string; expires_in: number; scope?: string }

  if (!tokens.scope?.includes('gmail.send')) return back('gmail=scope')

  // Prove the mailbox answers before claiming it's connected. The common failure
  // is the Gmail API not being enabled on the Google Cloud project — say exactly that.
  let account: string
  let aliases: string[]
  try {
    account = (await gmailProfile(tokens.access_token)).emailAddress
    aliases = (await listSendAs(tokens.access_token)).map(s => s.sendAsEmail.toLowerCase())
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return back(`gmail=api&detail=${encodeURIComponent(msg.slice(0, 300))}`)
  }

  const admin = createServiceClient()
  await admin.from('platform_connections').upsert({
    user_id: userId,
    platform: 'gmail',
    access_token: tokens.access_token,
    refresh_token: tokens.refresh_token ?? null,
    expires_at: new Date(Date.now() + tokens.expires_in * 1000).toISOString(),
    username: account.toLowerCase(),
    updated_at: new Date().toISOString(),
  }, { onConflict: 'user_id,platform' })

  // Default sender per outreach brand: an alias on the brand's own domain, else the mailbox.
  const { data: brands } = await supabase
    .from('brands').select('id, url, sender_email').eq('user_id', userId).not('outreach_queries', 'is', null)
  for (const b of brands ?? []) {
    const current = (b.sender_email as string | null)?.toLowerCase()
    if (current && aliases.includes(current)) continue
    let host = ''
    try { host = new URL(b.url as string).hostname.replace(/^www\./, '') } catch { /* no url */ }
    const onBrand = aliases.find(a => host && a.endsWith(`@${host}`))
    await admin.from('brands').update({ sender_email: onBrand ?? account.toLowerCase() }).eq('id', b.id)
  }

  return back('gmail=connected')
}
