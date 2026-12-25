import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { isLearnAnswer, isLearnSurface, learningConsentState, type LearnSurface } from '@/lib/learning-consent'
import { readLearningConsent, recordLearnAnswer, withdrawLearning } from '@/lib/learning-consent-server'
import { allow } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * "Help Shift learn": the signed-in person's own answer (migration 014).
 *
 *   GET     their row, whether to show the one-time ask, and whether the switch is on
 *   POST    { answer: 'yes' | 'no', surface?: 'web' | 'app' | 'settings' } records it
 *   DELETE  withdraws a yes (the Settings switch turned off)
 *
 * The answer belongs to the person signed in, never to the workspace: a member answers
 * for themself. Writes use the service role inside learning-consent-server.ts; the
 * caller is identified here first, from their own session.
 *
 * GET answers 200 with `available: false` when the record cannot be read (for example
 * the table is not there yet), so the sheet stays hidden instead of the session monitor
 * filing a bug report on every page load.
 */

const NO_STORE = { 'Cache-Control': 'no-store' }

// A switch is tapped a few times, not hundreds: one person's writes per minute (src/lib/rate-limit.ts).
const WRITES_PER_MINUTE = 20
function tooMany(userId: string): boolean {
  return !allow(`learning-consent:${userId}`, WRITES_PER_MINUTE, 60_000)
}
const SLOW_DOWN = () => NextResponse.json({ error: 'Too many changes. Wait a minute and try again.' }, { status: 429, headers: NO_STORE })

// An answer is a deliberate tap in our own pages. Refuse a browser request another site started.
function crossSite(req: Request): boolean {
  return req.headers.get('sec-fetch-site') === 'cross-site'
}

async function caller() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  return user
}

export async function GET() {
  const user = await caller()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  const read = await readLearningConsent(user.id)
  return NextResponse.json(learningConsentState(read.row, user.created_at, read.available), { headers: NO_STORE })
}

export async function POST(req: NextRequest) {
  if (crossSite(req)) return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers: NO_STORE })
  const user = await caller()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  if (tooMany(user.id)) return SLOW_DOWN()

  let body: { answer?: unknown; surface?: unknown }
  try {
    body = await req.json() as { answer?: unknown; surface?: unknown }
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400, headers: NO_STORE })
  }
  if (!isLearnAnswer(body.answer)) {
    return NextResponse.json({ error: "answer must be 'yes' or 'no'" }, { status: 400, headers: NO_STORE })
  }
  if (body.surface !== undefined && !isLearnSurface(body.surface)) {
    return NextResponse.json({ error: "surface must be 'web', 'app' or 'settings'" }, { status: 400, headers: NO_STORE })
  }
  const surface: LearnSurface = isLearnSurface(body.surface) ? body.surface : 'web'

  const saved = await recordLearnAnswer(user.id, body.answer, surface)
  if (!saved.ok) return NextResponse.json({ error: saved.error }, { status: 500, headers: NO_STORE })
  return NextResponse.json(learningConsentState(saved.row, user.created_at), { headers: NO_STORE })
}

export async function DELETE(req: NextRequest) {
  if (crossSite(req)) return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers: NO_STORE })
  const user = await caller()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  if (tooMany(user.id)) return SLOW_DOWN()
  const saved = await withdrawLearning(user.id, 'settings')
  if (!saved.ok) return NextResponse.json({ error: saved.error }, { status: 500, headers: NO_STORE })
  return NextResponse.json(learningConsentState(saved.row, user.created_at), { headers: NO_STORE })
}
