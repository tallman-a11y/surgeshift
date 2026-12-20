import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { getWorkspace } from '@/lib/workspace'
import { dismissOpportunity } from '@/lib/opportunity-actions'

export const dynamic = 'force-dynamic'

/**
 * Dismiss an opportunity AND keep the judgement (a reject signal for the genome). The work
 * lives in @/lib/opportunity-actions so Shift Command's act door runs the identical path.
 */
export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const ws = await getWorkspace(supabase)
  if (!ws) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { opportunityId, reason } = await req.json() as { opportunityId?: string; reason?: string }
  if (!opportunityId) return NextResponse.json({ error: 'opportunityId required' }, { status: 400 })

  const r = await dismissOpportunity(supabase, ws, { opportunityId, reason })
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
  return NextResponse.json({ ok: true })
}
