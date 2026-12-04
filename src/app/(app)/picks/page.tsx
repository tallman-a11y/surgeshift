import { createClient } from '@/lib/supabase/server'
import { redirect } from 'next/navigation'
import { selectPicks, type BrandForPicks } from '@/lib/picks'
import PicksClient, { type PickSection } from './_components/PicksClient'

export const metadata = { title: "Today's picks — SurgeShift" }
export const dynamic = 'force-dynamic'

/**
 * Where the morning email's links land: today's few replies worth posting, each
 * one open and ready — post, paste, or pass — without digging through the queue.
 */
export default async function PicksPage() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login?next=/picks')

  const { data: brands } = await supabase
    .from('brands')
    .select('id, name, user_id, subreddits, max_posts_per_day, subreddit_cooldown_days')
    .eq('user_id', user.id)
    .eq('active', true)
    .order('created_at')

  const sections: PickSection[] = []
  for (const brand of (brands ?? []) as BrandForPicks[]) {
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
        title: p.title ?? '',
        body: p.body ?? '',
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
