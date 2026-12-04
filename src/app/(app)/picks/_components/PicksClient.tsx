'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { CheckCircle2, Sunrise } from 'lucide-react'
import OpportunityCard from '../../dashboard/_components/OpportunityCard'
import type { PolicyVerdict } from '@/lib/posting-policy'

export type PickRow = {
  id: string
  platform: string
  thread_url: string
  title: string
  body: string
  author: string
  subreddit?: string
  score: number
  score_reason: string
  drafted_reply: string
  status: string
  found_at: string
  source_published_at?: string | null
  verdict: PolicyVerdict
}

export type PickSection = {
  brandId: string
  brandName: string
  cap: number
  postedToday: number
  picks: PickRow[]
}

const HOW: Record<string, string> = {
  youtube: 'Read it, make it sound like you, then Post Reply.',
  reddit: 'Copy, open the thread, paste it, then tap “I posted it”.',
  linkedin: 'Copy, open the post, paste it as a comment from your profile, then tap “I posted it”.',
}

export default function PicksClient({ sections }: { sections: PickSection[] }) {
  const [done, setDone] = useState<Record<string, 'posted' | 'dismissed'>>({})

  // The email links to /picks#<id>: bring that card into view.
  useEffect(() => {
    const id = decodeURIComponent(window.location.hash.slice(1))
    if (id) document.getElementById(`pick-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [])

  async function onStatusChange(id: string, status: string, dbAlreadyUpdated = false) {
    if (status === 'dismissed' && !dbAlreadyUpdated) {
      const res = await fetch('/api/opportunities/dismiss', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ opportunityId: id, reason: 'Passed on from the morning picks' }),
      })
      if (!res.ok) return
    }
    setDone(d => ({ ...d, [id]: status === 'posted' ? 'posted' : 'dismissed' }))
  }

  const total = sections.reduce((n, s) => n + s.picks.length, 0)

  return (
    <div className="max-w-3xl mx-auto px-4 md:px-8 py-8">
      <div className="flex items-center gap-2.5 mb-1">
        <Sunrise size={18} style={{ color: 'var(--color-accent)' }} />
        <h1 className="text-xl font-bold" style={{ color: 'var(--color-text)' }}>Today&apos;s picks</h1>
      </div>
      <p className="text-sm mb-8" style={{ color: 'var(--color-text-muted)' }}>
        {total === 0
          ? 'Nothing worth posting right now — either today’s replies are done, or nothing fresh cleared the bar.'
          : 'The few replies worth your time today: fresh, allowed by your posting rules, one per community. Make each one sound like you before it goes out.'}
      </p>

      {sections.map(s => (
        <section key={s.brandId} className="mb-10">
          <div className="flex items-baseline justify-between mb-3">
            <h2 className="text-sm font-semibold" style={{ color: 'var(--color-text)' }}>{s.brandName}</h2>
            <span className="text-xs tabular-nums" style={{ color: 'var(--color-text-dim)' }}>
              {s.postedToday + Object.entries(done).filter(([id, v]) => v === 'posted' && s.picks.some(p => p.id === id)).length} of {s.cap} posted today
            </span>
          </div>
          {s.picks.length === 0 ? (
            <p className="text-xs" style={{ color: 'var(--color-text-dim)' }}>
              {s.postedToday >= s.cap ? 'Daily limit reached — more tomorrow.' : 'No fresh threads cleared the bar today.'}
            </p>
          ) : (
            <div className="flex flex-col gap-4">
              {s.picks.map(p => (
                <div key={p.id} id={`pick-${p.id}`} className="scroll-mt-6">
                  {done[p.id] ? (
                    <div className="rounded-2xl surface-elevated px-4 py-3 flex items-center gap-2 text-sm" style={{ color: 'var(--color-text-muted)' }}>
                      <CheckCircle2 size={15} style={{ color: done[p.id] === 'posted' ? 'var(--color-green)' : 'var(--color-text-dim)' }} />
                      {done[p.id] === 'posted' ? 'Posted' : 'Passed'} — {p.title.slice(0, 80)}
                    </div>
                  ) : (
                    <>
                      {HOW[p.platform] && (
                        <p className="text-[11px] mb-1.5" style={{ color: 'var(--color-text-dim)' }}>{HOW[p.platform]}</p>
                      )}
                      <OpportunityCard opp={p} verdict={p.verdict} onStatusChange={onStatusChange} defaultExpanded />
                    </>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      ))}

      <Link href="/dashboard" className="text-xs" style={{ color: 'var(--color-accent)' }}>See the whole queue →</Link>
    </div>
  )
}
