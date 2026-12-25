import type { SupabaseClient } from '@supabase/supabase-js'
import { getValidToken, TokenRefreshError, type PlatformConnection } from '@/lib/platform-tokens'
import { footer, missingForSending, oneClickUrl, unsubscribeUrl } from './compliance'
import { buildRawMessage, formatAddress, GmailError, messageIdHeader, sendMessage, threadVerdict } from './gmail'

/**
 * The sender. Runs hourly in US business hours, weekdays (vercel.json), so a
 * day's few emails go out spread across the day like a person writing them:
 *   1. look at every open thread first — a reply or a bounce stops that person
 *   2. send follow-ups that are due (day 3, day 7), in the same thread
 *   3. send at most ONE new first email per run, up to the brand's daily number
 * Every send re-checks the suppression list. Nothing goes to anyone Tyler hasn't
 * approved.
 */

export type SendBrand = {
  id: string
  user_id: string
  name: string
  outreach_daily_new: number
  mailing_address: string | null
  sender_name: string | null
  sender_email: string | null
}

type Prospect = {
  id: string
  company: string
  email: string
  status: string
  step: number
  gmail_thread_id: string | null
  last_rfc_id: string | null
}

type Message = { id: string; step: number; subject: string | null; body: string }

export type SendReport = {
  brand: string
  blocked?: string[]
  checked: number
  replied: number
  bounced: number
  sent: Array<{ company: string; step: number }>
  errors: string[]
}

/** Day 3 after the first email, day 7 after the first (= 4 after the second); weekends roll to Monday 15:00 UTC. */
export function nextSendAt(stepJustSent: number, from = new Date()): Date | null {
  if (stepJustSent >= 3) return null
  const d = new Date(from.getTime() + (stepJustSent === 1 ? 3 : 4) * 86_400_000)
  const dow = d.getUTCDay()
  if (dow === 6) d.setUTCDate(d.getUTCDate() + 2)
  if (dow === 0) d.setUTCDate(d.getUTCDate() + 1)
  if (dow === 6 || dow === 0) d.setUTCHours(15, 0, 0, 0)
  return d
}

export async function runSends(supabase: SupabaseClient, brand: SendBrand, appUrl: string): Promise<SendReport> {
  const report: SendReport = { brand: brand.name, checked: 0, replied: 0, bounced: 0, sent: [], errors: [] }

  const { data: conn } = await supabase
    .from('platform_connections').select('*').eq('user_id', brand.user_id).eq('platform', 'gmail').maybeSingle()
  const missing = missingForSending(brand, !!conn)
  if (missing.length) { report.blocked = missing; return report }

  let token: string
  try {
    token = await getValidToken(supabase, conn as PlatformConnection)
  } catch (e) {
    report.blocked = [e instanceof TokenRefreshError ? e.message : 'Could not refresh the Gmail token — reconnect on the Outreach page.']
    return report
  }

  const self = [brand.sender_email!, (conn as PlatformConnection).username ?? ''].filter(Boolean)

  // ── 1. Replies and bounces stop a sequence before anything else goes out ──
  const { data: open } = await supabase
    .from('outreach_prospects')
    .select('id, company, email, status, step, gmail_thread_id, last_rfc_id')
    .eq('brand_id', brand.id)
    .in('status', ['active', 'finished'])
    .not('gmail_thread_id', 'is', null)
    .gte('updated_at', new Date(Date.now() - 21 * 86_400_000).toISOString())
    .limit(60)
  for (const p of (open ?? []) as Prospect[]) {
    report.checked++
    try {
      const v = await threadVerdict(token, p.gmail_thread_id!, self)
      if (v === 'none') continue
      await stopProspect(supabase, brand.user_id, p, v)
      if (v === 'replied') report.replied++
      else report.bounced++
    } catch (e) {
      // 404 = the thread is not in this mailbox (the mailbox was changed, or the thread was deleted there).
      // There is nothing to read and nothing to stop, and saying so every hour for three weeks helps nobody.
      if (e instanceof GmailError && e.status === 404) continue
      report.errors.push(`check ${p.company}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  const { data: suppressed } = await supabase.from('outreach_suppressions').select('email').eq('user_id', brand.user_id)
  const suppressedSet = new Set((suppressed ?? []).map(r => (r.email as string).toLowerCase()))

  // ── 2. Follow-ups that are due ──
  const { data: due } = await supabase
    .from('outreach_prospects')
    .select('id, company, email, status, step, gmail_thread_id, last_rfc_id')
    .eq('brand_id', brand.id)
    .eq('status', 'active')
    .lt('step', 3)
    .lte('next_send_at', new Date().toISOString())
    .order('next_send_at')
    .limit(5)
  for (const p of (due ?? []) as Prospect[]) {
    await sendStep(supabase, brand, token, p, p.step + 1, suppressedSet, appUrl, report)
  }

  // ── 3. One new first email per run, within the daily number ──
  const dayStart = new Date()
  dayStart.setUTCHours(0, 0, 0, 0)
  const { count: firstsToday } = await supabase
    .from('outreach_messages')
    .select('id, outreach_prospects!inner(brand_id)', { count: 'exact', head: true })
    .eq('outreach_prospects.brand_id', brand.id)
    .eq('step', 1)
    .eq('status', 'sent')
    .gte('sent_at', dayStart.toISOString())
  if ((firstsToday ?? 0) < brand.outreach_daily_new) {
    const { data: next } = await supabase
      .from('outreach_prospects')
      .select('id, company, email, status, step, gmail_thread_id, last_rfc_id')
      .eq('brand_id', brand.id)
      .eq('status', 'approved')
      .eq('step', 0)
      .order('approved_at')
      .limit(1)
    const p = (next ?? [])[0] as Prospect | undefined
    if (p) await sendStep(supabase, brand, token, p, 1, suppressedSet, appUrl, report)
  }

  return report
}

async function stopProspect(supabase: SupabaseClient, userId: string, p: Prospect, why: 'replied' | 'bounced') {
  await supabase.from('outreach_prospects').update({
    status: why,
    next_send_at: null,
    ...(why === 'replied' ? { replied_at: new Date().toISOString() } : {}),
    updated_at: new Date().toISOString(),
  }).eq('id', p.id)
  await supabase.from('outreach_messages').update({ status: 'cancelled' }).eq('prospect_id', p.id).eq('status', 'draft')
  if (why === 'bounced' && p.email) {
    await supabase.from('outreach_suppressions').upsert(
      { user_id: userId, email: p.email.toLowerCase(), reason: 'bounced' },
      { onConflict: 'user_id,email', ignoreDuplicates: true },
    )
  }
}

async function sendStep(
  supabase: SupabaseClient,
  brand: SendBrand,
  token: string,
  p: Prospect,
  step: number,
  suppressed: Set<string>,
  appUrl: string,
  report: SendReport,
) {
  if (!p.email || suppressed.has(p.email.toLowerCase())) {
    await supabase.from('outreach_prospects').update({ status: 'unsubscribed', next_send_at: null, updated_at: new Date().toISOString() }).eq('id', p.id)
    return
  }

  const { data: msgs } = await supabase
    .from('outreach_messages').select('id, step, subject, body').eq('prospect_id', p.id).order('step')
  const all = (msgs ?? []) as Message[]
  const msg = all.find(m => m.step === step)
  if (!msg || !msg.body.trim()) {
    report.errors.push(`${p.company}: no draft for email ${step}`)
    return
  }
  const firstSubject = all.find(m => m.step === 1)?.subject ?? `A note from ${brand.sender_name}`
  const subject = step === 1 ? (msg.subject || firstSubject) : `Re: ${firstSubject}`

  const body = msg.body.trim() + '\n' + footer({
    senderName: brand.sender_name!,
    mailingAddress: brand.mailing_address!,
    unsubUrl: unsubscribeUrl(appUrl, p.id),
  })
  const raw = buildRawMessage({
    from: formatAddress(brand.sender_name, brand.sender_email!),
    to: p.email,
    subject,
    body,
    inReplyTo: step > 1 ? p.last_rfc_id : null,
    listUnsubscribe: oneClickUrl(appUrl, p.id),
  })

  try {
    const sent = await sendMessage(token, raw, step > 1 ? p.gmail_thread_id : null)
    const rfcId = await messageIdHeader(token, sent.id).catch(() => null)
    const now = new Date()
    await supabase.from('outreach_messages').update({
      status: 'sent', sent_at: now.toISOString(), gmail_message_id: sent.id, rfc_message_id: rfcId, error: null,
    }).eq('id', msg.id)
    const next = nextSendAt(step, now)
    await supabase.from('outreach_prospects').update({
      status: step >= 3 ? 'finished' : 'active',
      step,
      gmail_thread_id: sent.threadId,
      last_rfc_id: rfcId ?? p.last_rfc_id,
      next_send_at: next?.toISOString() ?? null,
      updated_at: now.toISOString(),
    }).eq('id', p.id)
    report.sent.push({ company: p.company, step })
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    await supabase.from('outreach_messages').update({ status: 'failed', error: message.slice(0, 500) }).eq('id', msg.id)
    // An invalid address is permanent; anything else (quota, a blip) retries next run.
    if (e instanceof GmailError && e.status === 400 && /invalid to header|invalid email/i.test(message)) {
      await supabase.from('outreach_prospects').update({ status: 'failed', next_send_at: null, updated_at: new Date().toISOString() }).eq('id', p.id)
    }
    report.errors.push(`send ${p.company} #${step}: ${message}`)
  }
}
