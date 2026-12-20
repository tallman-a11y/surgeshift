import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { sendEmail } from '@/lib/email'
import { decodeEntities, threadAge } from '@/lib/utils'
import { selectPicks, type BrandForPicks, type Pick } from '@/lib/picks'
import { teamFeedbackLine } from '@/lib/selfheal/brief'
import { isFounderEmail } from '@/lib/selfheal/reporter'

export const runtime = 'nodejs'
export const maxDuration = 120

/**
 * The morning brief — where Tyler's daily picks reach him (his call, 2026-12-03,
 * resuming the email he paused 10/21 because a list of threads wasn't actionable).
 *
 * Now it carries what to DO today:
 *   - the day's picks (lib/picks.ts): fresh, allowed by the governor, one per
 *     community, at most the daily cap — each with its draft and a link that
 *     opens it ready to post in /picks
 *   - outbound email waiting for his OK, and replies to answer
 *   - yesterday's result: visits and signups from his posts and emails
 *
 * Rules kept: never sends an empty brief; at most once per user per day.
 */

type BrandRow = BrandForPicks & { name: string; outreach_queries: string[] | null }

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`
}

const PLATFORM: Record<string, string> = { youtube: 'YouTube', reddit: 'Reddit', linkedin: 'LinkedIn', twitter: 'X' }
const HOW: Record<string, string> = {
  youtube: 'one click',
  reddit: 'copy + paste',
  linkedin: 'copy + paste from your profile',
}

export async function GET(req: NextRequest) {
  const auth = req.headers.get('authorization')
  if (auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const supabase = createServiceClient()
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://surgeshiftai.com'
  const today = new Date().toISOString().slice(0, 10)
  const dryRun = req.nextUrl.searchParams.get('dry') === '1'
  const since = new Date(Date.now() - 86_400_000).toISOString()

  const { data: brands } = await supabase
    .from('brands')
    .select('id, name, user_id, subreddits, max_posts_per_day, subreddit_cooldown_days, outreach_queries')
    .eq('active', true)
    .order('created_at')
  if (!brands?.length) return NextResponse.json({ sent: 0, reason: 'no active brands' })

  const byUser = new Map<string, BrandRow[]>()
  // The brand in a growth push (it has an outbound list) leads the email.
  const ordered = [...(brands as BrandRow[])].sort((a, b) => Number(!!b.outreach_queries) - Number(!!a.outreach_queries))
  for (const b of ordered) byUser.set(b.user_id, [...(byUser.get(b.user_id) ?? []), b])

  const results: Array<Record<string, unknown>> = []

  for (const [userId, userBrands] of byUser) {
    if (!dryRun) {
      const { data: already } = await supabase
        .from('notification_log')
        .select('id')
        .eq('user_id', userId)
        .eq('kind', 'morning_brief')
        .eq('sent_for', today)
        .maybeSingle()
      if (already) { results.push({ userId, skipped: 'already sent today' }); continue }
    }

    const brandIds = userBrands.map(b => b.id)

    // ── Today's picks ─────────────────────────────────────────────────────────
    const sections: Array<{ brand: BrandRow; picks: Pick[] }> = []
    for (const brand of userBrands) {
      const { picks } = await selectPicks(supabase, brand)
      if (picks.length) sections.push({ brand, picks })
    }
    const pickCount = sections.reduce((n, s) => n + s.picks.length, 0)

    // ── Outbound email ────────────────────────────────────────────────────────
    const { count: toApprove } = await supabase
      .from('outreach_prospects').select('id', { count: 'exact', head: true })
      .in('brand_id', brandIds).eq('status', 'drafted')
    const { data: newReplies } = await supabase
      .from('outreach_prospects').select('company, email')
      .in('brand_id', brandIds).eq('status', 'replied').gte('replied_at', since).limit(10)
    const { count: emailsSent } = await supabase
      .from('outreach_messages').select('id, outreach_prospects!inner(brand_id)', { count: 'exact', head: true })
      .in('outreach_prospects.brand_id', brandIds).eq('status', 'sent').gte('sent_at', since)

    // ── Yesterday's result ────────────────────────────────────────────────────
    const { count: visits } = await supabase
      .from('link_visits').select('id, tracked_links!inner(brand_id)', { count: 'exact', head: true })
      .in('tracked_links.brand_id', brandIds).gte('visited_at', since)
    const { count: signups } = await supabase
      .from('link_conversions').select('id, tracked_links!inner(brand_id)', { count: 'exact', head: true })
      .in('tracked_links.brand_id', brandIds).eq('event', 'signup').gte('occurred_at', since)

    const replies = newReplies ?? []
    const approve = toApprove ?? 0
    if (pickCount === 0 && approve === 0 && replies.length === 0) {
      results.push({ userId, skipped: 'nothing worth sending' })
      continue
    }

    const { data: userRow } = await supabase.auth.admin.getUserById(userId)
    const to = userRow?.user?.email
    if (!to) { results.push({ userId, skipped: 'no email on account' }); continue }

    const parts: string[] = []
    if (pickCount) parts.push(plural(pickCount, 'reply', 'replies') + ' to post')
    if (replies.length) parts.push(plural(replies.length, 'email reply', 'email replies') + ' to answer')
    if (approve) parts.push(plural(approve, 'email') + ' to approve')
    const subject = `Today: ${parts.join(', ')}`

    const font = '-apple-system,Segoe UI,sans-serif'
    const pickBlocks = sections.map(s => {
      const items = s.picks.map(p => {
        const age = threadAge(p.source_published_at, p.platform)
        const where = p.subreddit ? `r/${p.subreddit}` : PLATFORM[p.platform] ?? p.platform
        const draft = (p.drafted_reply ?? '').replace(/\s+/g, ' ').trim()
        return `
          <tr><td style="padding:16px 0;border-bottom:1px solid #e6e8f0;">
            <div style="font:600 12px ui-monospace,SFMono-Regular,Menlo,monospace;color:#6b7288;letter-spacing:.04em;">
              ${esc(String(p.score))} · ${esc(where)} · ${esc(age.label)}${HOW[p.platform] ? ` · ${esc(HOW[p.platform])}` : ''}
            </div>
            <div style="font:600 15px/1.4 ${font};color:#10131f;margin:5px 0 8px;">${esc(decodeEntities(p.title ?? 'Untitled'))}</div>
            <div style="font:400 13px/1.55 ${font};color:#3d4256;background:#f5f6fa;border-left:3px solid #c7cbe0;padding:8px 11px;margin-bottom:9px;">
              ${esc(decodeEntities(draft.length > 260 ? draft.slice(0, 257) + '…' : draft))}
            </div>
            <a href="${esc(`${appUrl}/picks#${p.id}`)}" style="font:600 13px ${font};color:#4f46e5;text-decoration:none;">Open it ready to post →</a>
          </td></tr>`
      }).join('')
      return `
        <div style="font:700 13px ${font};color:#10131f;margin:26px 0 2px;">${esc(s.brand.name)}</div>
        <table cellpadding="0" cellspacing="0" width="100%">${items}</table>`
    }).join('')

    const outreachLines: string[] = []
    if (replies.length) {
      outreachLines.push(`<b>${esc(plural(replies.length, 'person', 'people'))} replied</b> to your emails: ${esc(replies.map(r => r.company).join(', '))}. Their replies are in your inbox.`)
    }
    if (approve) {
      outreachLines.push(`<b>${esc(plural(approve, 'email'))}</b> drafted and waiting for your OK. <a href="${esc(`${appUrl}/outreach`)}" style="color:#4f46e5;text-decoration:none;">Review them →</a>`)
    }
    if (emailsSent) outreachLines.push(`${esc(plural(emailsSent, 'email'))} went out yesterday.`)
    const outreachBlock = outreachLines.length ? `
      <div style="font:700 13px ${font};color:#10131f;margin:26px 0 6px;">Outbound email</div>
      ${outreachLines.map(l => `<div style="font:400 14px/1.6 ${font};color:#3d4256;margin-bottom:4px;">${l}</div>`).join('')}` : ''

    const resultLine = (visits || signups)
      ? `Yesterday your posts and emails brought ${esc(plural(visits ?? 0, 'visit'))} and ${esc(plural(signups ?? 0, 'signup'))}.`
      : ''
    // One line about what people told Shift (ideas, problem reports) — the founder's brief only, never its own email.
    const teamLine = isFounderEmail(to) ? await teamFeedbackLine(supabase, since) : ''

    const html = `<!doctype html><html><body style="margin:0;padding:0;background:#f5f6fa;">
      <table cellpadding="0" cellspacing="0" width="100%" style="background:#f5f6fa;padding:28px 16px;">
        <tr><td align="center">
          <table cellpadding="0" cellspacing="0" width="100%" style="max-width:580px;background:#ffffff;border:1px solid #e6e8f0;border-radius:12px;padding:26px 28px;">
            <tr><td>
              <div style="font:700 18px/1.3 ${font};color:#10131f;">Good morning.</div>
              <div style="font:400 14px/1.6 ${font};color:#4b5163;margin-top:6px;">
                ${pickCount ? `Today's ${esc(plural(pickCount, 'pick'))}: fresh threads your posting rules allow, one per community. Make each one sound like you before it goes out.` : 'No fresh threads cleared the bar today.'}
                ${resultLine ? `<br>${resultLine}` : ''}
                ${teamLine ? `<br>${esc(teamLine)}` : ''}
              </div>
              ${pickBlocks}
              ${outreachBlock}
              <div style="margin-top:26px;padding-top:18px;border-top:1px solid #e6e8f0;">
                <a href="${esc(`${appUrl}/picks`)}" style="display:inline-block;background:#4f46e5;color:#ffffff;font:600 14px ${font};text-decoration:none;padding:10px 18px;border-radius:7px;">Open today's picks</a>
              </div>
              <div style="font:400 12px/1.5 ${font};color:#8a90a6;margin-top:18px;">
                SurgeShift stays quiet on days it has nothing for you.
              </div>
            </td></tr>
          </table>
        </td></tr>
      </table></body></html>`

    const text = [
      pickCount ? `Today's ${plural(pickCount, 'pick')}:` : 'No fresh threads cleared the bar today.',
      resultLine,
      teamLine,
      '',
      ...sections.flatMap(s => [
        s.brand.name,
        ...s.picks.map(p => {
          const age = threadAge(p.source_published_at, p.platform)
          return `  [${p.score}] ${p.subreddit ? 'r/' + p.subreddit : PLATFORM[p.platform] ?? p.platform} · ${age.label}\n  ${p.title ?? ''}\n  ${appUrl}/picks#${p.id}`
        }),
        '',
      ]),
      replies.length ? `${plural(replies.length, 'person', 'people')} replied to your emails: ${replies.map(r => r.company).join(', ')}` : '',
      approve ? `${plural(approve, 'email')} waiting for your OK: ${appUrl}/outreach` : '',
      `Open today's picks: ${appUrl}/picks`,
    ].filter(l => l !== '').join('\n')

    if (dryRun) {
      results.push({ userId, to, subject, teamLine, picks: sections.map(s => ({ brand: s.brand.name, ids: s.picks.map(p => `${p.platform}:${p.score}:${p.id}`) })), approve, replies: replies.length, visits, signups })
      continue
    }

    const sent = await sendEmail({ to, subject, html, text })
    if (sent.ok) {
      await supabase.from('notification_log').insert({
        user_id: userId,
        kind: 'morning_brief',
        sent_for: today,
        detail: { picks: pickCount, approve, replies: replies.length, brands: sections.map(s => s.brand.name), message_id: sent.id },
      })
      results.push({ userId, to, picks: pickCount, sent: sent.id })
    } else {
      results.push({ userId, to, error: sent.error })
    }
  }

  return NextResponse.json({ briefs: results.length, results })
}
