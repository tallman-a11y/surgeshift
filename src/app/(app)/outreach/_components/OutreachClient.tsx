'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Mail, Check, X, Loader2, ChevronDown, ChevronUp, ExternalLink, AlertTriangle, CircleCheck } from 'lucide-react'
import { timeAgo } from '@/lib/utils'

export type OutreachSetup = {
  id: string
  name: string
  sender_name: string | null
  sender_email: string | null
  mailing_address: string | null
  outreach_daily_new: number
  outreach_video_url: string | null
}

export type DraftCard = {
  id: string
  company: string
  contact_name: string | null
  email: string
  website: string | null
  city: string | null
  state: string | null
  fit_score: number | null
  fit_reason: string | null
  created_at: string
  messages: Array<{ step: number; subject: string | null; body: string }>
}

export type FlightRow = {
  id: string
  company: string
  email: string | null
  city: string | null
  state: string | null
  status: string
  step: number
  next_send_at: string | null
  replied_at: string | null
  updated_at: string
}

const STATUS_LABEL: Record<string, string> = {
  approved: 'Queued',
  active: 'In sequence',
  replied: 'Replied',
  finished: 'All 3 sent',
  unsubscribed: 'Unsubscribed',
  bounced: 'Bounced',
  failed: 'Failed',
}

function whenLabel(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
}

export default function OutreachClient({
  brand, gmailAccount, gmailError, sendAs, missing, counts, drafts, flight, notice, isOwner = true,
}: {
  brand: OutreachSetup | null
  gmailAccount: string | null
  gmailError: string | null
  sendAs: string[]
  missing: string[]
  counts: Record<string, number>
  drafts: DraftCard[]
  flight: FlightRow[]
  notice: string | null
  /** Members approve drafts; only the owner connects the mailbox. */
  isOwner?: boolean
}) {
  const router = useRouter()
  const [form, setForm] = useState({
    sender_name: brand?.sender_name ?? '',
    sender_email: brand?.sender_email ?? '',
    mailing_address: brand?.mailing_address ?? '',
    outreach_daily_new: brand?.outreach_daily_new ?? 3,
    outreach_video_url: brand?.outreach_video_url ?? '',
  })
  const [saving, setSaving] = useState(false)
  const [saveMsg, setSaveMsg] = useState<string | null>(null)
  const [bulk, setBulk] = useState(false)

  if (!brand) {
    return (
      <div className="max-w-3xl mx-auto px-4 md:px-8 py-8">
        <h1 className="text-xl font-bold mb-2" style={{ color: 'var(--color-text)' }}>Outreach</h1>
        <p className="text-sm" style={{ color: 'var(--color-text-muted)' }}>No brand has an outbound list set up.</p>
      </div>
    )
  }

  async function saveSettings() {
    setSaving(true)
    setSaveMsg(null)
    const res = await fetch('/api/outreach/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ brandId: brand!.id, ...form, outreach_daily_new: Number(form.outreach_daily_new) }),
    })
    const data = await res.json().catch(() => ({})) as { error?: string }
    setSaving(false)
    setSaveMsg(res.ok ? 'Saved' : data.error ?? 'Could not save')
    if (res.ok) router.refresh()
  }

  async function approveAll() {
    if (!confirm(`Approve all ${drafts.length} drafts? Each still goes out one at a time, ${brand!.outreach_daily_new} new a weekday.`)) return
    setBulk(true)
    for (const d of drafts) {
      await fetch(`/api/outreach/prospects/${d.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'approve' }),
      })
    }
    setBulk(false)
    router.refresh()
  }

  const sendingOn = missing.length === 0
  const inSequence = (counts.active ?? 0) + (counts.approved ?? 0)

  return (
    <div className="max-w-3xl mx-auto px-4 md:px-8 py-8">
      <div className="flex items-center gap-2.5 mb-1">
        <Mail size={18} style={{ color: 'var(--color-accent)' }} />
        <h1 className="text-xl font-bold" style={{ color: 'var(--color-text)' }}>Outreach · {brand.name}</h1>
      </div>
      <p className="text-sm mb-6" style={{ color: 'var(--color-text-muted)' }}>
        Small property managers nationwide, found through their public business listings and websites. Each gets three short emails from you over a week — nothing goes out until you approve it, and anyone who replies or unsubscribes is never emailed again.
      </p>

      {notice && (
        <div className="mb-5 px-4 py-3 rounded-xl text-sm" style={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)', color: 'var(--color-text)' }}>
          {notice}
        </div>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-8">
        {[
          ['Waiting for your OK', counts.drafted ?? 0],
          ['Queued or in sequence', inSequence],
          ['Replied', counts.replied ?? 0],
          ['Unsubscribed or bounced', (counts.unsubscribed ?? 0) + (counts.bounced ?? 0)],
        ].map(([label, n]) => (
          <div key={label as string} className="surface-elevated rounded-xl p-3.5">
            <div className="text-xl font-bold tabular-nums" style={{ color: 'var(--color-text)' }}>{n}</div>
            <div className="text-[11px] mt-0.5" style={{ color: 'var(--color-text-muted)' }}>{label}</div>
          </div>
        ))}
      </div>

      {/* Setup — what sending still needs, and the settings themselves */}
      <section className="surface-elevated rounded-2xl p-5 mb-8">
        <div className="flex items-center gap-2 mb-3">
          {sendingOn
            ? <CircleCheck size={16} style={{ color: 'var(--color-green)' }} />
            : <AlertTriangle size={16} style={{ color: '#eab308' }} />}
          <h2 className="text-sm font-semibold" style={{ color: 'var(--color-text)' }}>
            {sendingOn ? `Sending is on — up to ${brand.outreach_daily_new} new a weekday, plus follow-ups` : 'Sending is off until these are done'}
          </h2>
        </div>
        {!sendingOn && (
          <ul className="text-sm mb-4 flex flex-col gap-1" style={{ color: 'var(--color-text-muted)' }}>
            {missing.map(m => <li key={m}>• {m}</li>)}
          </ul>
        )}

        <div className="flex items-center gap-3 flex-wrap mb-4 text-sm">
          {gmailAccount && !gmailError ? (
            <span style={{ color: 'var(--color-text-muted)' }}>Mailbox: <span style={{ color: 'var(--color-text)' }}>{gmailAccount}</span></span>
          ) : gmailError ? (
            <span style={{ color: '#f87171' }}>{gmailError}</span>
          ) : (
            <span style={{ color: 'var(--color-text-muted)' }}>No mailbox connected.</span>
          )}
          {isOwner && <a href="/api/auth/gmail" className="btn-ghost text-xs py-1.5 px-3">{gmailAccount ? 'Reconnect Gmail' : 'Connect Gmail'}</a>}
        </div>

        <div className="grid sm:grid-cols-2 gap-3">
          <label className="text-xs flex flex-col gap-1" style={{ color: 'var(--color-text-muted)' }}>
            Your name on the email
            <input value={form.sender_name} onChange={e => setForm({ ...form, sender_name: e.target.value })} placeholder="Tyler Allman" />
          </label>
          <label className="text-xs flex flex-col gap-1" style={{ color: 'var(--color-text-muted)' }}>
            Sends from
            {sendAs.length > 0 ? (
              <select value={form.sender_email} onChange={e => setForm({ ...form, sender_email: e.target.value })}>
                <option value="">Choose an address</option>
                {sendAs.map(a => <option key={a} value={a}>{a}</option>)}
              </select>
            ) : (
              <input value={form.sender_email} disabled placeholder="Connect Gmail first" />
            )}
          </label>
          <label className="text-xs flex flex-col gap-1 sm:col-span-2" style={{ color: 'var(--color-text-muted)' }}>
            Mailing address for the footer (US law requires a real postal address; a PO box or virtual mailbox works)
            <input value={form.mailing_address} onChange={e => setForm({ ...form, mailing_address: e.target.value })} placeholder="Street or PO box, City, ST ZIP" />
          </label>
          <label className="text-xs flex flex-col gap-1" style={{ color: 'var(--color-text-muted)' }}>
            New people per weekday
            <input type="number" min={0} max={20} value={form.outreach_daily_new} onChange={e => setForm({ ...form, outreach_daily_new: Number(e.target.value) })} />
          </label>
          <label className="text-xs flex flex-col gap-1" style={{ color: 'var(--color-text-muted)' }}>
            Walkthrough video link (email 2; the demo until you add it)
            <input value={form.outreach_video_url} onChange={e => setForm({ ...form, outreach_video_url: e.target.value })} placeholder="https://www.loom.com/share/…" />
          </label>
        </div>
        <div className="flex items-center gap-3 mt-4">
          <button type="button" onClick={saveSettings} disabled={saving} className="btn-accent text-xs py-1.5 px-4">
            {saving ? 'Saving…' : 'Save'}
          </button>
          {saveMsg && <span className="text-xs" style={{ color: 'var(--color-text-muted)' }}>{saveMsg}</span>}
        </div>
      </section>

      {/* Drafts waiting for approval */}
      <section className="mb-10">
        <div className="flex items-baseline justify-between mb-3">
          <h2 className="text-sm font-semibold" style={{ color: 'var(--color-text)' }}>Waiting for your OK</h2>
          {drafts.length > 1 && (
            <button type="button" onClick={approveAll} disabled={bulk} className="text-xs" style={{ color: 'var(--color-accent)' }}>
              {bulk ? 'Approving…' : `Approve all ${drafts.length}`}
            </button>
          )}
        </div>
        {drafts.length === 0 ? (
          <p className="text-sm" style={{ color: 'var(--color-text-dim)' }}>Nothing waiting. New people are found and drafted every morning.</p>
        ) : (
          <div className="flex flex-col gap-4">
            {drafts.map(d => <DraftItem key={d.id} d={d} onDone={() => router.refresh()} />)}
          </div>
        )}
      </section>

      {/* In flight */}
      {flight.length > 0 && (
        <section>
          <h2 className="text-sm font-semibold mb-3" style={{ color: 'var(--color-text)' }}>Sent and replies</h2>
          <div className="surface-elevated rounded-2xl overflow-x-auto">
            <table className="w-full text-xs">
              <tbody>
                {flight.map(f => (
                  <tr key={f.id} className="border-b last:border-b-0" style={{ borderColor: 'var(--color-border)' }}>
                    <td className="px-4 py-2.5" style={{ color: 'var(--color-text)' }}>
                      {f.company}
                      <div style={{ color: 'var(--color-text-dim)' }}>{[f.city, f.state].filter(Boolean).join(', ')}</div>
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap" style={{ color: f.status === 'replied' ? 'var(--color-green)' : 'var(--color-text-muted)' }}>
                      {STATUS_LABEL[f.status] ?? f.status}
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap tabular-nums" style={{ color: 'var(--color-text-dim)' }}>
                      {f.status === 'active' && f.next_send_at ? `${f.step} of 3 sent · next ${whenLabel(f.next_send_at)}`
                        : f.status === 'replied' && f.replied_at ? `after ${f.step} · ${timeAgo(f.replied_at)}`
                        : f.status === 'approved' ? 'goes out next'
                        : `${f.step} of 3 sent`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  )
}

function DraftItem({ d, onDone }: { d: DraftCard; onDone: () => void }) {
  const first = d.messages.find(m => m.step === 1)
  const [subject, setSubject] = useState(first?.subject ?? '')
  const [bodies, setBodies] = useState<Record<number, string>>(Object.fromEntries(d.messages.map(m => [m.step, m.body])))
  const [showFollowups, setShowFollowups] = useState(false)
  const [busy, setBusy] = useState<'approve' | 'skip' | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function act(action: 'approve' | 'skip') {
    setBusy(action)
    setError(null)
    const res = await fetch(`/api/outreach/prospects/${d.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action,
        ...(action === 'approve' ? { messages: d.messages.map(m => ({ step: m.step, subject: m.step === 1 ? subject : null, body: bodies[m.step] ?? m.body })) } : {}),
      }),
    })
    const data = await res.json().catch(() => ({})) as { error?: string }
    setBusy(null)
    if (!res.ok) setError(data.error ?? 'Something went wrong')
    else onDone()
  }

  return (
    <div className="surface-elevated rounded-2xl overflow-hidden">
      <div className="p-4 pb-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="text-sm font-semibold" style={{ color: 'var(--color-text)' }}>{d.company}</div>
            <div className="text-xs mt-0.5 flex items-center gap-2 flex-wrap" style={{ color: 'var(--color-text-muted)' }}>
              <span>{[d.city, d.state].filter(Boolean).join(', ')}</span>
              <span>· {d.email}</span>
              {d.website && (
                <a href={d.website} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1" style={{ color: 'var(--color-accent)' }}>
                  website <ExternalLink size={10} />
                </a>
              )}
            </div>
          </div>
          {d.fit_score != null && (
            <span className="text-xs font-semibold tabular-nums shrink-0 px-2 py-0.5 rounded-md" style={{ background: 'var(--color-surface)', color: 'var(--color-text)' }}>
              fit {d.fit_score}
            </span>
          )}
        </div>
        {d.fit_reason && <p className="text-[11px] mt-1.5 italic" style={{ color: 'var(--color-text-dim)' }}>{d.fit_reason}</p>}
      </div>

      <div className="px-4 pb-3 flex flex-col gap-2">
        <input value={subject} onChange={e => setSubject(e.target.value)} aria-label="Subject" className="text-sm font-medium" />
        <textarea value={bodies[1] ?? ''} onChange={e => setBodies({ ...bodies, 1: e.target.value })} rows={8} aria-label="First email" className="text-xs leading-relaxed" />
        <button type="button" onClick={() => setShowFollowups(!showFollowups)} className="text-xs flex items-center gap-1 self-start" style={{ color: 'var(--color-accent)' }}>
          {showFollowups ? <ChevronUp size={12} /> : <ChevronDown size={12} />} Follow-ups (day 3 and day 7, same thread)
        </button>
        {showFollowups && [2, 3].map(step => (
          <textarea key={step} value={bodies[step] ?? ''} onChange={e => setBodies({ ...bodies, [step]: e.target.value })} rows={4} aria-label={`Email ${step}`} className="text-xs leading-relaxed" />
        ))}
        <p className="text-[11px]" style={{ color: 'var(--color-text-dim)' }}>Your name, mailing address and an unsubscribe link are added under each email when it’s sent.</p>
      </div>

      {error && <div className="mx-4 mb-3 text-xs" style={{ color: '#f87171' }}>{error}</div>}

      <div className="flex items-center gap-2 px-4 py-3 border-t" style={{ borderColor: 'var(--color-border)', background: 'var(--color-surface)' }}>
        <div className="flex-1" />
        <button type="button" onClick={() => act('skip')} disabled={!!busy} className="text-xs px-3 py-1.5 rounded-lg flex items-center gap-1.5" style={{ color: 'var(--color-text-muted)', border: '1px solid var(--color-border)' }}>
          {busy === 'skip' ? <Loader2 size={11} className="animate-spin" /> : <X size={11} />} Skip
        </button>
        <button type="button" onClick={() => act('approve')} disabled={!!busy} className="text-xs px-3 py-1.5 rounded-lg font-semibold flex items-center gap-1.5" style={{ background: 'rgba(34,197,94,0.1)', color: 'var(--color-green)', border: '1px solid rgba(34,197,94,0.25)' }}>
          {busy === 'approve' ? <Loader2 size={11} className="animate-spin" /> : <Check size={11} />} Approve
        </button>
      </div>
    </div>
  )
}
