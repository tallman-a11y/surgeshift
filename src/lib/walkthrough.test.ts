import { describe, it, expect } from 'vitest'
import { STEPS, LAST_STEP, clampStep, stepView, afterReply, PAUSE_TEXT, type WalkthroughContext } from './walkthrough'
import { getWorkspace, actorName, ownerLabel } from './workspace'
import type { SupabaseClient } from '@supabase/supabase-js'

const ctx: WalkthroughContext = {
  firstName: 'Angela',
  ownerName: 'Tyler',
  brands: [
    { name: 'RealShift', tagline: 'The property OS for landlords' },
    { name: 'WeldShift Academy', tagline: null },
  ],
  picksToday: 4,
}

describe('member walkthrough', () => {
  it('greets the member by first name and names the owner', () => {
    const v = stepView(0, ctx)
    expect(v.id).toBe('welcome')
    expect(v.text).toMatch(/^Hi Angela, I'm Shift\./)
    expect(v.text).toContain('Tyler gave you full access')
  })

  it('covers the whole tour in order', () => {
    expect(STEPS.map(s => s.id)).toEqual(['welcome', 'what', 'picks', 'card', 'choices', 'approving', 'feedback', 'done'])
  })

  it('lists the real brands and today\'s picks count', () => {
    const what = stepView(1, ctx).text
    expect(what).toContain('**RealShift** — The property OS for landlords')
    expect(what).toContain('**WeldShift Academy**')
    expect(stepView(2, ctx).text).toContain('**4 picks**')
    expect(stepView(2, { ...ctx, picksToday: 1 }).text).toContain('**1 pick**')
    expect(stepView(2, { ...ctx, picksToday: 0 }).text).toContain('fresh set arrives every morning')
  })

  it('only offers the picks link when there are picks', () => {
    expect(stepView(2, ctx).replies.some(r => r.href === '/picks')).toBe(true)
    expect(stepView(2, { ...ctx, picksToday: 0 }).replies.some(r => r.href)).toBe(false)
  })

  it('says plainly that approving posts publicly under the owner\'s accounts, and Reddit is copy-paste', () => {
    const t = stepView(5, ctx).text
    expect(t).toContain("publicly, under Tyler's accounts")
    expect(t).toContain('I posted it')
  })

  it('tells the member to just tell Shift about bugs and ideas', () => {
    expect(stepView(6, ctx).text).toMatch(/broken or confusing, or you have an idea/)
  })

  it('welcomes back only when resuming past the start', () => {
    expect(stepView(3, ctx, true).text).toMatch(/^Welcome back, Angela\./)
    expect(stepView(0, ctx, true).text).toMatch(/^Hi Angela/)
  })

  it('advances, pauses and finishes', () => {
    expect(afterReply(0, 'next')).toEqual({ step: 1, done: false })
    expect(afterReply(3, 'later')).toEqual({ step: 3, done: false })
    expect(afterReply(LAST_STEP - 1, 'next')).toEqual({ step: LAST_STEP, done: true })
    expect(afterReply(2, 'done')).toEqual({ step: LAST_STEP, done: true })
    expect(afterReply(LAST_STEP, 'next')).toEqual({ step: LAST_STEP, done: true })
  })

  it('clamps whatever is stored', () => {
    expect(clampStep(undefined)).toBe(0)
    expect(clampStep(-3)).toBe(0)
    expect(clampStep(2.7)).toBe(2)
    expect(clampStep(99)).toBe(LAST_STEP)
    expect(clampStep('4')).toBe(0)
  })

  it('every step has a way forward', () => {
    for (let i = 0; i <= LAST_STEP; i++) {
      expect(stepView(i, ctx).replies.length).toBeGreaterThan(0)
      expect(stepView(i, { ...ctx, picksToday: 0 }).replies.length).toBeGreaterThan(0)
    }
    expect(PAUSE_TEXT(ctx)).toContain('Angela')
  })

  it('never calls itself anything but Shift', () => {
    const all = STEPS.map((_, i) => stepView(i, ctx).text).join('\n')
    expect(all).not.toMatch(/\bWill\b|\bAI\b|assistant/i)
  })
})

/** Just enough of the supabase client for getWorkspace. */
function fakeClient(user: { id: string; email?: string } | null, memberRow: Record<string, unknown> | null) {
  return {
    auth: { getUser: async () => ({ data: { user } }) },
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: memberRow }) }) }),
    }),
  } as unknown as SupabaseClient
}

describe('getWorkspace', () => {
  it('is null when signed out', async () => {
    expect(await getWorkspace(fakeClient(null, null))).toBeNull()
  })

  it('makes a non-member their own owner (nothing changes for Tyler)', async () => {
    const ws = await getWorkspace(fakeClient({ id: 'tyler', email: 't@x.com' }, null))
    expect(ws).toMatchObject({ ownerId: 'tyler', isOwner: true, member: null })
    expect(ownerLabel(ws!)).toBe('you')
  })

  it('points a member at the owner\'s data while keeping who they are', async () => {
    const ws = await getWorkspace(fakeClient(
      { id: 'angela', email: 'a@x.com' },
      { owner_id: 'tyler', first_name: 'Angela', owner_name: 'Tyler', walkthrough: { step: 3 } },
    ))
    expect(ws).toMatchObject({ ownerId: 'tyler', isOwner: false })
    expect(ws!.user.id).toBe('angela')
    expect(ws!.member).toEqual({ firstName: 'Angela', ownerName: 'Tyler', walkthrough: { step: 3 } })
    expect(actorName(ws!)).toBe('Angela')
    expect(ownerLabel(ws!)).toBe('Tyler')
  })

  it('tolerates a member row with nothing filled in', async () => {
    const ws = await getWorkspace(fakeClient({ id: 'm', email: 'maureen@x.com' }, { owner_id: 'tyler', first_name: null, owner_name: null, walkthrough: null }))
    expect(ws!.member).toEqual({ firstName: null, ownerName: 'Tyler', walkthrough: {} })
    expect(actorName(ws!)).toBe('maureen')
  })
})
