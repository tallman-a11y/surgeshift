'use client'

import { useState } from 'react'
import { Trash2 } from 'lucide-react'
import { DELETE_CONFIRM_WORD } from '@/lib/account-delete-confirm'

/**
 * Settings → Delete account. Two steps: open the panel, then type the word.
 * The server (POST /api/account/delete) decides who is deleted from the session; this
 * sends only the typed word. What is removed is in src/lib/account-delete.ts, and the
 * words here must keep matching it.
 */
export default function DeleteAccount({ isOwner, ownerName }: { isOwner: boolean; ownerName: string }) {
  const [open, setOpen] = useState(false)
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const ready = typed.trim() === DELETE_CONFIRM_WORD

  async function remove() {
    if (!ready || busy) return
    setBusy(true)
    setError('')
    try {
      const res = await fetch('/api/account/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: DELETE_CONFIRM_WORD }),
      })
      const data = await res.json().catch(() => ({})) as { ok?: boolean; error?: string }
      if (!res.ok || !data.ok) {
        setError(data.error ?? 'That did not work. Nothing was deleted. Please try again.')
        setBusy(false)
        return
      }
      // The account is gone: leave the app for the public page.
      window.location.assign('/')
    } catch {
      setError('That did not go through. Check your connection and try again.')
      setBusy(false)
    }
  }

  return (
    <div className="surface-elevated rounded-2xl p-6">
      <div className="flex items-center gap-3 mb-3">
        <div className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0" style={{ background: 'rgba(239,68,68,0.1)' }}>
          <Trash2 size={16} style={{ color: '#f87171' }} />
        </div>
        <h2 className="font-semibold" style={{ color: 'var(--color-text)' }}>Delete account</h2>
      </div>

      {isOwner ? (
        <div className="space-y-2 text-sm leading-relaxed" style={{ color: 'var(--color-text-muted)' }}>
          <p>This deletes your SurgeShift account and everything in it:</p>
          <ul className="list-disc pl-5 space-y-1">
            <li>your brands, drafts, posts and results</li>
            <li>your outreach prospects and the record of the emails sent to them</li>
            <li>your connected Reddit, YouTube and Gmail accounts. SurgeShift also asks Reddit and Google to cancel its access.</li>
            <li>Shift&apos;s memory of your chats, your learning records and your Help Shift learn answer</li>
            <li>your sign-in</li>
          </ul>
          <p>One thing is kept: the do-not-email list, so an address that unsubscribed or bounced is never emailed again.</p>
          <p>If other people sign in to your workspace, their access has to be removed first.</p>
        </div>
      ) : (
        <div className="space-y-2 text-sm leading-relaxed" style={{ color: 'var(--color-text-muted)' }}>
          <p>
            This deletes your own sign-in, Shift&apos;s memory of your chats, your learning records and your Help Shift
            learn answer.
          </p>
          <p>{ownerName}&apos;s workspace stays as it is: the brands, drafts and results belong to it, not to you.</p>
        </div>
      )}
      <p className="mt-2 text-sm font-medium" style={{ color: 'var(--color-text)' }}>This cannot be undone.</p>

      {!open ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="mt-4 text-xs px-3 py-1.5 rounded-lg transition-all"
          style={{ color: '#f87171', border: '1px solid rgba(239,68,68,0.35)' }}
        >
          Delete my account
        </button>
      ) : (
        <div className="mt-4 rounded-xl p-4 space-y-3" style={{ border: '1px solid rgba(239,68,68,0.35)', background: 'rgba(239,68,68,0.05)' }}>
          <label htmlFor="delete-account-confirm" className="block text-sm" style={{ color: 'var(--color-text)' }}>
            Type <strong>{DELETE_CONFIRM_WORD}</strong> to confirm.
          </label>
          <input
            id="delete-account-confirm"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            disabled={busy}
            className="w-full rounded-lg px-3 py-2 text-sm"
            style={{ background: 'var(--color-background)', color: 'var(--color-text)', border: '1px solid var(--color-border)' }}
          />
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={remove}
              disabled={!ready || busy}
              className="text-xs px-3 py-1.5 rounded-lg font-semibold transition-all"
              style={{ background: '#dc2626', color: '#fff', opacity: !ready || busy ? 0.5 : 1, cursor: !ready ? 'not-allowed' : busy ? 'wait' : 'pointer' }}
            >
              {busy ? 'Deleting…' : 'Delete my account for good'}
            </button>
            <button
              type="button"
              onClick={() => { setOpen(false); setTyped(''); setError('') }}
              disabled={busy}
              className="text-xs px-3 py-1.5 rounded-lg transition-all"
              style={{ color: 'var(--color-text-muted)', border: '1px solid var(--color-border)' }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {error && <p role="alert" className="mt-3 text-sm leading-relaxed" style={{ color: '#f87171' }}>{error}</p>}
    </div>
  )
}
