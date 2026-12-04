import { NextRequest, NextResponse } from 'next/server'
import { verifyUnsubscribeToken } from '@/lib/outreach/compliance'
import { unsubscribeProspect } from '@/lib/outreach/unsubscribe'

export const dynamic = 'force-dynamic'

/**
 * RFC 8058 one-click unsubscribe: Gmail/Yahoo/Apple Mail POST here from the
 * List-Unsubscribe header. No login, no confirmation — the token is the proof.
 */
export async function POST(req: NextRequest) {
  const id = verifyUnsubscribeToken(req.nextUrl.searchParams.get('t'))
  if (!id) return NextResponse.json({ error: 'Invalid link' }, { status: 400 })
  await unsubscribeProspect(id)
  return NextResponse.json({ ok: true })
}

/** A person who opens the header link in a browser gets the page. */
export async function GET(req: NextRequest) {
  const t = req.nextUrl.searchParams.get('t') ?? ''
  return NextResponse.redirect(new URL(`/u/${encodeURIComponent(t)}`, req.url))
}
