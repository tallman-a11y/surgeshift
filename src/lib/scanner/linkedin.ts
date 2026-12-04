// LinkedIn scanner via Brave Search (site:linkedin.com/posts).
//
// LinkedIn has no public search API, but its public posts are indexed, so they're
// found the same way Reddit threads are. Replies are posted by hand from Tyler's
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

type BraveResult = { url: string; title: string; description?: string; page_age?: string }

/** The activity id is the post's stable identity; the slug before it can change. */
export function linkedInPostId(url: string): string | null {
  const m = url.match(/activity[-:](\d{15,22})/)
  if (m) return `li-${m[1]}`
  const share = url.match(/linkedin\.com\/posts\/([^/?#]+)/)
  return share ? `li-${share[1].slice(0, 80)}` : null
}

/**
 * Brave titles look like "Jane Doe on LinkedIn: Anyone have a good way to track…"
 * or "Jane Doe's Post - LinkedIn". Split the author from the post's first line.
 */
export function parseLinkedInTitle(raw: string): { author: string; text: string } {
  const title = raw.replace(/\s*[|-]\s*LinkedIn\s*$/i, '').trim()
  const on = title.match(/^(.{2,80}?) on LinkedIn:\s*(.*)$/i)
  if (on) return { author: on[1].trim(), text: on[2].trim() }
  const post = title.match(/^(.{2,80}?)['’]s Post\s*$/i)
  if (post) return { author: post[1].trim(), text: '' }
  return { author: '', text: title }
}

export function toLinkedInPost(item: BraveResult): LinkedInPost | null {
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

export async function scanLinkedIn(
  keywords: string[],
  opts: { maxAgeDays?: number; queries?: number } = {},
): Promise<LinkedInPost[]> {
  const apiKey = process.env.BRAVE_API_KEY
  if (!apiKey) {
    console.warn('[linkedin] BRAVE_API_KEY not set — skipping LinkedIn scan')
    return []
  }
  const maxAgeDays = opts.maxAgeDays ?? LINKEDIN_MAX_AGE_DAYS
  const results: LinkedInPost[] = []
  const seen = new Set<string>()
  let stale = 0

  for (const kw of keywords.slice(0, opts.queries ?? 4)) {
    const query = `site:linkedin.com/posts ${kw}`
    try {
      const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=10&freshness=pm`
      const res = await fetch(url, {
        headers: { Accept: 'application/json', 'Accept-Encoding': 'gzip', 'X-Subscription-Token': apiKey },
      })
      if (!res.ok) {
        console.warn(`[linkedin] Brave Search error ${res.status} for "${query}"`)
        continue
      }
      const data = await res.json() as { web?: { results?: BraveResult[] } }
      for (const item of data.web?.results ?? []) {
        const post = toLinkedInPost(item)
        if (!post || seen.has(post.id)) continue
        seen.add(post.id)
        if (post.publishedAt) {
          const age = (Date.now() - Date.parse(post.publishedAt)) / 86_400_000
          if (Number.isFinite(age) && age > maxAgeDays) { stale++; continue }
        }
        results.push(post)
      }
      await new Promise(r => setTimeout(r, 200))
    } catch (e) {
      console.error(`[linkedin] Error for "${query}":`, e)
    }
  }

  console.warn(`[linkedin] ${results.length} kept · ${stale} dropped as stale (>${maxAgeDays}d)`)
  return results
}
