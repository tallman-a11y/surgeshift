import { createHmac, timingSafeEqual } from 'node:crypto'

/**
 * What US law (CAN-SPAM) requires on every cold email, built in so an edit can't
 * remove it: the sender's real name, a physical mailing address, and a working
 * way to opt out that is honored (immediately here; the law allows 10 business
 * days). The footer is appended at send time, never stored in the editable draft.
 */

function secret(): string {
  const s = process.env.OUTREACH_SECRET
  if (!s) throw new Error('OUTREACH_SECRET is not set')
  return s
}

function sign(payload: string): string {
  return createHmac('sha256', secret()).update(payload).digest('base64url').slice(0, 22)
}

/** An unsubscribe token for one prospect. Doesn't expire: an opt-out must always work. */
export function unsubscribeToken(prospectId: string): string {
  return `${prospectId}.${sign(`unsub:${prospectId}`)}`
}

export function verifyUnsubscribeToken(token: string | null | undefined): string | null {
  if (!token) return null
  const [id, mac] = token.split('.')
  if (!id || !mac || !/^[0-9a-f-]{36}$/i.test(id)) return null
  const want = sign(`unsub:${id}`)
  const a = Buffer.from(mac)
  const b = Buffer.from(want)
  return a.length === b.length && timingSafeEqual(a, b) ? id : null
}

export function unsubscribeUrl(appUrl: string, prospectId: string): string {
  return `${appUrl}/u/${unsubscribeToken(prospectId)}`
}

/** One-click endpoint for the List-Unsubscribe header (RFC 8058). */
export function oneClickUrl(appUrl: string, prospectId: string): string {
  return `${appUrl}/api/outreach/unsubscribe?t=${encodeURIComponent(unsubscribeToken(prospectId))}`
}

export function footer(opts: { senderName: string; mailingAddress: string; unsubUrl: string }): string {
  return [
    '',
    '--',
    `${opts.senderName} · ${opts.mailingAddress.replace(/\s*\n\s*/g, ', ')}`,
    `Not for you? Reply "no thanks", or unsubscribe here: ${opts.unsubUrl}`,
  ].join('\n')
}

export type SendSetup = {
  mailing_address: string | null
  sender_name: string | null
  sender_email: string | null
}

/** Everything sending needs; the reasons are shown on /outreach as the to-do list. */
export function missingForSending(b: SendSetup, gmailConnected: boolean): string[] {
  const missing: string[] = []
  if (!gmailConnected) missing.push('Connect the mailbox the emails go out from')
  if (!b.sender_email) missing.push('Choose the address they go out from')
  if (!b.sender_name?.trim()) missing.push('Your name as it appears on the email')
  if (!b.mailing_address?.trim() || b.mailing_address.trim().length < 10) missing.push('A mailing address for the footer (US law requires one)')
  return missing
}
