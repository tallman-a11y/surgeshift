import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

export function scoreColor(score: number): string {
  if (score >= 80) return 'score-high'
  if (score >= 60) return 'score-mid'
  return 'score-low'
}

export function scoreBg(score: number): string {
  if (score >= 80) return 'rgba(34,197,94,0.1)'
  if (score >= 60) return 'rgba(245,158,11,0.1)'
  return 'rgba(100,116,139,0.1)'
}

export function scoreBorder(score: number): string {
  if (score >= 80) return 'rgba(34,197,94,0.3)'
  if (score >= 60) return 'rgba(245,158,11,0.3)'
  return 'rgba(100,116,139,0.3)'
}

export function timeAgo(date: string): string {
  const d = new Date(date)
  const seconds = Math.floor((Date.now() - d.getTime()) / 1000)
  if (seconds < 60) return 'just now'
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`
  return `${Math.floor(seconds / 86400)}d ago`
}

/**
 * How old is the THREAD itself — the number that decides whether a reply gets seen.
 * `found_at` only says when SurgeShift noticed it, which is always "recently" and
 * told you nothing. Reddit archives most posts at ~6 months and rejects replies.
 */
export function threadAge(sourcePublishedAt: string | null | undefined, platform: string): {
  label: string
  tone: 'live' | 'cooling' | 'dead' | 'unknown'
} {
  if (!sourcePublishedAt) return { label: 'age unknown', tone: 'unknown' }
  const days = Math.floor((Date.now() - new Date(sourcePublishedAt).getTime()) / 86_400_000)
  if (Number.isNaN(days)) return { label: 'age unknown', tone: 'unknown' }
  const label = days < 1 ? 'posted today' : days === 1 ? 'posted yesterday' : `posted ${days}d ago`
  if (days <= 30) return { label, tone: 'live' }
  if (days <= 120) return { label, tone: 'cooling' }
  return { label: platform === 'reddit' ? `${label} · likely archived` : label, tone: 'dead' }
}

export function truncate(str: string, len: number): string {
  if (str.length <= len) return str
  return str.slice(0, len).trimEnd() + '…'
}

/** YouTube's API returns titles HTML-encoded ("Fix &amp; Flip"); show them as text. */
export function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}
