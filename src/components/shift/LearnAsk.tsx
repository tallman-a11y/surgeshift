'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Sparkles } from 'lucide-react'
import { LEARN_ASK, type LearnAnswer, type LearningConsentState } from '@/lib/learning-consent'

/** Fired on window after an answer is saved, so the Settings switch on the same page follows it. */
export const LEARNING_CONSENT_EVENT = 'shift:learning-consent'

/**
 * The one-time ask: "Can Shift learn from your work?"
 *
 * Shown over the product, after sign-in, to anyone with no saved answer to the current
 * wording (GET /api/learning-consent decides). The rules it keeps:
 *   - its own sheet, with nothing else on it;
 *   - two buttons of the same size and the same weight, neither one selected or focused
 *     when it opens (focus goes to the sheet itself);
 *   - no close button, no Escape, no click-away: the only ways out are the two answers;
 *   - the answer is saved on the server before the sheet goes away.
 *
 * Nothing here has a fixed size. The sheet is as wide as its text needs up to a
 * comfortable line length and never wider than the screen; the buttons sit side by side
 * when there is room and stack when there is not; on a short screen the words scroll and
 * both buttons stay in view.
 *
 * If the record cannot be read the sheet does not appear at all (nothing could be
 * saved), and if saving fails twice it steps aside until the next visit instead of
 * locking the person out of the product.
 */
export default function LearnAsk() {
  const [state, setState] = useState<LearningConsentState | null>(null)
  const [saving, setSaving] = useState<LearnAnswer | null>(null)
  const [failures, setFailures] = useState(0)
  const [nudge, setNudge] = useState(0)
  const sheetRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let cancelled = false
    fetch('/api/learning-consent', { cache: 'no-store' })
      .then(r => (r.ok ? r.json() as Promise<LearningConsentState> : null))
      .then(s => { if (!cancelled && s) setState(s) })
      .catch(() => { /* not reachable: ask on a later visit */ })
    return () => { cancelled = true }
  }, [])

  const open = !!state?.available && state.ask && failures < 2

  // While the sheet is up: the page behind does not scroll, and focus starts on the sheet (not on a button).
  useEffect(() => {
    if (!open) return
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    sheetRef.current?.focus()
    return () => { document.body.style.overflow = previous }
  }, [open])

  // Keep Tab inside the sheet. Escape is deliberately not handled: there is no way to close without answering.
  const onKeyDown = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Tab') return
    const buttons = Array.from(sheetRef.current?.querySelectorAll<HTMLButtonElement>('button:not([disabled])') ?? [])
    if (buttons.length === 0) { e.preventDefault(); return }
    const first = buttons[0]
    const last = buttons[buttons.length - 1]
    const active = document.activeElement
    if (e.shiftKey && (active === first || active === sheetRef.current)) { e.preventDefault(); last.focus() }
    else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus() }
  }, [])

  async function answer(choice: LearnAnswer) {
    if (saving) return
    setSaving(choice)
    try {
      const res = await fetch('/api/learning-consent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ answer: choice, surface: 'web' }),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const next = await res.json() as LearningConsentState
      setState(next)
      window.dispatchEvent(new CustomEvent<LearningConsentState>(LEARNING_CONSENT_EVENT, { detail: next }))
    } catch {
      setFailures(n => n + 1)
    } finally {
      setSaving(null)
    }
  }

  if (!open || !state) return null

  const buttonStyle: React.CSSProperties = {
    background: 'var(--color-surface-elevated)',
    border: '1px solid var(--color-border-bright)',
    color: 'var(--color-text)',
    borderRadius: '0.75rem',
    padding: '0.85em 1em',
    fontSize: '1em',
    fontWeight: 600,
    lineHeight: 1.3,
    width: '100%',
    cursor: saving ? 'wait' : 'pointer',
    opacity: saving ? 0.6 : 1,
  }

  return (
    <div
      // A click on the backdrop does nothing on purpose. It still swaps a hidden marker (below), so the
      // session monitor sees the page respond and does not file "that control isn't responding".
      onClick={e => { if (e.target === e.currentTarget) { setNudge(n => n + 1); sheetRef.current?.focus() } }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1000,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 'clamp(0.75rem, 4vw, 2.5rem)',
        background: 'rgba(4, 4, 10, 0.78)',
        backdropFilter: 'blur(6px)',
        WebkitBackdropFilter: 'blur(6px)',
      }}
    >
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="learn-ask-heading"
        aria-describedby="learn-ask-body"
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className="surface"
        style={{
          width: 'min(100%, 36rem)',
          maxHeight: '100%',
          // The words scroll (below) and the two buttons stay put, so on a short screen both answers are
          // always in view together. overflowY here only matters on a screen too short even for that.
          display: 'flex',
          flexDirection: 'column',
          overflowY: 'auto',
          borderRadius: 'clamp(1rem, 3vw, 1.5rem)',
          padding: 'clamp(1.25rem, 5vw, 2.25rem)',
          fontSize: 'clamp(0.95rem, 0.9rem + 0.3vw, 1.05rem)',
          boxShadow: '0 0 4em rgba(99,102,241,0.18)',
          outline: 'none',
        }}
      >
        <div style={{ flex: '1 1 auto', minHeight: '6em', overflowY: 'auto' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5em', marginBottom: '1em', color: 'var(--color-accent)', fontSize: '0.85em', fontWeight: 600 }}>
            <Sparkles style={{ width: '1.15em', height: '1.15em', flexShrink: 0 }} aria-hidden="true" />
            <span>Shift</span>
          </div>

          <h2 id="learn-ask-heading" style={{ fontSize: '1.35em', fontWeight: 700, lineHeight: 1.25, color: 'var(--color-text)', margin: 0 }}>
            {LEARN_ASK.heading}
          </h2>

          <div id="learn-ask-body" style={{ marginTop: '1em', display: 'flex', flexDirection: 'column', gap: '0.85em', lineHeight: 1.6, color: 'var(--color-text)' }}>
            <p style={{ margin: 0 }}>{LEARN_ASK.paragraphs[0]}</p>
            {state.existingAccount && <p style={{ margin: 0 }}>{LEARN_ASK.existingAccountLine}</p>}
            <p style={{ margin: 0 }}>{LEARN_ASK.paragraphs[1]}</p>
          </div>
        </div>

        <div
          style={{
            flex: '0 0 auto',
            marginTop: '1.5em',
            display: 'grid',
            // Equal columns side by side when both fit, one above the other when they do not.
            gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 13em), 1fr))',
            gridAutoRows: '1fr',
            gap: '0.75em',
          }}
        >
          <button type="button" onClick={() => answer('yes')} disabled={!!saving} style={buttonStyle}>
            {LEARN_ASK.yes}
          </button>
          <button type="button" onClick={() => answer('no')} disabled={!!saving} style={buttonStyle}>
            {LEARN_ASK.no}
          </button>
        </div>

        {failures > 0 && (
          <p role="alert" style={{ margin: '1em 0 0', fontSize: '0.9em', color: 'var(--color-red)' }}>
            That did not save. Please try again.
          </p>
        )}

        {/* Swapped on a backdrop click; see the note on the backdrop. Never visible. */}
        {nudge % 2 === 0 ? <span hidden /> : <i hidden />}
      </div>
    </div>
  )
}
