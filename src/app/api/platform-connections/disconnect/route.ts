import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { isWorkspaceMember } from '@/lib/workspace'
import { disconnectPlatform, isDisconnectable } from '@/lib/platform-disconnect'
import { allow } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * Settings → Disconnect, for Reddit, YouTube and Gmail. Owner only: the connected
 * accounts belong to the workspace owner. Whose connection it is comes from the session.
 * The work (cancel the access at the platform, delete the stored keys, end Gmail
 * sequences under way) is in src/lib/platform-disconnect.ts.
 */
export async function POST(req: NextRequest) {
  if (req.headers.get('sec-fetch-site') === 'cross-site') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (await isWorkspaceMember(supabase, user.id)) {
    return NextResponse.json({ error: 'Only the workspace owner can disconnect posting accounts.' }, { status: 403 })
  }
  if (!allow(`disconnect:${user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: 'Too many tries. Wait a minute and try again.' }, { status: 429 })
  }

  let body: { platform?: unknown }
  try {
    body = await req.json() as { platform?: unknown }
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }
  if (!body.platform) return NextResponse.json({ error: 'Missing platform' }, { status: 400 })
  if (!isDisconnectable(body.platform)) {
    return NextResponse.json({ error: 'platform must be reddit, youtube or gmail' }, { status: 400 })
  }

  const result = await disconnectPlatform(user.id, body.platform)
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 500 })
  return NextResponse.json(result)
}
