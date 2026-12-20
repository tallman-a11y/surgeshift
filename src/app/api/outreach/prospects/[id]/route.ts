import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { getWorkspace, actorName } from '@/lib/workspace'

export const dynamic = 'force-dynamic'

/**
 * The workspace's call on one drafted person (Tyler, or a member of his workspace): approve (it joins the send queue), skip,
 * or edit a draft first. The prospect is read with his own session — RLS proves
 * it's his — and written with the service client (outreach tables are
 * service-role for writes, like every system table here).
 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const supabase = await createClient()
  const ws = await getWorkspace(supabase)
  if (!ws) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { data: p } = await supabase.from('outreach_prospects').select('id, status').eq('id', id).maybeSingle()
  if (!p) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const body = await req.json().catch(() => ({})) as {
    action?: 'approve' | 'skip' | 'edit'
    reason?: string
    messages?: Array<{ step: number; subject?: string | null; body: string }>
  }
  const admin = createServiceClient()
  const now = new Date().toISOString()

  // Edits ride along with approve too ("fix one line, then approve").
  if (body.messages?.length) {
    if (!['drafted', 'approved'].includes(p.status as string)) {
      return NextResponse.json({ error: 'Already sent — drafts can no longer change' }, { status: 409 })
    }
    for (const m of body.messages) {
      if (![1, 2, 3].includes(m.step) || !m.body?.trim()) continue
      await admin.from('outreach_messages')
        .update({ body: m.body.trim().slice(0, 4000), ...(m.step === 1 ? { subject: (m.subject ?? '').trim().slice(0, 140) || null } : {}) })
        .eq('prospect_id', id).eq('step', m.step).eq('status', 'draft')
    }
  }

  if (body.action === 'approve') {
    if (p.status !== 'drafted') return NextResponse.json({ error: `Can't approve — it's ${p.status}` }, { status: 409 })
    await admin.from('outreach_prospects').update({ status: 'approved', approved_at: now, approved_by: ws.user.id, updated_at: now }).eq('id', id)
  } else if (body.action === 'skip') {
    if (!['drafted', 'approved'].includes(p.status as string)) return NextResponse.json({ error: `Can't skip — it's ${p.status}` }, { status: 409 })
    await admin.from('outreach_prospects').update({ status: 'skipped', skip_reason: body.reason?.slice(0, 300) ?? (ws.isOwner ? 'skipped by Tyler' : `skipped by ${actorName(ws)}`), updated_at: now }).eq('id', id)
    await admin.from('outreach_messages').update({ status: 'cancelled' }).eq('prospect_id', id).eq('status', 'draft')
  }

  return NextResponse.json({ ok: true })
}
