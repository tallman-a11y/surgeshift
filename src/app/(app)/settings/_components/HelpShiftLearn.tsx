'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Sparkles } from 'lucide-react'
import { LEARN_SWITCH, type LearningConsentState } from '@/lib/learning-consent'
import { LEARNING_CONSENT_EVENT } from '@/components/shift/LearnAsk'

/**
 * Settings → "Help Shift learn": the switch for the answer the one-time ask records.
 *
 * Off when there is no answer or the answer is no. Turning it on records a yes
 * (POST /api/learning-consent, surface 'settings'); turning it off records a withdrawal
 * (DELETE). The switch shows what the server saved, never what was merely tapped: it
 * moves only after the write comes back.
 */
export default function HelpShiftLearn() {
  const [state, setState] = useState<LearningConsentState | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    fetch('/api/learning-consent', { cache: 'no-store' })
      .then(r => (r.ok ? r.json() as Promise<LearningConsentState> : null))
      .then(s => { if (!cancelled) { setState(s); setLoaded(true) } })
      .catch(() => { if (!cancelled) setLoaded(true) })
    // The one-time ask may be answered while this page is open behind it.
    const onAnswered = (e: Event) => setState((e as CustomEvent<LearningConsentState>).detail)
    window.addEventListener(LEARNING_CONSENT_EVENT, onAnswered)
    return () => { cancelled = true; window.removeEventListener(LEARNING_CONSENT_EVENT, onAnswered) }
  }, [])

  const available = !!state?.available
  const on = !!state?.on

  async function toggle() {
    if (!available || saving) return
    setSaving(true)
    setError('')
    try {
      const res = on
        ? await fetch('/api/learning-consent', { method: 'DELETE' })
        : await fetch('/api/learning-consent', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ answer: 'yes', surface: 'settings' }),
          })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      setState(await res.json() as LearningConsentState)
    } catch {
      setError('That did not save. Please try again.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="surface-elevated rounded-2xl p-6">
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-[var(--color-accent)]/10 flex items-center justify-center shrink-0">
            <Sparkles size={16} style={{ color: 'var(--color-accent)' }} />
          </div>
          <h2 id="help-shift-learn-title" className="font-semibold" style={{ color: 'var(--color-text)' }}>{LEARN_SWITCH.title}</h2>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-labelledby="help-shift-learn-title"
          aria-describedby="help-shift-learn-text"
          onClick={toggle}
          disabled={!available || saving}
          className="shrink-0 rounded-full transition-all"
          style={{
            width: '2.75rem',
            padding: '0.15rem',
            display: 'flex',
            justifyContent: on ? 'flex-end' : 'flex-start',
            background: on ? 'var(--color-accent)' : 'var(--color-border-bright)',
            border: '1px solid var(--color-border-bright)',
            opacity: !available || saving ? 0.5 : 1,
            cursor: !available ? 'not-allowed' : saving ? 'wait' : 'pointer',
          }}
        >
          <span aria-hidden="true" className="block rounded-full" style={{ width: '1.15rem', height: '1.15rem', background: 'white' }} />
        </button>
      </div>

      <div id="help-shift-learn-text" className="mt-4 space-y-1.5 text-sm leading-relaxed">
        <p style={{ color: on ? 'var(--color-text)' : 'var(--color-text-muted)' }}>{LEARN_SWITCH.on}</p>
        <p style={{ color: on ? 'var(--color-text-muted)' : 'var(--color-text)' }}>{LEARN_SWITCH.off}</p>
      </div>

      <p className="mt-3 text-xs" style={{ color: 'var(--color-text-muted)' }}>
        {loaded && !available
          ? 'This setting is not available right now. Nothing of yours is being used for training.'
          : <>{loaded ? `It is ${on ? 'on' : 'off'} now. ` : ''}Details are in the <Link href="/privacy#how-shift-learns" style={{ color: 'var(--color-accent)' }}>Privacy Policy</Link>.</>}
      </p>

      {error && <p role="alert" className="mt-2 text-xs" style={{ color: 'var(--color-red)' }}>{error}</p>}
    </div>
  )
}
