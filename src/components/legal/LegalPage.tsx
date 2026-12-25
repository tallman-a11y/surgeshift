import type { ReactNode } from 'react'
import Link from 'next/link'
import { PRODUCT, formatLegalDate } from '@/lib/learning-consent'

/**
 * Shared frame for /privacy and /terms: a way back, the title, the date the text last
 * changed (TERMS_VERSION), then plain prose. Both pages are public (see
 * lib/supabase/middleware.ts) because the sign-in screen links to them.
 */
export default function LegalPage({ title, intro, other, children }: {
  title: string
  intro: ReactNode
  /** The sister page, linked under the title. */
  other: { href: string; label: string }
  children: ReactNode
}) {
  return (
    <div className="min-h-screen" style={{ background: 'var(--color-background)', color: 'var(--color-text)' }}>
      <div className="max-w-3xl mx-auto px-6 py-16">
        <Link href="/" className="text-sm" style={{ color: 'var(--color-accent)' }}>← {PRODUCT}</Link>
        <h1 className="text-3xl font-bold mt-6 mb-2" style={{ color: 'var(--color-text)' }}>{title}</h1>
        <p className="text-sm mb-6" style={{ color: 'var(--color-text-muted)' }}>
          Last updated: {formatLegalDate()} · <Link href={other.href} style={{ color: 'var(--color-accent)' }}>{other.label}</Link>
        </p>
        <div className="legal-prose">
          <div className="legal-intro">{intro}</div>
          {children}
        </div>
      </div>
      {/* Scoped prose styling, so globals.css stays as it is. */}
      <style>{`
        .legal-prose { font-size: 0.95rem; line-height: 1.7; color: #a8b3c7; }
        .legal-prose .legal-intro { margin-bottom: 2rem; }
        .legal-prose section { margin-top: 2.25rem; scroll-margin-top: 1.5rem; }
        .legal-prose h2 { font-size: 1.15rem; font-weight: 700; color: var(--color-text); margin: 0 0 0.6rem; }
        .legal-prose h3 { font-size: 0.98rem; font-weight: 600; color: var(--color-text); margin: 1.25rem 0 0.4rem; }
        .legal-prose p { margin: 0.6rem 0; }
        .legal-prose ul { margin: 0.6rem 0 0.6rem 1.25rem; padding: 0; list-style: disc; }
        .legal-prose li { margin: 0.35rem 0; }
        .legal-prose strong { color: var(--color-text); font-weight: 600; }
        .legal-prose a { color: var(--color-accent); text-decoration: none; }
        .legal-prose a:hover { text-decoration: underline; }
        .legal-prose code { font-size: 0.85em; word-break: break-all; color: var(--color-text); }
      `}</style>
    </div>
  )
}
