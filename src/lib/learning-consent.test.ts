import { describe, it, expect } from 'vitest'
import {
  LEARN_ASK, LEARN_ASK_VERSION, LEARN_SWITCH, SIGN_IN_AGREEMENT, TERMS_VERSION,
  accountPredatesAsk, formatLegalDate, isLearnAnswer, isLearnSurface,
  learningConsentState, learningOn, needsLearnAsk,
  type LearningConsentRow,
} from './learning-consent'
import { readLearningConsent, recordLearnAnswer, withdrawLearning } from './learning-consent-server'

function row(over: Partial<LearningConsentRow> = {}): LearningConsentRow {
  return {
    user_id: 'u1',
    terms_accepted_at: null,
    terms_version: null,
    learn_answer: null,
    learn_answered_at: null,
    learn_version: null,
    learn_surface: null,
    learn_withdrawn_at: null,
    created_at: '2026-12-26T00:00:00Z',
    updated_at: '2026-12-26T00:00:00Z',
    ...over,
  }
}

describe('the approved wording', () => {
  it('is the one-time ask, word for word', () => {
    expect(LEARN_ASK.heading).toBe('Can Shift learn from your work?')
    expect(LEARN_ASK.paragraphs[0]).toBe('I get better by learning from the work we do together. If you say yes, AllShift uses our conversations, your corrections and how you use SurgeShift to train its own AI.')
    expect(LEARN_ASK.paragraphs[1]).toBe("Names and contact details get stripped first, nothing gets sold, and you can change your mind in Settings whenever. No hard feelings if it's a no. I work the same either way.")
    expect(LEARN_ASK.existingAccountLine).toBe('That includes what we have already done together.')
    expect(LEARN_ASK.yes).toBe('Yes, learn from my work')
    expect(LEARN_ASK.no).toBe('No thanks')
  })

  it('is the Settings switch, word for word', () => {
    expect(LEARN_SWITCH.title).toBe('Help Shift learn')
    expect(LEARN_SWITCH.on).toBe('On: AllShift can use your conversations and results to make Shift better, including training its own AI.')
    expect(LEARN_SWITCH.off).toBe('Off: nothing new of yours is used, and what is stored is left out of future training.')
  })

  it('is the sign-in line', () => {
    const s = SIGN_IN_AGREEMENT
    expect(s.before + s.terms + s.between + s.privacy + s.after).toBe('By signing in you agree to the Terms and Privacy Policy.')
  })

  it('starts the ask at version 1 and dates the terms', () => {
    expect(LEARN_ASK_VERSION).toBe(1)
    expect(TERMS_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(formatLegalDate('2026-12-25')).toBe('December 25, 2026')
  })
})

describe('learningOn', () => {
  it('is on only for a saved yes', () => {
    expect(learningOn(row({ learn_answer: 'yes' }))).toBe(true)
    expect(learningOn(row({ learn_answer: 'no' }))).toBe(false)
    expect(learningOn(row())).toBe(false)
    expect(learningOn(null)).toBe(false)
    expect(learningOn(undefined)).toBe(false)
  })
})

describe('needsLearnAsk', () => {
  it('asks when there is no row or no answer', () => {
    expect(needsLearnAsk(null)).toBe(true)
    expect(needsLearnAsk(row())).toBe(true)
  })

  it('does not ask again after either answer to the current wording', () => {
    expect(needsLearnAsk(row({ learn_answer: 'yes', learn_version: 1 }), 1)).toBe(false)
    expect(needsLearnAsk(row({ learn_answer: 'no', learn_version: 1 }), 1)).toBe(false)
  })

  it('asks again when the wording version has moved on', () => {
    expect(needsLearnAsk(row({ learn_answer: 'yes', learn_version: 1 }), 2)).toBe(true)
    expect(needsLearnAsk(row({ learn_answer: 'no', learn_version: null }), 1)).toBe(true)
  })
})

describe('accountPredatesAsk', () => {
  it('is true only for an account created before the ask went live', () => {
    expect(accountPredatesAsk('2026-12-24T23:59:59Z', '2026-12-25')).toBe(true)
    expect(accountPredatesAsk('2026-12-25T00:00:00Z', '2026-12-25')).toBe(false)
    expect(accountPredatesAsk('2027-01-02T10:00:00Z', '2026-12-25')).toBe(false)
  })

  it('treats a missing or unreadable date as not existing before', () => {
    expect(accountPredatesAsk(null)).toBe(false)
    expect(accountPredatesAsk('not a date')).toBe(false)
  })
})

describe('learningConsentState', () => {
  it('asks a new account and leaves learning off', () => {
    const s = learningConsentState(null, '2030-01-01T00:00:00Z')
    expect(s).toMatchObject({ available: true, consent: null, on: false, ask: true, existingAccount: false, askVersion: LEARN_ASK_VERSION })
  })

  it('marks an account that predates the ask', () => {
    expect(learningConsentState(null, '2020-01-01T00:00:00Z').existingAccount).toBe(true)
  })

  it('turns on for a yes and stops asking', () => {
    const s = learningConsentState(row({ learn_answer: 'yes', learn_version: LEARN_ASK_VERSION }), null)
    expect(s.on).toBe(true)
    expect(s.ask).toBe(false)
  })

  it('never asks and is never on when the record cannot be read', () => {
    const s = learningConsentState(row({ learn_answer: 'yes', learn_version: LEARN_ASK_VERSION }), null, false)
    expect(s).toMatchObject({ available: false, consent: null, on: false, ask: false })
  })
})

describe('isLearnAnswer / isLearnSurface', () => {
  it('accept only the stored values', () => {
    expect(isLearnAnswer('yes')).toBe(true)
    expect(isLearnAnswer('no')).toBe(true)
    expect(isLearnAnswer('maybe')).toBe(false)
    expect(isLearnAnswer(true)).toBe(false)
    expect(isLearnSurface('web')).toBe(true)
    expect(isLearnSurface('app')).toBe(true)
    expect(isLearnSurface('settings')).toBe(true)
    expect(isLearnSurface('email')).toBe(false)
  })
})

/** A stand-in for the one table, enough for select().eq().maybeSingle() and upsert().select().single(). */
function fakeDb(start: LearningConsentRow | null, opts: { readError?: string; writeError?: string } = {}) {
  const state = { row: start, upserts: [] as Record<string, unknown>[] }
  const db = {
    from() {
      return {
        select() {
          return {
            eq() {
              return {
                async maybeSingle() {
                  return opts.readError ? { data: null, error: { message: opts.readError } } : { data: state.row, error: null }
                },
              }
            },
          }
        },
        upsert(values: Record<string, unknown>) {
          state.upserts.push(values)
          return {
            select() {
              return {
                async single() {
                  if (opts.writeError) return { data: null, error: { message: opts.writeError } }
                  state.row = { ...row(), ...(state.row ?? {}), ...values } as LearningConsentRow
                  return { data: state.row, error: null }
                },
              }
            },
          }
        },
      }
    },
  }
  return { db: db as never, state }
}

describe('the server record', () => {
  it('reads as unavailable, not as an error, when the table cannot be read', async () => {
    const { db } = fakeDb(null, { readError: 'relation "learning_consent" does not exist' })
    expect(await readLearningConsent('u1', db)).toEqual({ available: false, row: null })
  })

  it('saves a yes with the wording version and the surface', async () => {
    const { db, state } = fakeDb(null)
    const out = await recordLearnAnswer('u1', 'yes', 'web', db)
    expect(out.ok).toBe(true)
    expect(state.upserts[0]).toMatchObject({ user_id: 'u1', learn_answer: 'yes', learn_version: LEARN_ASK_VERSION, learn_surface: 'web' })
    expect(state.upserts[0]).not.toHaveProperty('learn_withdrawn_at')
    expect(state.upserts[0]).not.toHaveProperty('terms_accepted_at')
    expect(state.upserts[0]).not.toHaveProperty('terms_version')
  })

  it('does not stamp a first no as a withdrawal', async () => {
    const { db, state } = fakeDb(null)
    await recordLearnAnswer('u1', 'no', 'web', db)
    expect(state.upserts[0]).toMatchObject({ learn_answer: 'no' })
    expect(state.upserts[0]).not.toHaveProperty('learn_withdrawn_at')
  })

  it('withdraws a yes: answer becomes no and the time is stamped', async () => {
    const { db, state } = fakeDb(row({ learn_answer: 'yes', learn_version: 1 }))
    const out = await withdrawLearning('u1', 'settings', db)
    expect(out.ok).toBe(true)
    expect(state.row?.learn_answer).toBe('no')
    expect(state.row?.learn_withdrawn_at).toBeTruthy()
    expect(state.row?.learn_surface).toBe('settings')
    expect(learningOn(state.row)).toBe(false)
  })

  it('leaves the row alone when there is no yes to withdraw', async () => {
    const { db, state } = fakeDb(null)
    const out = await withdrawLearning('u1', 'settings', db)
    expect(out).toMatchObject({ ok: true, row: null, unchanged: true })
    expect(state.upserts).toHaveLength(0)
  })

  it('keeps the last switch-off time when a later yes is saved', async () => {
    const { db, state } = fakeDb(row({ learn_answer: 'no', learn_version: 1, learn_withdrawn_at: '2027-01-01T00:00:00.000Z' }))
    await recordLearnAnswer('u1', 'yes', 'settings', db)
    expect(state.row?.learn_answer).toBe('yes')
    expect(state.row?.learn_withdrawn_at).toBe('2027-01-01T00:00:00.000Z')
  })

  it('reports a failed write and writes nothing when the record cannot be read', async () => {
    const failing = fakeDb(null, { writeError: 'boom' })
    expect(await recordLearnAnswer('u1', 'yes', 'web', failing.db)).toMatchObject({ ok: false })
    const unreadable = fakeDb(null, { readError: 'boom' })
    expect(await recordLearnAnswer('u1', 'yes', 'web', unreadable.db)).toMatchObject({ ok: false })
    expect(unreadable.state.upserts).toHaveLength(0)
  })
})
