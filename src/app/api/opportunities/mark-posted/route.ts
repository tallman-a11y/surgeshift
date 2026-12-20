import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { getWorkspace } from '@/lib/workspace'
import { markOpportunityPosted } from '@/lib/opportunity-actions'

export const dynamic = 'force-dynamic'

/**
 * "I posted it" for replies pasted by hand (Reddit until API approval, LinkedIn always). Keeps
 * the text that actually went out for the learning signal and the governor's daily cap. The
 * work lives in @/lib/opportunity-actions so Shift Command's act door runs the identical path.
 */
export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const ws = await getWorkspace(supabase)
  if (!ws) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { opportunityId, replyText } = await req.json() as { opportunityId?: string; replyText?: string }
  if (!opportunityId) return NextResponse.json({ error: 'opportunityId required' }, { status: 400 })

  const r = await markOpportunityPosted(supabase, ws, { opportunityId, replyText })
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
  if (r.value.already) return NextResponse.json({ ok: true, already: true })
  return NextResponse.json({ ok: true, signal: r.value.signal })
}
