/**
 * "Help Shift learn": the one place the wording and versions live.
 *
 * Whether AllShift may use an account's work to train its own AI is the account
 * holder's choice. Shift asks once (LearnAsk, a sheet over the product), the answer
 * is saved on the server (migration 014, /api/learning-consent), and Settings has the
 * switch. The privacy page, the terms page, the sheet and the switch all read from
 * this file so they cannot drift apart.
 *
 * The wording was approved by the owner on 2026-12-25. Do not edit a sentence here
 * without a new approval; raise LEARN_ASK_VERSION when the ask itself changes, so
 * everyone who answered an older version is asked again.
 *
 * This file is pure (no server imports): the client components import it too. The
 * reads and writes are in learning-consent-server.ts.
 */

export const PRODUCT = 'SurgeShift'
export const COMPANY = 'AllShift AI LLC'
export const SUPPORT_EMAIL = 'support@allshiftai.com'

/** The version of the Terms and Privacy Policy now in force: the date they last changed. */
export const TERMS_VERSION = '2026-12-25'

/** The version of the ask wording. Raising it asks everyone again. */
export const LEARN_ASK_VERSION = 1

/**
 * The day the ask first went live. An account created before it has work that
 * predates the question, so its sheet carries LEARN_ASK.existingAccountLine.
 * Set this to the day the feature is actually deployed.
 */
export const LEARN_ASK_INTRODUCED = '2026-12-25'

/**
 * What a shared pattern carries to say it was built only from accounts that said yes
 * (shift_collective_patterns.consent_basis, migration 015). A pattern without it is never
 * put in front of the model.
 */
export const LEARN_CONSENT_BASIS = `opt_in:surgeshift:${LEARN_ASK_VERSION}`

/** The one-time ask, in Shift's voice. */
export const LEARN_ASK = {
  heading: 'Can Shift learn from your work?',
  paragraphs: [
    `I get better by learning from the work we do together. If you say yes, AllShift uses our conversations, your corrections and how you use ${PRODUCT} to train its own AI.`,
    "Names and contact details get stripped first, nothing gets sold, and you can change your mind in Settings whenever. No hard feelings if it's a no. I work the same either way.",
  ],
  /** Added for an account that existed before the ask did. */
  existingAccountLine: 'That includes what we have already done together.',
  yes: 'Yes, learn from my work',
  no: 'No thanks',
} as const

/** The Settings switch. */
export const LEARN_SWITCH = {
  title: 'Help Shift learn',
  on: 'On: AllShift can use your conversations and results to make Shift better, including training its own AI.',
  off: 'Off: nothing new of yours is used, and what is stored is left out of future training.',
} as const

/** The line under the sign-in form. "Terms" and "Privacy Policy" are rendered as links. */
export const SIGN_IN_AGREEMENT = {
  before: 'By signing in you agree to the ',
  terms: 'Terms',
  between: ' and ',
  privacy: 'Privacy Policy',
  after: '.',
} as const

export type LearnAnswer = 'yes' | 'no'
export type LearnSurface = 'web' | 'app' | 'settings'

export const LEARN_ANSWERS: readonly LearnAnswer[] = ['yes', 'no']
export const LEARN_SURFACES: readonly LearnSurface[] = ['web', 'app', 'settings']

/** One row of public.learning_consent (migration 014). */
export type LearningConsentRow = {
  user_id: string
  terms_accepted_at: string | null
  terms_version: string | null
  learn_answer: LearnAnswer | null
  learn_answered_at: string | null
  learn_version: number | null
  learn_surface: LearnSurface | null
  learn_withdrawn_at: string | null
  created_at: string
  updated_at: string
}

/** What GET /api/learning-consent answers, and what POST and DELETE answer after a write. */
export type LearningConsentState = {
  /** False when the record could not be read (for example the table is not there yet). Nothing is asked then. */
  available: boolean
  /** The caller's row, or null when they have none. */
  consent: LearningConsentRow | null
  /** The switch: on only while the saved answer is yes. */
  on: boolean
  /** Show the one-time ask. */
  ask: boolean
  /** The account predates the ask, so the sheet adds the "already done together" line. */
  existingAccount: boolean
  askVersion: number
}

export function isLearnAnswer(v: unknown): v is LearnAnswer {
  return v === 'yes' || v === 'no'
}

export function isLearnSurface(v: unknown): v is LearnSurface {
  return v === 'web' || v === 'app' || v === 'settings'
}

/** Learning is on only for a saved yes. No row, no answer and a no are all off. */
export function learningOn(row: Pick<LearningConsentRow, 'learn_answer'> | null | undefined): boolean {
  return row?.learn_answer === 'yes'
}

/**
 * Ask when there is no answer yet, or the answer was given to an older wording.
 * An answer of either kind to the current wording is never asked again.
 */
export function needsLearnAsk(
  row: Pick<LearningConsentRow, 'learn_answer' | 'learn_version'> | null | undefined,
  askVersion: number = LEARN_ASK_VERSION,
): boolean {
  if (!row || !isLearnAnswer(row.learn_answer)) return true
  return (row.learn_version ?? 0) < askVersion
}

/** Was the account created before the ask existed? Unknown or unreadable dates count as no. */
export function accountPredatesAsk(createdAt: string | null | undefined, introduced: string = LEARN_ASK_INTRODUCED): boolean {
  if (!createdAt) return false
  const created = Date.parse(createdAt)
  const start = Date.parse(`${introduced}T00:00:00Z`)
  if (Number.isNaN(created) || Number.isNaN(start)) return false
  return created < start
}

/** The state the routes return, from a row (or none) and the account's creation time. */
export function learningConsentState(
  row: LearningConsentRow | null,
  createdAt: string | null | undefined,
  available = true,
): LearningConsentState {
  return {
    available,
    consent: available ? row : null,
    on: available && learningOn(row),
    ask: available && needsLearnAsk(row),
    existingAccount: accountPredatesAsk(createdAt),
    askVersion: LEARN_ASK_VERSION,
  }
}

/** "December 25, 2026" from TERMS_VERSION, for the "Last updated" line on the legal pages. */
export function formatLegalDate(iso: string = TERMS_VERSION): string {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', {
    year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC',
  })
}
