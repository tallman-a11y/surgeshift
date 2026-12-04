import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { buildAndDraft, type BrandForOutreach } from '@/lib/outreach/build'

export const runtime = 'nodejs'
export const maxDuration = 300

/** Daily, before the morning brief: build the list and draft — nothing is sent here. */
export async function GET(req: NextRequest) {
  if (req.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const supabase = createServiceClient()
  const deadline = Date.now() + 270_000
  const max = Number(req.nextUrl.searchParams.get('max')) || undefined

  const { data: brands } = await supabase
    .from('brands')
    .select('id, user_id, name, url, description, voice_notes, sender_name, outreach_queries, outreach_video_url')
    .eq('active', true)
    .not('outreach_queries', 'is', null)

  const reports = []
  for (const b of (brands ?? []) as BrandForOutreach[]) {
    if (Date.now() > deadline) break
    reports.push(await buildAndDraft(supabase, b, { deadline, maxDrafts: max }))
  }
  return NextResponse.json({ reports })
}
