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
 * keys only exist there). Read-only: a Places search, a Brave search, token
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
    },
  }

  const places = await searchPlaces('property management company in Topeka, KS')
  out.places = { error: places.error, count: places.places.length, sample: places.places.slice(0, 3).map(p => p.name) }

  const li = await scanLinkedIn(['landlord rent collection'], { queries: 1 })
  out.linkedin = { count: li.length, sample: li.slice(0, 3).map(p => ({ author: p.author, title: p.title.slice(0, 80), at: p.publishedAt })) }

  // Raw Brave answers for LinkedIn, to see what the index holds before any filtering.
  const q = req.nextUrl.searchParams.get('li') ?? 'landlord tenant'
  const raw: Record<string, unknown> = {}
  for (const [label, fresh] of [['pm', '&freshness=pm'], ['any', '']] as const) {
    const r = await fetch(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(`site:linkedin.com/posts ${q}`)}&count=10${fresh}`, {
      headers: { Accept: 'application/json', 'X-Subscription-Token': process.env.BRAVE_API_KEY ?? '' },
    })
    const j = await r.json().catch(() => ({})) as { web?: { results?: Array<{ url: string; title: string; page_age?: string; age?: string }> } }
    raw[label] = { status: r.status, results: (j.web?.results ?? []).map(x => ({ url: x.url.slice(0, 120), title: x.title.slice(0, 90), page_age: x.page_age ?? null, age: x.age ?? null })) }
  }
  out.linkedinRaw = raw

  // Other query shapes: recent posts sometimes index under /feed/update/ or only by domain.
  const variants: Record<string, unknown> = {}
  for (const [label, query, fresh] of [
    ['posts-pw', `site:linkedin.com/posts ${q}`, 'pw'],
    ['feed-pm', `site:linkedin.com/feed/update ${q}`, 'pm'],
    ['domain-pm', `site:linkedin.com ${q} landlords`, 'pm'],
    ['nosite-pm', `linkedin ${q} tenants rent post`, 'pm'],
  ] as const) {
    const r = await fetch(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=10&freshness=${fresh}`, {
      headers: { Accept: 'application/json', 'X-Subscription-Token': process.env.BRAVE_API_KEY ?? '' },
    })
    const j = await r.json().catch(() => ({})) as { web?: { results?: Array<{ url: string; page_age?: string }> } }
    const rs = j.web?.results ?? []
    variants[label] = { n: rs.length, linkedin: rs.filter(x => x.url.includes('linkedin.com')).slice(0, 4).map(x => `${x.page_age?.slice(0, 10) ?? '?'} ${x.url.slice(0, 90)}`) }
  }
  out.linkedinVariants = variants

  // Google Programmable Search, restricted to the last 3 weeks.
  if (process.env.GOOGLE_API_KEY && process.env.GOOGLE_CSE_ID) {
    const g = await fetch(`https://www.googleapis.com/customsearch/v1?key=${process.env.GOOGLE_API_KEY}&cx=${process.env.GOOGLE_CSE_ID}&q=${encodeURIComponent(`site:linkedin.com/posts ${q}`)}&dateRestrict=d21&num=10`)
    const gj = await g.json().catch(() => ({})) as { error?: { message?: string }; items?: Array<{ link: string; title: string; snippet?: string; pagemap?: { metatags?: Array<Record<string, string>> } }> }
    out.linkedinGoogle = {
      status: g.status,
      error: gj.error?.message ?? null,
      results: (gj.items ?? []).map(i => ({ url: i.link.slice(0, 120), title: i.title.slice(0, 90), published: i.pagemap?.metatags?.[0]?.['article:published_time'] ?? null })),
    }
  }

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
