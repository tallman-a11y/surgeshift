import { NextRequest } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { catalog, runAction, runUndo } from '@/lib/command-center/catalog'
import { ActError, centralDay, isActKey, sessionFor, type Ctx, type Persona } from '@/lib/command-center/kit'
import { listPersonas, resolvePersona, setupTester } from '@/lib/command-center/personas'

// Shift Command's act door into SurgeShift (allshiftai.com/dev). Server-to-server only: the
// caller holds COMMAND_CENTER_ACT_TOKEN (a Vercel sensitive var on both sides); any other caller
// gets a bare 404. Ops (POST JSON):
//   { op: "catalog" }                              → the typed action list
//   { op: "personas" }                             → owner + tester, and whether each is ready
//   { op: "persona.setup" }                        → create the test account + paused test brand
//   { op: "run", action, input, as, confirmed? }   → read table | write result | confirm preview
//   { op: "undo", undo: { kind, input }, as }      → put a write back
// `as` is "owner" (Tyler) or "tester"; the account behind each is fixed server-side, and every
// action runs on a real session signed in as that account, under SurgeShift's own RLS.
// Shift Command keeps the action log (who / what / when / before / after / undo).

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const notFound = () => new Response('Not Found', { status: 404 })

function authorized(req: NextRequest): boolean {
  // Vercel's protection proxy can strip Authorization, so the key may come in its own header.
  const sent = req.headers.get('x-command-center-key') ?? req.headers.get('authorization')
  return isActKey(sent, process.env.COMMAND_CENTER_ACT_TOKEN)
}

const who = (p: Persona) => ({ key: p.key, label: p.label, email: p.email, test: p.test })

export async function GET(req: NextRequest) {
  if (!authorized(req)) return notFound()
  return Response.json(catalog())
}

export async function POST(req: NextRequest) {
  if (!authorized(req)) return notFound()
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object') return Response.json({ ok: false, error: 'Send JSON.' }, { status: 400 })

  const as = body.as === undefined || body.as === 'owner' ? 'owner' : body.as === 'tester' ? 'tester' : null
  const admin = createServiceClient()
  const ctxFor = async (key: 'owner' | 'tester'): Promise<Ctx> => {
    const persona = await resolvePersona(key, admin)
    return { persona, db: await sessionFor(admin, persona.email), admin, today: centralDay() }
  }

  try {
    switch (body.op) {
      case 'catalog':
        return Response.json(catalog())
      case 'personas':
        return Response.json({ personas: await listPersonas(admin) })
      case 'persona.setup': {
        const r = await setupTester(admin)
        return Response.json({ ok: true, created: r.created, seeded: r.seeded, as: who(r.persona) })
      }
      case 'run': {
        if (!as) return Response.json({ ok: false, error: 'as must be owner or tester.' }, { status: 400 })
        const ctx = await ctxFor(as)
        const result = await runAction(ctx, String(body.action ?? ''), body.input, body.confirmed === true)
        return Response.json({ ok: true, as: who(ctx.persona), result })
      }
      case 'undo': {
        if (!as) return Response.json({ ok: false, error: 'as must be owner or tester.' }, { status: 400 })
        const ctx = await ctxFor(as)
        const r = await runUndo(ctx, (body.undo ?? {}) as { kind?: unknown; input?: unknown })
        return Response.json({ ok: true, as: who(ctx.persona), ...r })
      }
      default:
        return Response.json({ ok: false, error: 'Unknown op.' }, { status: 400 })
    }
  } catch (e) {
    if (e instanceof ActError) return Response.json({ ok: false, error: e.message }, { status: e.status })
    console.error('[command-center/act]', e instanceof Error ? e.message : String(e))
    return Response.json({ ok: false, error: 'SurgeShift hit an error running that.' }, { status: 500 })
  }
}
