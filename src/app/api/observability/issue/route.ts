import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { isCrawlerUserAgent } from '@/lib/selfheal/crawler-ua'
import { cleanRoute, fileBugReport } from '@/lib/selfheal/bugs'
import { resolveReporter } from '@/lib/selfheal/reporter'

export const runtime = 'nodejs'

/** A runaway page can't spend triage calls: at most this many auto reports per person per hour. */
const PER_HOUR = 20

// Auto-detected issues from the in-app session monitor (components/SessionMonitor.tsx): a crash, a failed API
// call, a dead control, a freeze. Each becomes a bug report carrying the session trace, which triage and the fix
// agent read. Signed-in sessions only: SurgeShift has no anonymous app surface.
export async function POST(request: NextRequest) {
  if (isCrawlerUserAgent(request.headers.get('user-agent'), { shellHeader: request.headers.get('x-shift-shell') })) {
    return new NextResponse(null, { status: 204 })
  }
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser().catch(() => ({ data: { user: null } }))
  if (!user) return new NextResponse(null, { status: 204 })

  let body: Record<string, unknown>
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ ok: false }, { status: 400 })
  }

  try {
    const since = new Date(Date.now() - 3_600_000).toISOString()
    const { count } = await createServiceClient()
      .from('bug_reports')
      .select('id', { count: 'exact', head: true })
      .eq('reporter_user_id', user.id)
      .eq('context->>auto', 'true')
      .gte('created_at', since)
    if ((count ?? 0) >= PER_HOUR) return NextResponse.json({ ok: false }, { status: 429 })

    const kind = String(body.kind ?? 'manual').replace(/[^a-z]/g, '').slice(0, 20) || 'manual'
    const message = String(body.message ?? '(no message)').slice(0, 2000)
    const crumbs = Array.isArray(body.crumbs) ? body.crumbs.slice(-50) : []
    let detail: unknown = null
    try { detail = body.detail && typeof body.detail === 'object' ? JSON.parse(JSON.stringify(body.detail).slice(0, 4000)) : null } catch { detail = null }
    const reporter = await resolveReporter(user.id)

    const result = await fileBugReport({
      userId: user.id,
      role: reporter.role,
      description: `[auto-detected · ${kind}] ${message}`,
      route: cleanRoute(body.route),
      context: {
        auto: true,
        kind,
        reported_via: 'session_monitor',
        build: typeof body.build === 'string' ? body.build.slice(0, 64) : null,
        sessionId: typeof body.sessionId === 'string' ? body.sessionId.slice(0, 40) : null,
        viewport: body.viewport ?? null,
        detail,
        owner_id: reporter.ownerId,
        user_agent: request.headers.get('user-agent')?.slice(0, 300) ?? null,
        crumbs,
      },
      fingerprint: `${kind}:${message.slice(0, 120)}`,
    })
    return NextResponse.json({ ok: true, id: result.id, deduped: result.deduped })
  } catch {
    // Observability must never fail the caller.
    return NextResponse.json({ ok: false })
  }
}
