import { createClient } from '@/lib/supabase/server'
import { getWorkspace } from '@/lib/workspace'
import { createServiceClient } from '@/lib/supabase/service'
import { redirect } from 'next/navigation'
import { getValidToken, type PlatformConnection } from '@/lib/platform-tokens'
import { listSendAs } from '@/lib/outreach/gmail'
import { missingForSending } from '@/lib/outreach/compliance'
import OutreachClient, { type DraftCard, type FlightRow, type OutreachSetup } from './_components/OutreachClient'

export const metadata = { title: 'Outreach — SurgeShift' }
export const dynamic = 'force-dynamic'

const NOTICE: Record<string, string> = {
  connected: 'Gmail connected.',
  denied: 'Gmail wasn’t connected — the Google screen was closed or declined.',
  state: 'That Google sign-in expired. Try Connect Gmail again.',
  token: 'Google didn’t hand back access. Try Connect Gmail again.',
  scope: 'Google connected without permission to send. Try again and leave both boxes ticked.',
  owner_only: 'Only the workspace owner can connect the mailbox.',
}

export default async function OutreachPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams
  const supabase = await createClient()
  const ws = await getWorkspace(supabase)
  if (!ws) redirect('/login?next=/outreach')
  const { ownerId } = ws

  const { data: brandRows } = await supabase
    .from('brands')
    .select('id, name, sender_name, sender_email, mailing_address, outreach_daily_new, outreach_video_url, outreach_queries')
    .eq('user_id', ownerId)
    .not('outreach_queries', 'is', null)
    .order('created_at')
  const brand = brandRows?.[0] as (OutreachSetup & { outreach_queries: string[] }) | undefined

  const admin = createServiceClient()
  const { data: conn } = await admin
    .from('platform_connections').select('*').eq('user_id', ownerId).eq('platform', 'gmail').maybeSingle()

  // The addresses this mailbox may send as (aliases on the brand's domain included).
  let sendAs: string[] = []
  let gmailError: string | null = null
  if (conn) {
    try {
      const token = await getValidToken(admin, conn as PlatformConnection)
      sendAs = (await listSendAs(token)).map(s => s.sendAsEmail.toLowerCase())
    } catch (e) {
      gmailError = e instanceof Error ? e.message : String(e)
    }
  }

  let drafts: DraftCard[] = []
  let flight: FlightRow[] = []
  const counts: Record<string, number> = {}
  if (brand) {
    const { data: all } = await supabase
      .from('outreach_prospects')
      .select('status')
      .eq('brand_id', brand.id)
      .limit(5000)
    for (const r of all ?? []) counts[r.status as string] = (counts[r.status as string] ?? 0) + 1

    const { data: d } = await supabase
      .from('outreach_prospects')
      .select('id, company, contact_name, email, website, city, state, fit_score, fit_reason, created_at, outreach_messages(step, subject, body)')
      .eq('brand_id', brand.id)
      .eq('status', 'drafted')
      .order('fit_score', { ascending: false })
      .limit(30)
    drafts = (d ?? []).map(p => ({
      ...(p as unknown as Omit<DraftCard, 'messages'>),
      messages: ((p as { outreach_messages?: DraftCard['messages'] }).outreach_messages ?? []).sort((a, b) => a.step - b.step),
    }))

    const { data: f } = await supabase
      .from('outreach_prospects')
      .select('id, company, email, city, state, status, step, next_send_at, replied_at, updated_at')
      .eq('brand_id', brand.id)
      .in('status', ['approved', 'active', 'replied', 'finished', 'unsubscribed', 'bounced', 'failed'])
      .order('updated_at', { ascending: false })
      .limit(40)
    flight = (f ?? []) as FlightRow[]
  }

  const notice = sp.gmail === 'api'
    ? `Google connected, but Gmail refused: ${sp.detail ?? 'unknown error'}. If it says the Gmail API is disabled, open the link in that message, click Enable, then Connect Gmail again.`
    : sp.gmail ? NOTICE[sp.gmail] ?? null : null

  return (
    <OutreachClient
      brand={brand ?? null}
      gmailAccount={(conn as PlatformConnection | null)?.username ?? null}
      gmailError={gmailError}
      sendAs={sendAs}
      missing={brand ? missingForSending(brand, !!conn && !gmailError) : []}
      counts={counts}
      drafts={drafts}
      flight={flight}
      notice={notice}
      isOwner={ws.isOwner}
    />
  )
}
