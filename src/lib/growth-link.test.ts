import { describe, it, expect, beforeAll, vi } from 'vitest'
import { linkedInPostId, parseLinkedInTitle, parseSerperDate, toLinkedInPost } from './scanner/linkedin'
import { choosePicks, clusterKey, isFresh, type Pick } from './picks'
import { decodeCfEmail, extractEmails, pickEmail, contactLinks, domainOf } from './outreach/site'
import { buildRawMessage, classifyThread, encodeHeader, formatAddress } from './outreach/gmail'
import { fillLinks } from './outreach/draft'
import { MARKETS, nextSearch } from './outreach/markets'
import { cityState } from './outreach/places'

vi.mock('@anthropic-ai/sdk', () => ({ default: class { messages = { create: vi.fn() } } }))

// ── LinkedIn ────────────────────────────────────────────────────────────────
describe('LinkedIn parsing', () => {
  it('uses the activity id as the identity', () => {
    expect(linkedInPostId('https://www.linkedin.com/posts/jane-doe_landlords-rent-activity-7271234567890123456-AbCd')).toBe('li-7271234567890123456')
  })

  it('splits the author from the post line', () => {
    expect(parseLinkedInTitle('Jane Doe on LinkedIn: Anyone have a good way to track rent? | LinkedIn'))
      .toEqual({ author: 'Jane Doe', text: 'Anyone have a good way to track rent?' })
    expect(parseLinkedInTitle("Sam Lee's Post - LinkedIn")).toEqual({ author: 'Sam Lee', text: '' })
    expect(parseLinkedInTitle('Tenants paying late every month? | Maria Lopez posted on the topic | LinkedIn'))
      .toEqual({ author: 'Maria Lopez', text: 'Tenants paying late every month?' })
  })

  it("reads Google's post dates", () => {
    const now = Date.parse('2026-12-03T12:00:00Z')
    expect(parseSerperDate('3 days ago', now)).toBe('2026-11-30T12:00:00.000Z')
    expect(parseSerperDate('1 week ago', now)).toBe('2026-11-26T12:00:00.000Z')
    expect(parseSerperDate('Nov 28, 2026', now)?.slice(0, 10)).toBe('2026-11-28')
    expect(parseSerperDate(undefined, now)).toBeNull()
  })

  it('keeps only /posts/ results and drops the tracking query', () => {
    expect(toLinkedInPost({ url: 'https://www.linkedin.com/in/jane-doe', title: 'Jane Doe' })).toBeNull()
    const p = toLinkedInPost({
      url: 'https://www.linkedin.com/posts/jane_x-activity-7271234567890123456-AbCd?utm_source=share',
      title: 'Jane Doe on LinkedIn: Late rent again this month',
      description: 'Three tenants <strong>late</strong> again…',
      page_age: '2026-12-01T10:00:00',
    })
    expect(p).toMatchObject({ id: 'li-7271234567890123456', author: 'Jane Doe', title: 'Late rent again this month', body: 'Three tenants late again…' })
    expect(p?.url).not.toContain('utm_source')
  })
})

// ── Picks ───────────────────────────────────────────────────────────────────
function pick(over: Partial<Pick> & { id: string }): Pick {
  return {
    brand_id: 'b', platform: 'reddit', thread_url: `https://reddit.com/r/x/comments/${over.id}`, title: 't', body: '',
    author: null, subreddit: 'landlord', score: 70, score_reason: '', drafted_reply: 'reply',
    source_published_at: new Date().toISOString(), found_at: new Date().toISOString(),
    verdict: { decision: 'allow', reasons: [] },
    ...over,
  }
}

describe('choosePicks', () => {
  it('never picks a blocked thread', () => {
    const out = choosePicks([pick({ id: 'a', score: 99, verdict: { decision: 'block', reasons: [] } }), pick({ id: 'b', subreddit: 'other' })], 3)
    expect(out.map(p => p.id)).toEqual(['b'])
  })

  it('takes one per subreddit and prefers allowed over caution', () => {
    const out = choosePicks([
      pick({ id: 'c1', score: 95, verdict: { decision: 'caution', reasons: [] }, subreddit: 'risky' }),
      pick({ id: 'a1', score: 80 }),
      pick({ id: 'a2', score: 79 }), // same subreddit as a1
    ], 3)
    expect(out.map(p => p.id)).toEqual(['a1', 'c1'])
  })

  it('mixes platforms, strongest platform first, up to the limit', () => {
    const out = choosePicks([
      pick({ id: 'r1', score: 90, subreddit: 's1' }),
      pick({ id: 'r2', score: 85, subreddit: 's2' }),
      pick({ id: 'y1', score: 70, platform: 'youtube', subreddit: null, thread_url: 'https://www.youtube.com/watch?v=AAA' }),
      pick({ id: 'l1', score: 60, platform: 'linkedin', subreddit: null, author: 'Jane' }),
    ], 3)
    expect(out.map(p => p.id)).toEqual(['r1', 'y1', 'l1'])
  })

  it('returns nothing when the day is used up', () => {
    expect(choosePicks([pick({ id: 'a' })], 0)).toEqual([])
  })

  it('clusters YouTube by video and LinkedIn by author', () => {
    expect(clusterKey(pick({ id: 'y', platform: 'youtube', subreddit: null, thread_url: 'https://www.youtube.com/watch?v=VID&lc=1' }))).toBe('yt/VID')
    expect(clusterKey(pick({ id: 'l', platform: 'linkedin', subreddit: null, author: 'Jane Doe' }))).toBe('li/jane doe')
  })

  it('treats unknown age as not fresh, and uses the per-platform window', () => {
    const now = Date.parse('2026-12-03T12:00:00Z')
    expect(isFresh(pick({ id: 'u', source_published_at: null }), now)).toBe(false)
    expect(isFresh(pick({ id: 'l', platform: 'linkedin', source_published_at: '2026-11-25T12:00:00Z' }), now)).toBe(true)
    expect(isFresh(pick({ id: 'l2', platform: 'linkedin', source_published_at: '2026-11-10T12:00:00Z' }), now)).toBe(false)
  })
})

// ── Finding the email on a website ──────────────────────────────────────────
describe('site emails', () => {
  it('decodes Cloudflare-protected addresses', () => {
    // "info@acme.com" XOR 0x42, prefixed by the key
    const key = 0x42
    const hex = key.toString(16) + [...'info@acme.com'].map(c => (c.charCodeAt(0) ^ key).toString(16).padStart(2, '0')).join('')
    expect(decodeCfEmail(hex)).toBe('info@acme.com')
  })

  it('finds mailto and plain addresses, drops images and platform junk', () => {
    const html = `<a href="mailto:Office@AcmePM.com?subject=hi">Email</a> leasing [at] acmepm.com
      <img src="logo@2x.png"> errors@sentry.io <script>x</script>`
    const found = extractEmails(html)
    expect(found).toContain('office@acmepm.com')
    expect(found).toContain('leasing@acmepm.com')
    expect(found.some(e => e.includes('sentry'))).toBe(false)
    expect(found.some(e => e.endsWith('.png'))).toBe(false)
  })

  it('prefers a general inbox on their own domain, never a department or another company', () => {
    expect(pickEmail(['maintenance@acmepm.com', 'jane@acmepm.com', 'info@acmepm.com'], 'acmepm.com')).toBe('info@acmepm.com')
    expect(pickEmail(['acmepm@gmail.com', 'hello@webagency.com'], 'acmepm.com')).toBe('acmepm@gmail.com')
    expect(pickEmail(['noreply@acmepm.com', 'billing@acmepm.com'], 'acmepm.com')).toBeNull()
    expect(pickEmail(['studio@webagency.com'], 'acmepm.com')).toBeNull()
  })

  it('follows only same-site contact/about links', () => {
    const html = '<a href="/contact-us">Contact</a><a href="https://other.com/contact">x</a><a href="/about">About us</a><a href="/rentals">Rentals</a>'
    expect(contactLinks(html, 'https://www.acmepm.com/')).toEqual(['https://www.acmepm.com/contact-us', 'https://www.acmepm.com/about'])
    expect(domainOf('https://www.AcmePM.com/x')).toBe('acmepm.com')
  })

  it('reads city and state from a Places address', () => {
    expect(cityState('123 Main St, Tulsa, OK 74103, USA')).toEqual({ city: 'Tulsa', state: 'OK' })
  })
})

// ── Sending ────────────────────────────────────────────────────────────────
describe('raw message', () => {
  it('carries the threading and one-click unsubscribe headers, body intact', () => {
    const raw = buildRawMessage({
      from: formatAddress('Tyler Allman', 'tyler@realshiftapp.com'),
      to: 'info@acmepm.com',
      subject: 'Re: A question for Acme’s team',
      body: 'Hi there,\nLine two — with a dash.',
      inReplyTo: '<abc@mail.gmail.com>',
      listUnsubscribe: 'https://surgeshiftai.com/api/outreach/unsubscribe?t=x',
    })
    const text = Buffer.from(raw, 'base64url').toString('utf8')
    expect(text).toContain('From: "Tyler Allman" <tyler@realshiftapp.com>')
    expect(text).toContain('In-Reply-To: <abc@mail.gmail.com>')
    expect(text).toContain('List-Unsubscribe-Post: List-Unsubscribe=One-Click')
    expect(text).toMatch(/Subject: =\?UTF-8\?B\?/) // curly apostrophe → encoded
    const body = text.split('\r\n\r\n')[1].replace(/\r\n/g, '')
    expect(Buffer.from(body, 'base64').toString('utf8')).toBe('Hi there,\r\nLine two — with a dash.')
  })

  it('leaves ASCII headers readable', () => {
    expect(encodeHeader('Quick question')).toBe('Quick question')
  })

  it('reads a thread: reply, bounce, or nothing yet', () => {
    const self = ['tyler@realshiftapp.com']
    expect(classifyThread(['Tyler <tyler@realshiftapp.com>'], self)).toBe('none')
    expect(classifyThread(['Tyler <tyler@realshiftapp.com>', 'Jane <info@acmepm.com>'], self)).toBe('replied')
    expect(classifyThread(['Tyler <tyler@realshiftapp.com>', 'Mail Delivery Subsystem <mailer-daemon@googlemail.com>'], self)).toBe('bounced')
  })
})

describe('drafts', () => {
  it('fills tracked links and never silently drops a required one', () => {
    const links = { link: 'https://www.realshiftapp.com/signup?ref=re-abc', video: 'https://loom.com/x?ref=re-abc' }
    expect(fillLinks('Try it:\n{{link}}\nTyler', links, ['link'])).toBe('Try it:\nhttps://www.realshiftapp.com/signup?ref=re-abc\nTyler')
    expect(fillLinks('Here is the video.\nTyler', links, ['video'])).toContain(links.video)
    expect(fillLinks('Last note.\nTyler', links, [])).toBe('Last note.\nTyler')
  })
})

describe('markets', () => {
  it('covers 100 distinct metros and never repeats a search', () => {
    expect(new Set(MARKETS).size).toBe(MARKETS.length)
    expect(MARKETS.length).toBe(100)
    const q = ['property management company']
    const first = nextSearch(q, new Set())
    expect(first?.query).toBe('property management company in Houston, TX')
    expect(nextSearch(q, new Set([first!.query]))?.market).toBe('Atlanta, GA')
  })
})

// ── Compliance (needs the secret) ───────────────────────────────────────────
describe('compliance', () => {
  beforeAll(() => { process.env.OUTREACH_SECRET = 'test-secret' })

  it('round-trips an unsubscribe token and rejects a tampered one', async () => {
    const { unsubscribeToken, verifyUnsubscribeToken } = await import('./outreach/compliance')
    const id = '6f1c2f0e-1b2a-4c3d-9e8f-0123456789ab'
    const t = unsubscribeToken(id)
    expect(verifyUnsubscribeToken(t)).toBe(id)
    expect(verifyUnsubscribeToken(t.slice(0, -1) + (t.endsWith('A') ? 'B' : 'A'))).toBeNull()
    expect(verifyUnsubscribeToken(`00000000-0000-0000-0000-000000000000.${t.split('.')[1]}`)).toBeNull()
  })

  it('lists what sending still needs, mailing address included', async () => {
    const { missingForSending, footer } = await import('./outreach/compliance')
    expect(missingForSending({ mailing_address: null, sender_name: 'Tyler', sender_email: 'a@b.com' }, true))
      .toEqual(['A mailing address for the footer (US law requires one)'])
    expect(missingForSending({ mailing_address: 'PO Box 1, Olathe, KS 66061', sender_name: 'Tyler', sender_email: 'a@b.com' }, true)).toEqual([])
    const f = footer({ senderName: 'Tyler Allman', mailingAddress: 'PO Box 1\nOlathe, KS 66061', unsubUrl: 'https://x/u/t' })
    expect(f).toContain('Tyler Allman · PO Box 1, Olathe, KS 66061')
    expect(f).toContain('https://x/u/t')
  })
})

describe('follow-up schedule', () => {
  it('day 3, then day 7, weekends roll to Monday, nothing after the third', async () => {
    vi.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({}) }))
    const { nextSendAt } = await import('./outreach/send')
    const mon = new Date('2026-12-07T16:00:00Z') // Monday
    expect(nextSendAt(1, mon)?.toISOString()).toBe('2026-12-10T16:00:00.000Z') // Thursday
    const thu = new Date('2026-12-10T16:00:00Z')
    expect(nextSendAt(2, thu)?.toISOString()).toBe('2026-12-14T16:00:00.000Z') // Mon (Thu+4)
    const wed = new Date('2026-12-09T16:00:00Z')
    expect(nextSendAt(1, wed)?.getUTCDay()).toBe(1) // Sat → Monday
    expect(nextSendAt(3, mon)).toBeNull()
  })
})
