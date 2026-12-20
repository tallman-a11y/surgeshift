import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { getWorkspace, actorName } from '@/lib/workspace'
import { recordPostOutcome } from '@/lib/learning'
import { buildTrackedReply, type BrandForTracking, type OpportunityForTracking } from '@/lib/tracked-reply'

export const dynamic = 'force-dynamic'

/**
 * "I posted it" for replies pasted by hand (Reddit until API approval, LinkedIn
 * always). It used to be a bare status flip from the browser, which threw away
 * the text that actually went out — the accept-vs-edit delta is the learning
 * signal, and the governor's daily cap counts these posts too.
 */
export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const ws = await getWorkspace(supabase)
  if (!ws) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { user, ownerId } = ws

  const { opportunityId, replyText } = await req.json() as { opportunityId?: string; replyText?: string }
  if (!opportunityId) return NextResponse.json({ error: 'opportunityId required' }, { status: 400 })

  const { data: opp } = await supabase
    .from('opportunities')
    .select('id, brand_id, platform, title, body, subreddit, drafted_reply, tracked_code, status')
    .eq('id', opportunityId)
    .single()
  if (!opp) return NextResponse.json({ error: 'Opportunity not found' }, { status: 404 })
  const o = opp as OpportunityForTracking & { title: string | null; body: string | null; status: string }

  const { data: brand } = await supabase
    .from('brands')
    .select('id, name, url')
    .eq('id', o.brand_id)
    .eq('user_id', ownerId)
    .single()
  if (!brand) return NextResponse.json({ error: 'Brand not found' }, { status: 404 })
  if (o.status === 'posted') return NextResponse.json({ ok: true, already: true })

  // The text that went out carries the ref code (Copy minted it); re-tagging an
  // already-tagged text is a no-op, so this is safe either way.
  const source = replyText?.trim() ? replyText : o.drafted_reply
  const tracked = await buildTrackedReply(supabase, o, brand as BrandForTracking, source)

  const { error } = await supabase.from('opportunities').update({
    status: 'posted',
    posted_at: new Date().toISOString(),
    posted_reply_text: tracked.text,
    approved_by: user.id,
  }).eq('id', o.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  const signal = await recordPostOutcome(supabase, {
    userId: ownerId,
    threadContext: `${o.title ?? ''}\n\n${o.body ?? ''}`.trim(),
    draftedReply: o.drafted_reply,
    postedReply: source,
    metadata: { opportunity_id: o.id, platform: o.platform, subreddit: o.subreddit, tracked_code: tracked.code, manual: true, actor_id: user.id, actor_name: actorName(ws) },
  })

  return NextResponse.json({ ok: true, signal })
}
