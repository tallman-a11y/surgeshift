import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { getWorkspace } from '@/lib/workspace'
import { selectPicks, type BrandForPicks } from '@/lib/picks'
import { clampStep, type WalkthroughContext } from '@/lib/walkthrough'

export const dynamic = 'force-dynamic'

/**
 * The member walkthrough's state (see @/lib/walkthrough).
 *
 * GET: owners get { member: false } and nothing changes for them. Members get their saved
 * step plus the real numbers the tour quotes (brands, today's picks).
 * POST: save progress. workspace_members is service-role for writes; the row is the
 * caller's own (keyed by their session), so a member can only move their own tour.
 */
export async function GET() {
  const supabase = await createClient()
  const ws = await getWorkspace(supabase)
  if (!ws) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!ws.member) return NextResponse.json({ member: false })

  const { data: brandRows } = await supabase
    .from('brands')
    .select('id, name, tagline, user_id, subreddits, max_posts_per_day, subreddit_cooldown_days')
    .eq('user_id', ws.ownerId)
    .eq('active', true)
    .order('created_at')
  const brands = (brandRows ?? []) as Array<BrandForPicks & { tagline: string | null }>

  let picksToday = 0
  for (const b of brands) {
    try {
      picksToday += (await selectPicks(supabase, b)).picks.length
    } catch {
      // A count is a nicety in the tour; never block it.
    }
  }

  const ctx: WalkthroughContext = {
    firstName: ws.member.firstName || 'there',
    ownerName: ws.member.ownerName,
    brands: brands.map(b => ({ name: b.name, tagline: b.tagline })),
    picksToday,
  }
  return NextResponse.json({
    member: true,
    step: clampStep(ws.member.walkthrough.step),
    done: !!ws.member.walkthrough.done,
    ctx,
  })
}

export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const ws = await getWorkspace(supabase)
  if (!ws) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!ws.member) return NextResponse.json({ error: 'Only workspace members have a walkthrough' }, { status: 400 })

  const body = await req.json().catch(() => ({})) as { step?: number; done?: boolean }
  const walkthrough = {
    step: clampStep(body.step),
    done: !!body.done,
    updated_at: new Date().toISOString(),
  }
  const { error } = await createServiceClient()
    .from('workspace_members')
    .update({ walkthrough })
    .eq('member_id', ws.user.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true, walkthrough })
}
