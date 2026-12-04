import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { getValidToken, type PlatformConnection } from '@/lib/platform-tokens'
import { searchPlaces } from '@/lib/outreach/places'
import { scanLinkedIn } from '@/lib/scanner/linkedin'
import { gmailProfile, listSendAs } from '@/lib/outreach/gmail'

export const runtime = 'nodejs'
export const maxDuration = 60

/**
 * One look at everything the growth link-up depends on, from production (the
 * keys only exist there). Read-only: a Places search, a LinkedIn search, token
 * refreshes. Cron secret required.
 */
export async function GET(req: NextRequest) {
  if (req.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const supabase = createServiceClient()
  const out: Record<string, unknown> = {
    env: {
      GOOGLE_PLACES_API_KEY: !!process.env.GOOGLE_PLACES_API_KEY,
      OUTREACH_SECRET: !!process.env.OUTREACH_SECRET,
      ATTRIBUTION_SECRET: !!process.env.ATTRIBUTION_SECRET,
      BRAVE_API_KEY: !!process.env.BRAVE_API_KEY,
      SERPER_API_KEY: !!process.env.SERPER_API_KEY, // LinkedIn posts (Brave has no recent ones)
    },
  }

  const places = await searchPlaces('property management company in Topeka, KS')
  out.places = { error: places.error, count: places.places.length, sample: places.places.slice(0, 3).map(p => p.name) }

  const li = await scanLinkedIn(['landlord rent collection'], { queries: 1 })
  out.linkedin = { count: li.length, sample: li.slice(0, 3).map(p => ({ author: p.author, title: p.title.slice(0, 80), at: p.publishedAt })) }

  const { data: conns } = await supabase.from('platform_connections').select('*')
  for (const c of (conns ?? []) as PlatformConnection[]) {
    try {
      const token = await getValidToken(supabase, c, { force: true })
      if (c.platform === 'gmail') {
        const profile = await gmailProfile(token)
        const sendAs = await listSendAs(token)
        out[c.platform] = { live: true, account: profile.emailAddress, sendAs: sendAs.map(s => s.sendAsEmail) }
      } else {
        out[c.platform] = { live: true, username: c.username }
      }
    } catch (e) {
      out[c.platform] = { live: false, error: e instanceof Error ? e.message : String(e) }
    }
  }
  return NextResponse.json(out)
}
