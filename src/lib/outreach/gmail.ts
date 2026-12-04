/**
 * Sending from Tyler's own mailbox through the Gmail API.
 *
 * Why not Resend: Resend's acceptable use policy forbids cold outreach and
 * scraped lists, and Resend carries every Shift product's transactional mail —
 * risking it for this would risk password resets across the family. The growth
 * plan wants personal emails from Tyler anyway: a few a day, from his real
 * address, replies landing in his real inbox.
 */

export const GMAIL_SCOPES = [
  'https://www.googleapis.com/auth/gmail.send',
  // Read-only, to see a reply (stop the sequence) or a bounce in the thread.
  'https://www.googleapis.com/auth/gmail.readonly',
]

const API = 'https://gmail.googleapis.com/gmail/v1/users/me'

export class GmailError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message)
    this.name = 'GmailError'
  }
}

async function call<T>(token: string, path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
  })
  const body = await res.json().catch(() => ({})) as { error?: { message?: string } } & T
  if (!res.ok) throw new GmailError(body.error?.message ?? `Gmail HTTP ${res.status}`, res.status)
  return body
}

export async function gmailProfile(token: string): Promise<{ emailAddress: string }> {
  return call(token, '/profile')
}

export type SendAs = { sendAsEmail: string; displayName?: string; isDefault?: boolean; verificationStatus?: string }

export async function listSendAs(token: string): Promise<SendAs[]> {
  const r = await call<{ sendAs?: SendAs[] }>(token, '/settings/sendAs')
  return (r.sendAs ?? []).filter(s => !s.verificationStatus || s.verificationStatus === 'accepted')
}

/** RFC 2047 for a header that isn't plain ASCII (names, curly quotes in subjects). */
export function encodeHeader(value: string): string {
  return /^[\x20-\x7e]*$/.test(value) ? value : `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`
}

export function formatAddress(name: string | null | undefined, email: string): string {
  if (!name) return email
  const safe = name.replace(/["\\\r\n]/g, '')
  return /^[\x20-\x7e]*$/.test(safe) ? `"${safe}" <${email}>` : `${encodeHeader(safe)} <${email}>`
}

export function buildRawMessage(m: {
  from: string
  to: string
  subject: string
  body: string
  inReplyTo?: string | null
  listUnsubscribe?: string | null
}): string {
  const headers = [
    `From: ${m.from}`,
    `To: ${m.to}`,
    `Subject: ${encodeHeader(m.subject.replace(/[\r\n]+/g, ' '))}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
  ]
  if (m.inReplyTo) headers.push(`In-Reply-To: ${m.inReplyTo}`, `References: ${m.inReplyTo}`)
  if (m.listUnsubscribe) {
    headers.push(`List-Unsubscribe: <${m.listUnsubscribe}>`, 'List-Unsubscribe-Post: List-Unsubscribe=One-Click')
  }
  const body = Buffer.from(m.body.replace(/\r?\n/g, '\r\n'), 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n')
  return Buffer.from(`${headers.join('\r\n')}\r\n\r\n${body}`, 'utf8').toString('base64url')
}

export async function sendMessage(token: string, raw: string, threadId?: string | null): Promise<{ id: string; threadId: string }> {
  return call(token, '/messages/send', { method: 'POST', body: JSON.stringify(threadId ? { raw, threadId } : { raw }) })
}

/** The Message-ID Gmail actually stamped, so the next email can reply to it. */
export async function messageIdHeader(token: string, gmailId: string): Promise<string | null> {
  const r = await call<{ payload?: { headers?: Array<{ name: string; value: string }> } }>(
    token, `/messages/${gmailId}?format=metadata&metadataHeaders=Message-ID`)
  return r.payload?.headers?.find(h => h.name.toLowerCase() === 'message-id')?.value ?? null
}

export type ThreadVerdict = 'replied' | 'bounced' | 'none'

function addressOf(from: string): string {
  return (from.match(/<([^>]+)>/)?.[1] ?? from).trim().toLowerCase()
}

/** Pure: decide from the From headers of a thread's messages. */
export function classifyThread(froms: string[], selfAddresses: string[]): ThreadVerdict {
  const self = new Set(selfAddresses.map(a => a.toLowerCase()))
  let replied = false
  for (const f of froms) {
    const addr = addressOf(f)
    if (/^(mailer-daemon|postmaster)@/i.test(addr)) return 'bounced'
    if (!self.has(addr)) replied = true
  }
  return replied ? 'replied' : 'none'
}

export async function threadVerdict(token: string, threadId: string, selfAddresses: string[]): Promise<ThreadVerdict> {
  const r = await call<{ messages?: Array<{ payload?: { headers?: Array<{ name: string; value: string }> } }> }>(
    token, `/threads/${threadId}?format=metadata&metadataHeaders=From`)
  const froms = (r.messages ?? []).map(m => m.payload?.headers?.find(h => h.name.toLowerCase() === 'from')?.value ?? '')
  return classifyThread(froms, selfAddresses)
}
