import type { SupabaseClient } from '@supabase/supabase-js'
import { evaluatePosting, type PolicyBrand, type PolicyVerdict } from '@/lib/posting-policy'

/**
 * Today's picks: the few replies worth posting today, instead of a 700-post queue.
 *
 * Tyler 2026-12-03: the picks arrive in the morning email. The brief used to send
 * the freshest three per brand whatever they were; this picks what can actually
 * go out today:
 *   - fresh enough that the reply will be read (per-platform window)
 *   - the governor would allow it (no banned subreddit, no cooldown)
 *   - one per subreddit / video / LinkedIn author, so a day's replies don't cluster
 *   - mixed across platforms, best first
 *   - no more than the brand's daily cap minus what's already been posted today
 */

export const PICK_MIN_SCORE = 55

/** How old a thread can be and still be worth a reply, by platform. */
export const PICK_MAX_AGE_DAYS: Record<string, number> = {
  reddit: 30,
  youtube: 30,
  linkedin: 14,
  twitter: 7,
}

export type PickCandidate = {
  id: string
  brand_id: string
  platform: string
  thread_url: string
  title: string | null
  body: string | null
  author: string | null
  subreddit: string | null
  score: number
  score_reason: string | null
  drafted_reply: string | null
  source_published_at: string | null
  found_at: string
}

export type Pick = PickCandidate & { verdict: PolicyVerdict }

/** The thing two replies in one day must not share. */
export function clusterKey(c: Pick | PickCandidate): string {
  if (c.platform === 'reddit' && c.subreddit) return `r/${c.subreddit.toLowerCase()}`
  if (c.platform === 'youtube') {
    const v = c.thread_url.match(/[?&]v=([^&]+)/)?.[1]
    if (v) return `yt/${v}`
  }
  if (c.platform === 'linkedin' && c.author) return `li/${c.author.toLowerCase()}`
  return `${c.platform}/${c.id}`
}

export function isFresh(c: Pick | PickCandidate, now = Date.now()): boolean {
  if (!c.source_published_at) return false // unknown age can't be promised live
  const t = Date.parse(c.source_published_at)
  if (Number.isNaN(t)) return false
  const maxDays = PICK_MAX_AGE_DAYS[c.platform] ?? 14
  return (now - t) / 86_400_000 <= maxDays
}

/**
 * Pure ordering: allowed before caution, then score; one per cluster; then
 * round-robin across platforms (each platform's best first) up to `limit`.
 */
export function choosePicks(candidates: Pick[], limit: number): Pick[] {
  if (limit <= 0) return []
  const usable = candidates
    .filter(c => c.verdict.decision !== 'block')
    .sort((a, b) => {
      const rank = (p: Pick) => (p.verdict.decision === 'allow' ? 0 : 1)
      return rank(a) - rank(b) || b.score - a.score
    })

  const seen = new Set<string>()
  const byPlatform = new Map<string, Pick[]>()
  for (const c of usable) {
    const key = clusterKey(c)
    if (seen.has(key)) continue
    seen.add(key)
    byPlatform.set(c.platform, [...(byPlatform.get(c.platform) ?? []), c])
  }

  // Platforms ordered by their best candidate, so the strongest pick leads.
  const queues = [...byPlatform.values()].sort((a, b) => b[0].score - a[0].score)
  const out: Pick[] = []
  while (out.length < limit && queues.some(q => q.length)) {
    for (const q of queues) {
      const next = q.shift()
      if (next) out.push(next)
      if (out.length >= limit) break
    }
  }
  return out
}

export type BrandForPicks = PolicyBrand & { name: string }

export async function postedToday(supabase: SupabaseClient, brandId: string): Promise<number> {
  const dayStart = new Date()
  dayStart.setUTCHours(0, 0, 0, 0)
  const { count } = await supabase
    .from('opportunities')
    .select('id', { count: 'exact', head: true })
    .eq('brand_id', brandId)
    .eq('status', 'posted')
    .gte('posted_at', dayStart.toISOString())
  return count ?? 0
}

export async function selectPicks(
  supabase: SupabaseClient,
  brand: BrandForPicks,
  opts: { limit?: number } = {},
): Promise<{ picks: Pick[]; cap: number; postedToday: number }> {
  const cap = brand.max_posts_per_day ?? 3
  const already = await postedToday(supabase, brand.id)
  const limit = Math.max(0, Math.min(opts.limit ?? cap, cap - already))
  if (limit === 0) return { picks: [], cap, postedToday: already }

  const oldest = new Date(Date.now() - Math.max(...Object.values(PICK_MAX_AGE_DAYS)) * 86_400_000).toISOString()
  const { data } = await supabase
    .from('opportunities')
    .select('id, brand_id, platform, thread_url, title, body, author, subreddit, score, score_reason, drafted_reply, source_published_at, found_at')
    .eq('brand_id', brand.id)
    .eq('status', 'pending')
    .gte('score', PICK_MIN_SCORE)
    .gte('source_published_at', oldest)
    .not('drafted_reply', 'is', null)
    .order('score', { ascending: false })
    .limit(60)

  const fresh = ((data ?? []) as PickCandidate[]).filter(c => isFresh(c) && (c.drafted_reply ?? '').trim())

  // The governor makes a few queries per candidate; checking only the best
  // ~25 keeps the morning cron quick and is far more than three picks need.
  const checked: Pick[] = []
  for (const c of fresh.slice(0, 25)) {
    const verdict = await evaluatePosting(supabase, brand, {
      id: c.id,
      platform: c.platform,
      subreddit: c.subreddit,
      source_published_at: c.source_published_at,
    })
    checked.push({ ...c, verdict })
  }

  return { picks: choosePicks(checked, limit), cap, postedToday: already }
}
