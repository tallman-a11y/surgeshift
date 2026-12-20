import type { SupabaseClient } from '@supabase/supabase-js'
import { actorName, type Workspace } from '@/lib/workspace'
import { recordPostOutcome, recordSignal, type Signal } from '@/lib/learning'
import { buildTrackedReply, type BrandForTracking, type OpportunityForTracking } from '@/lib/tracked-reply'

/**
 * Dismiss and "I posted it", one way for every caller: the buttons (/api/opportunities/dismiss,
 * /api/opportunities/mark-posted) and Shift Command's act door. Both run on the caller's own
 * RLS client, so the workspace rule (public.workspace_owner()) decides what they can touch.
 */

export type ActionResult<T> = { ok: true; value: T } | { ok: false; status: number; error: string }

/**
 * Dismiss an opportunity AND keep the judgement. Dismissal used to be a bare status flip,
 * which threw away the single most useful thing an operator produces: an explicit "not this".
 * It is recorded as a reject signal so the genome learns what to stop surfacing.
 */
export async function dismissOpportunity(
  supabase: SupabaseClient,
  ws: Workspace,
  input: { opportunityId: string; reason?: string | null; via?: string; learn?: boolean },
): Promise<ActionResult<{ id: string; title: string | null; previousStatus: string | null }>> {
  const { data: opp } = await supabase
    .from('opportunities')
    .select('id, title, body, drafted_reply, platform, subreddit, score, status')
    .eq('id', input.opportunityId)
    .single()
  if (!opp) return { ok: false, status: 404, error: 'Opportunity not found' }

  const o = opp as {
    id: string; title: string | null; body: string | null; status: string | null
    drafted_reply: string | null; platform: string; subreddit: string | null; score: number
  }

  const { error } = await supabase
    .from('opportunities')
    .update({ status: 'dismissed', dismiss_reason: input.reason?.slice(0, 500) ?? null, dismissed_by: ws.user.id })
    .eq('id', input.opportunityId)
  if (error) return { ok: false, status: 500, error: error.message }

  // A test account's clicks are not judgements: they never reach the genome.
  if (input.learn !== false) await recordSignal(supabase, 'reject', {
    userId: ws.ownerId,
    threadContext: `${o.title ?? ''}\n\n${o.body ?? ''}`.trim(),
    draftedReply: o.drafted_reply ?? '',
    reason: input.reason ?? null,
    metadata: {
      opportunity_id: o.id,
      platform: o.platform,
      subreddit: o.subreddit,
      score: o.score,
      actor_id: ws.user.id,
      actor_name: actorName(ws),
      ...(input.via ? { via: input.via } : {}),
    },
  })

  return { ok: true, value: { id: o.id, title: o.title, previousStatus: o.status } }
}

/**
 * "I posted it" for replies pasted by hand (Reddit until API approval, LinkedIn always). It
 * keeps the text that actually went out — the accept-vs-edit delta is the learning signal, and
 * the governor's daily cap counts these posts too. Nothing is posted from here.
 */
export async function markOpportunityPosted(
  supabase: SupabaseClient,
  ws: Workspace,
  input: { opportunityId: string; replyText?: string | null; via?: string; learn?: boolean },
): Promise<ActionResult<{ already: boolean; signal: Signal | null; previousStatus: string | null; title: string | null }>> {
  const { data: opp } = await supabase
    .from('opportunities')
    .select('id, brand_id, platform, title, body, subreddit, drafted_reply, tracked_code, status')
    .eq('id', input.opportunityId)
    .single()
  if (!opp) return { ok: false, status: 404, error: 'Opportunity not found' }
  const o = opp as OpportunityForTracking & { title: string | null; body: string | null; status: string }

  const { data: brand } = await supabase
    .from('brands')
    .select('id, name, url')
    .eq('id', o.brand_id)
    .eq('user_id', ws.ownerId)
    .single()
  if (!brand) return { ok: false, status: 404, error: 'Brand not found' }
  if (o.status === 'posted') return { ok: true, value: { already: true, signal: null, previousStatus: o.status, title: o.title } }

  // The text that went out carries the ref code (Copy minted it); re-tagging an
  // already-tagged text is a no-op, so this is safe either way.
  const source = input.replyText?.trim() ? input.replyText : o.drafted_reply
  const tracked = await buildTrackedReply(supabase, o, brand as BrandForTracking, source)

  const { error } = await supabase.from('opportunities').update({
    status: 'posted',
    posted_at: new Date().toISOString(),
    posted_reply_text: tracked.text,
    approved_by: ws.user.id,
  }).eq('id', o.id)
  if (error) return { ok: false, status: 500, error: error.message }

  if (input.learn === false) return { ok: true, value: { already: false, signal: null, previousStatus: o.status, title: o.title } }

  const signal = await recordPostOutcome(supabase, {
    userId: ws.ownerId,
    threadContext: `${o.title ?? ''}\n\n${o.body ?? ''}`.trim(),
    draftedReply: o.drafted_reply,
    postedReply: source,
    metadata: { opportunity_id: o.id, platform: o.platform, subreddit: o.subreddit, tracked_code: tracked.code, manual: true, actor_id: ws.user.id, actor_name: actorName(ws), ...(input.via ? { via: input.via } : {}) },
  })

  return { ok: true, value: { already: false, signal, previousStatus: o.status, title: o.title } }
}
