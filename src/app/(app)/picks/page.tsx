import { createClient } from '@/lib/supabase/server'
import { getWorkspace } from '@/lib/workspace'
import { redirect } from 'next/navigation'
import { selectPicks, type BrandForPicks } from '@/lib/picks'
import { decodeEntities } from '@/lib/utils'
import PicksClient, { type PickSection } from './_components/PicksClient'

export const metadata = { title: "Today's picks — SurgeShift" }
export const dynamic = 'force-dynamic'

/**
 * Where the morning email's links land: today's few replies worth posting, each
 * one open and ready — post, paste, or pass — without digging through the queue.
 */
export default async function PicksPage() {
  const supabase = await createClient()
  const ws = await getWorkspace(supabase)
  if (!ws) redirect('/login?next=/picks')
  const { ownerId } = ws

  const { data: brands } = await supabase
    .from('brands')
    .select('id, name, user_id, subreddits, max_posts_per_day, subreddit_cooldown_days, outreach_queries')
    .eq('user_id', ownerId)
    .eq('active', true)
    .order('created_at')

  const sections: PickSection[] = []
  // The brand in a growth push (it has an outbound list) comes first, as in the email.
  const ordered = [...((brands ?? []) as Array<BrandForPicks & { outreach_queries: string[] | null }>)]
    .sort((a, b) => Number(!!b.outreach_queries) - Number(!!a.outreach_queries))
  for (const brand of ordered) {
    const { picks, cap, postedToday } = await selectPicks(supabase, brand)
    sections.push({
      brandId: brand.id,
      brandName: brand.name,
      cap,
      postedToday,
      picks: picks.map(p => ({
        id: p.id,
        platform: p.platform,
        thread_url: p.thread_url,
        title: decodeEntities(p.title ?? ''),
        body: decodeEntities(p.body ?? ''),
        author: p.author ?? '',
        subreddit: p.subreddit ?? undefined,
        score: p.score,
        score_reason: p.score_reason ?? '',
        drafted_reply: p.drafted_reply ?? '',
        status: 'pending',
        found_at: p.found_at,
        source_published_at: p.source_published_at,
        verdict: p.verdict,
      })),
    })
  }

  return <PicksClient sections={sections} />
}
