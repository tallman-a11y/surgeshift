import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { getWorkspace } from '@/lib/workspace'

export const dynamic = 'force-dynamic'

/** Sender name, sending address, mailing address, daily number, walkthrough link — per brand. */
export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const ws = await getWorkspace(supabase)
  if (!ws) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { ownerId } = ws

  const b = await req.json().catch(() => ({})) as {
    brandId?: string
    sender_name?: string
    sender_email?: string
    mailing_address?: string
    outreach_daily_new?: number
    outreach_video_url?: string
  }
  if (!b.brandId) return NextResponse.json({ error: 'brandId required' }, { status: 400 })

  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() }
  if (typeof b.sender_name === 'string') patch.sender_name = b.sender_name.trim().slice(0, 80) || null
  if (typeof b.sender_email === 'string') patch.sender_email = b.sender_email.trim().toLowerCase().slice(0, 200) || null
  if (typeof b.mailing_address === 'string') patch.mailing_address = b.mailing_address.trim().slice(0, 300) || null
  if (typeof b.outreach_daily_new === 'number') patch.outreach_daily_new = Math.max(0, Math.min(20, Math.round(b.outreach_daily_new)))
  if (typeof b.outreach_video_url === 'string') {
    const v = b.outreach_video_url.trim()
    if (v && !/^https:\/\/\S+$/.test(v)) return NextResponse.json({ error: 'The walkthrough link must start with https://' }, { status: 400 })
    patch.outreach_video_url = v || null
  }

  // brands is the user's own table (RLS owner write), so the session client is right here.
  const { error, data } = await supabase.from('brands').update(patch).eq('id', b.brandId).eq('user_id', ownerId).select('id')
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  if (!data?.length) return NextResponse.json({ error: 'Brand not found' }, { status: 404 })
  return NextResponse.json({ ok: true })
}
