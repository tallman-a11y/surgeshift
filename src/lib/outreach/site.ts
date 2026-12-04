/**
 * Read a business's own website for its public email and what it says about
 * itself. Only pages the business published for the public (home, contact,
 * about); one request per page, short timeouts, and a plain identifying UA.
 */

const UA = 'Mozilla/5.0 (compatible; SurgeShift/1.0; +https://surgeshiftai.com)'
const MAX_BYTES = 600_000

export function domainOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return null
  }
}

/** Cloudflare's email protection: hex string, first byte is the XOR key. */
export function decodeCfEmail(hex: string): string {
  const key = parseInt(hex.slice(0, 2), 16)
  let out = ''
  for (let i = 2; i < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key)
  return out
}

const JUNK_DOMAINS = /(^|\.)(example\.com|domain\.com|email\.com|yourdomain\.com|sentry\.io|sentry-next\.wixpress\.com|wixpress\.com|wix\.com|squarespace\.com|godaddy\.com|schema\.org|w3\.org|appfolio\.com|buildium\.com|rentmanager\.com|propertyware\.com|cozy\.co|zillow\.com)$/i
// Inboxes that aren't a person deciding about software: never write to them.
const WRONG_INBOX = /^(no-?reply|donotreply|do-not-reply|privacy|abuse|postmaster|webmaster|hostmaster|security|careers|jobs|hr|recruiting|billing|payments?|accounting|ar|ap|maintenance|repairs?|workorders?|emergency|marketing|press|media|legal|dmca|unsubscribe|support)@/i
const FREE_MAIL = /@(gmail|yahoo|hotmail|outlook|aol|icloud|live|msn|comcast|att|sbcglobal|bellsouth|verizon)\.(com|net)$/i
const PREFERRED_ROLE = /^(info|contact|hello|office|admin|team|manager|management|owner|broker|pm|rentals?|leasing)@/i

/** Every plausible address in a page: mailto links, Cloudflare-protected ones, and plain text. */
export function extractEmails(html: string): string[] {
  const found = new Set<string>()
  for (const m of html.matchAll(/data-cfemail="([0-9a-f]+)"/gi)) found.add(decodeCfEmail(m[1]))
  for (const m of html.matchAll(/mailto:([^"'?\s>]+)/gi)) {
    try { found.add(decodeURIComponent(m[1])) } catch { found.add(m[1]) }
  }
  const text = html.replace(/&#64;|&#x40;|\s*\[at\]\s*|\s*\(at\)\s*/gi, '@')
  for (const m of text.matchAll(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,24}/gi)) found.add(m[0])

  return [...found]
    .map(e => e.trim().toLowerCase().replace(/^mailto:/, '').replace(/[.,;:]+$/, ''))
    .filter(e => /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,24}$/.test(e))
    .filter(e => !/\.(png|jpe?g|gif|webp|svg|css|js)$/.test(e)) // retina image names like logo@2x.png
    .filter(e => !JUNK_DOMAINS.test(e.split('@')[1]))
}

/** The one address to write to, or null. Same-domain beats free mail; a general inbox beats a department. */
export function pickEmail(emails: string[], siteDomain: string): string | null {
  const usable = emails.filter(e => !WRONG_INBOX.test(e))
  const rank = (e: string) => {
    const host = e.split('@')[1]
    const sameDomain = host === siteDomain || host.endsWith(`.${siteDomain}`) || siteDomain.endsWith(`.${host}`)
    if (sameDomain && PREFERRED_ROLE.test(e)) return 0
    if (sameDomain) return 1
    if (FREE_MAIL.test(e)) return 2
    return 9 // another company's domain (a web agency, a vendor) — not theirs
  }
  const ranked = usable.map(e => ({ e, r: rank(e) })).filter(x => x.r < 9).sort((a, b) => a.r - b.r)
  return ranked[0]?.e ?? null
}

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg|iframe|template)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|li|h[1-6]|section|br|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"')
    .replace(/&[a-z]+;/gi, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim()
}

async function fetchPage(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml' },
      redirect: 'follow',
      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok || !(res.headers.get('content-type') ?? '').includes('html')) return null
    const buf = await res.arrayBuffer()
    return new TextDecoder().decode(buf.slice(0, MAX_BYTES))
  } catch {
    return null
  }
}

/** Contact/about pages linked from the homepage, same host only. */
export function contactLinks(html: string, base: string): string[] {
  const out: string[] = []
  const host = domainOf(base)
  for (const m of html.matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = m[1]
    const label = m[2].replace(/<[^>]+>/g, '').toLowerCase()
    if (!/contact|about|team|our-company|who-we-are/i.test(href + ' ' + label)) continue
    try {
      const u = new URL(href, base)
      if (domainOf(u.href) === host && !out.includes(u.href)) out.push(u.href)
    } catch { /* bad href */ }
  }
  return out.slice(0, 2)
}

export type SiteRead = { email: string | null; allEmails: string[]; text: string; title: string }

export async function readSite(website: string): Promise<SiteRead | null> {
  const home = await fetchPage(website)
  if (!home) return null
  const domain = domainOf(website) ?? ''
  const pages = [home]
  for (const link of contactLinks(home, website)) {
    const html = await fetchPage(link)
    if (html) pages.push(html)
  }
  const allEmails = [...new Set(pages.flatMap(extractEmails))]
  const title = home.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.replace(/\s+/g, ' ').trim() ?? ''
  const text = pages.map(htmlToText).join('\n').slice(0, 5000)
  return { email: pickEmail(allEmails, domain), allEmails, text, title }
}
