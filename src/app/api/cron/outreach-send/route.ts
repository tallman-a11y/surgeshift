import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { runSends, type SendBrand } from '@/lib/outreach/send'

export const runtime = 'nodejs'
export const maxDuration = 120

/** Hourly in US business hours on weekdays (vercel.json): replies first, then due follow-ups, then one new email. */
export async function GET(req: NextRequest) {
  if (req.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const supabase = createServiceClient()
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://surgeshiftai.com'

  const { data: brands } = await supabase
    .from('brands')
    .select('id, user_id, name, outreach_daily_new, mailing_address, sender_name, sender_email')
    .eq('active', true)
    .not('outreach_queries', 'is', null)

  const reports = []
  for (const b of (brands ?? []) as SendBrand[]) reports.push(await runSends(supabase, b, appUrl))
  return NextResponse.json({ reports })
}
