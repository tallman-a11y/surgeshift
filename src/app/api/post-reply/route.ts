import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { getWorkspace, actorName } from '@/lib/workspace'
import { postReply } from '@/lib/post-reply'

// The Post button. The whole sequence (governor → tag → token → post → record → learn)
// lives in @/lib/post-reply so Shift's post_reply tool in chat runs the identical path.
export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const ws = await getWorkspace(supabase)
  if (!ws) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { opportunityId, replyText } = await req.json() as { opportunityId: string; replyText: string }
  const result = await postReply(supabase, {
    opportunityId,
    replyText,
    ownerId: ws.ownerId,
    actorId: ws.user.id,
    actorName: actorName(ws),
  })
  if (!result.ok) {
    return NextResponse.json({ error: result.error, ...(result.policy ? { policy: result.policy } : {}) }, { status: result.status })
  }
  return NextResponse.json({ ok: true, signal: result.signal })
}
