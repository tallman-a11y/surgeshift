// LinkedIn scanner via Google results (Serper), site:linkedin.com/posts.
//
// LinkedIn has no public search API, but its public posts are indexed by Google,
// so they're found the way Reddit threads are. Replies are posted by hand from Tyler's
// own profile (the growth plan: person-to-person comments beat the brand page),
// so nothing here needs a LinkedIn login.

export type LinkedInPost = {
  id: string
  title: string
  body: string
  url: string
  author: string
  publishedAt: string | null
}

// A LinkedIn post's feed life is days, not months. Past three weeks a comment is
// read by almost nobody, so the window is far tighter than Reddit's.
export const LINKEDIN_MAX_AGE_DAYS = 21

type SearchResult = { url: string; title: string; description?: string; page_age?: string }

/** The activity id is the post's stable identity; the slug before it can change. */
export function linkedInPostId(url: string): string | null {
  const m = url.match(/activity[-:](\d{15,22})/)
  if (m) return `li-${m[1]}`
  const share = url.match(/linkedin\.com\/posts\/([^/?#]+)/)
  return share ? `li-${share[1].slice(0, 80)}` : null
}

/**
 * Search titles look like "Jane Doe on LinkedIn: Anyone have a good way to track…"
 * or "Jane Doe's Post - LinkedIn". Split the author from the post's first line.
 */
export function parseLinkedInTitle(raw: string): { author: string; text: string } {
  const title = raw.replace(/\s*[|-]\s*LinkedIn\s*$/i, '').trim()
  const on = title.match(/^(.{2,80}?) on LinkedIn:\s*(.*)$/i)
  if (on) return { author: on[1].trim(), text: on[2].trim() }
  const topic = title.match(/^(.*?)\s*\|\s*(.{2,80}?) posted on the topic\s*(?:\|.*)?$/i)
  if (topic) return { author: topic[2].trim(), text: topic[1].trim() }
  const post = title.match(/^(.{2,80}?)['’]s Post\s*$/i)
  if (post) return { author: post[1].trim(), text: '' }
  return { author: '', text: title }
}

export function toLinkedInPost(item: SearchResult): LinkedInPost | null {
  if (!/linkedin\.com\/posts\//.test(item.url)) return null
  const id = linkedInPostId(item.url)
  if (!id) return null
  const { author, text } = parseLinkedInTitle(item.title ?? '')
  const body = (item.description ?? '').replace(/<[^>]+>/g, '').trim()
  return {
    id,
    title: text || body.slice(0, 120) || 'LinkedIn post',
    body,
    url: item.url.split('?')[0],
    author,
    publishedAt: item.page_age ?? null,
  }
}

/** Google shows LinkedIn post dates as "3 days ago" or "Nov 28, 2026". */
export function parseSerperDate(date: string | undefined, now = Date.now()): string | null {
  if (!date) return null
  const rel = date.match(/(\d+)\s+(minute|hour|day|week|month)s?\s+ago/i)
  if (rel) {
    const unit = { minute: 60_000, hour: 3_600_000, day: 86_400_000, week: 7 * 86_400_000, month: 30 * 86_400_000 }[rel[2].toLowerCase() as 'day']
    return new Date(now - Number(rel[1]) * unit).toISOString()
  }
  const t = Date.parse(date)
  return Number.isNaN(t) ? null : new Date(t).toISOString()
}

/**
 * Brave's index holds no recent LinkedIn posts (verified 2026-12-03: past-month
 * queries return nothing, only 2022–24 posts and profile pages) and the Google
 * Programmable Search key answers 403, so fresh posts come from Google results
 * through Serper. Without SERPER_API_KEY the scan is skipped rather than
 * spending searches on results that are all too old to comment on.
 */
export async function scanLinkedIn(
  keywords: string[],
  opts: { maxAgeDays?: number; queries?: number } = {},
): Promise<LinkedInPost[]> {
  const apiKey = process.env.SERPER_API_KEY
  if (!apiKey) {
    console.warn('[linkedin] SERPER_API_KEY not set — skipping LinkedIn scan (Brave has no recent LinkedIn posts)')
    return []
  }
  const maxAgeDays = opts.maxAgeDays ?? LINKEDIN_MAX_AGE_DAYS
  const results: LinkedInPost[] = []
  const seen = new Set<string>()
  let stale = 0

  for (const kw of keywords.slice(0, opts.queries ?? 4)) {
    const query = `site:linkedin.com/posts ${kw}`
    try {
      const res = await fetch('https://google.serper.dev/search', {
        method: 'POST',
        headers: { 'X-API-KEY': apiKey, 'Content-Type': 'application/json' },
        // qdr:m = past month; the per-post window below tightens it to three weeks.
        body: JSON.stringify({ q: query, tbs: 'qdr:m', num: 10, gl: 'us' }),
      })
      if (!res.ok) {
        console.warn(`[linkedin] Serper error ${res.status} for "${query}"`)
        continue
      }
      const data = await res.json() as { organic?: Array<{ title: string; link: string; snippet?: string; date?: string }> }
      for (const item of data.organic ?? []) {
        const post = toLinkedInPost({ url: item.link, title: item.title, description: item.snippet, page_age: parseSerperDate(item.date) ?? undefined })
        if (!post || seen.has(post.id)) continue
        seen.add(post.id)
        if (post.publishedAt) {
          const age = (Date.now() - Date.parse(post.publishedAt)) / 86_400_000
          if (Number.isFinite(age) && age > maxAgeDays) { stale++; continue }
        }
        results.push(post)
      }
    } catch (e) {
      console.error(`[linkedin] Error for "${query}":`, e)
    }
  }

  console.warn(`[linkedin] ${results.length} kept · ${stale} dropped as stale (>${maxAgeDays}d)`)
  return results
}
