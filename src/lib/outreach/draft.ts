import Anthropic from '@anthropic-ai/sdk'

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })

/**
 * Judge fit and write the three-email sequence for one business, from what its
 * own website says. The sequence is the growth plan's (Claude Doc "RealShift
 * Growth Plan", Personal emails): day 0 introduction, day 3 the walkthrough,
 * day 7 one last question — same thread, from Tyler, each written for them.
 *
 * Placeholders the sender fills: {{link}} (signup, tracked) and {{video}}
 * (walkthrough, tracked). The legal footer is NOT drafted here — it is appended
 * at send time so editing a draft can never remove it.
 */

export type OutreachBrand = {
  name: string
  description: string | null
  voice_notes: string | null
  sender_name: string | null
}

export type OutreachDraft = {
  fit_score: number
  fit_reason: string
  contact_name: string | null
  subject: string
  email1: string
  email2: string
  email3: string
}

export async function draftOutreach(
  brand: OutreachBrand,
  prospect: { company: string; website: string; city: string | null; state: string | null; siteTitle: string; siteText: string },
  opts: { hasVideo?: boolean } = {},
): Promise<OutreachDraft | null> {
  // Until Tyler records the walkthrough, email 2 links the live demo — and must say so.
  const second = opts.hasVideo
    ? 'a line offering the short walkthrough video of him using it, with {{video}} on its own line'
    : `a line offering the live demo — ${brand.name} running on a sample portfolio, no signup needed — with {{video}} on its own line (it is NOT a video; never call it one)`
  const sender = (brand.sender_name ?? 'Tyler').split(' ')[0]
  const prompt = `You help ${sender}, who is building ${brand.name}, write a short personal email to a small business that manages rentals.

ABOUT ${brand.name.toUpperCase()} (only claim what is written here):
${(brand.description ?? '').slice(0, 1800)}
Free for up to 2 properties; every new account gets 14 days of everything.

VOICE: ${(brand.voice_notes ?? '').slice(0, 700)}

THE BUSINESS:
Name: ${prospect.company}
Website: ${prospect.website}
Location: ${[prospect.city, prospect.state].filter(Boolean).join(', ') || 'unknown'}
Page title: ${prospect.siteTitle}
What their own website says (excerpt):
"""
${prospect.siteText.slice(0, 3500)}
"""

TASK 1 — FIT (0-100). Who ${brand.name} is for: independent landlords and small-to-mid residential property managers (roughly 1-500 doors) who run the work themselves.
- 70-100: a small or mid-size residential property manager or landlord business.
- 40-69: residential, but large, part of a national franchise, or mostly brokerage with some management.
- 0-39: HOA/condo-association management only, commercial-only, vacation rentals only, a national corporation, a software vendor, or not property management at all.

TASK 2 — the sequence, if fit >= 55 (else empty strings). Plain text, no markdown, no emoji. From ${sender}, first person, as the person building ${brand.name} — never as a customer, never an invented anecdote.
- contact_name: a first name ONLY if the site clearly names the owner/broker/manager; else null.
- subject: honest and specific to them, under 60 characters, no clickbait, no "Re:".
- email1 (max 110 words): open with "Hi <first name>," or "Hi there,". The first sentence shows it was written for them — one specific, TRUE detail from their website (the neighborhoods they cover, how long they've been around, the kind of properties they manage). Never invent a detail, never flatter. Then who ${sender} is and what ${brand.name} does in one or two sentences, relevant to a business like theirs. Mention it's free for up to 2 properties and every new account gets 14 days of everything. Ask them to try it and say what's missing. Put {{link}} on its own line. End with "${sender}".
- email2 (max 60 words, a follow-up in the same thread, day 3): "one more note in case this got buried", then ${second}, "If it's not a fit, no worries." End with "${sender}".
- email3 (max 55 words, the last one, day 7): last note; ask which part of managing rentals eats most of their week, even if ${brand.name} isn't for them. No link. End with "${sender}".
- Never: "I hope this email finds you well", pricing beyond the free tier, competitor names, urgency or scarcity, ALL CAPS, exclamation marks.

Respond ONLY with JSON, no code fence:
{"fit_score":80,"fit_reason":"one sentence","contact_name":null,"subject":"...","email1":"...","email2":"...","email3":"..."}`

  const msg = await anthropic.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 1400,
    messages: [{ role: 'user', content: prompt }],
  })
  const raw = msg.content[0]?.type === 'text' ? msg.content[0].text.trim() : ''
  const json = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').match(/\{[\s\S]*\}/)?.[0]
  if (!json) return null
  try {
    const d = JSON.parse(json) as Partial<OutreachDraft>
    return {
      fit_score: Math.max(0, Math.min(100, Number(d.fit_score) || 0)),
      fit_reason: String(d.fit_reason ?? '').slice(0, 400),
      contact_name: d.contact_name ? String(d.contact_name).slice(0, 60) : null,
      subject: String(d.subject ?? '').slice(0, 120),
      email1: String(d.email1 ?? ''),
      email2: String(d.email2 ?? ''),
      email3: String(d.email3 ?? ''),
    }
  } catch {
    return null
  }
}

/** Fill the placeholders with tracked links. Missing placeholder → link appended, never silently dropped. */
export function fillLinks(body: string, links: { link: string; video: string }, require: Array<'link' | 'video'>): string {
  let out = body.replace(/\{\{\s*link\s*\}\}/gi, links.link).replace(/\{\{\s*video\s*\}\}/gi, links.video)
  for (const k of require) {
    const url = links[k]
    if (!out.includes(url)) out = `${out.trim()}\n\n${url}`
  }
  return out.trim()
}
