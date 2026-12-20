import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { attributionSecrets, secretMatches } from '@/lib/attribution-secret'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * A tracked visitor became a user.
 *
 * /api/attribution/visit counts clicks; this counts what the growth plan is
 * measured on — signups per post and per email. Unlike the visit beacon it is
 * server-to-server: each destination (RealShift, WeldShift, ShapeShift) reports it
 * from its own backend with its own secret, so a browser can't inflate the numbers.
 *
 *   POST { ref, event: 'signup' | 'paid', externalId }
 *   header x-attribution-secret: <that destination's secret>
 *
 * Accepted secrets: ATTRIBUTION_SECRET (RealShift) + ATTRIBUTION_SECRET_<PRODUCT>
 * (lib/attribution-secret.ts). externalId is the destination's own user id; with
 * (ref, event) it makes the report idempotent, so a retry never counts twice.
 */

function secretOk(given: string | null): boolean {
  return secretMatches(given, attributionSecrets())
}

export async function POST(req: NextRequest) {
  if (!secretOk(req.headers.get('x-attribution-secret'))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  let body: { ref?: string; event?: string; externalId?: string }
  try {
    body = await req.json() as typeof body
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const code = body.ref?.trim()
  const event = body.event === 'paid' ? 'paid' : body.event === 'signup' ? 'signup' : null
  const externalId = body.externalId?.trim()
  if (!code || code.length > 64 || !event || !externalId || externalId.length > 100) {
    return NextResponse.json({ error: 'ref, event and externalId required' }, { status: 400 })
  }

  const supabase = createServiceClient()
  const { data: link } = await supabase.from('tracked_links').select('id').eq('code', code).maybeSingle()

  const { error } = await supabase.from('link_conversions').upsert({
    link_id: (link as { id: string } | null)?.id ?? null,
    code,
    event,
    external_id: externalId,
  }, { onConflict: 'code,event,external_id', ignoreDuplicates: true })

  if (error) {
    console.error('[attribution] conversion insert failed:', error.message)
    return NextResponse.json({ error: 'Could not record' }, { status: 500 })
  }
  return NextResponse.json({ ok: true, known: !!link })
}
