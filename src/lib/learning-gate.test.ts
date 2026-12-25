import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The gate: nothing an account does feeds other accounts, or training, without its yes.
 *
 * A tiny in-memory supabase stands in for the service client. `failing` makes every query
 * on a table come back as an error, which is how a missing table or a missing column looks.
 */
type Row = Record<string, unknown>
const tables: Record<string, Row[]> = {}
const failing = new Set<string>()
const throwing = new Set<string>()
let rpcRows: Row[] = []

function query(table: string) {
  if (throwing.has(table)) throw new Error(`${table} is unreachable`)
  const filters: Array<(r: Row) => boolean> = []
  let op: 'select' | 'insert' | 'update' = 'select'
  let values: Row | Row[] = {}
  let limit = Infinity
  let single = false
  const rows = () => (tables[table] ??= [])
  const b = {
    select() { return b },
    eq(k: string, v: unknown) { filters.push((r) => r[k] === v); return b },
    in(k: string, v: unknown[]) { filters.push((r) => v.includes(r[k])); return b },
    gte(k: string, v: string) { filters.push((r) => String(r[k] ?? '') >= v); return b },
    not(k: string, _op: string, v: unknown) { filters.push((r) => (r[k] ?? null) !== v); return b },
    order() { return b },
    limit(n: number) { limit = n; return b },
    insert(v: Row | Row[]) { op = 'insert'; values = v; return b },
    update(v: Row) { op = 'update'; values = v; return b },
    single() { single = true; return b },
    maybeSingle() { single = true; return b },
    then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) { return Promise.resolve(run()).then(res, rej) },
  }
  function run() {
    if (failing.has(table)) return { data: null, error: { message: `relation or column of ${table} does not exist` } }
    if (op === 'insert') {
      const list = (Array.isArray(values) ? values : [values]).map((v) => ({ id: crypto.randomUUID(), created_at: new Date().toISOString(), ...v }))
      rows().push(...list)
      return { data: single ? list[0] : list, error: null }
    }
    const hit = rows().filter((r) => filters.every((f) => f(r)))
    if (op === 'update') { hit.forEach((r) => Object.assign(r, values)); return { data: null, error: null } }
    const got = hit.slice(0, limit).map((r) => structuredClone(r))
    return { data: single ? (got[0] ?? null) : got, error: null }
  }
  return b
}

const db = {
  from: (t: string) => query(t),
  rpc: async (_fn: string, args: { match_count: number }) => ({ data: rpcRows.slice(0, args.match_count), error: null }),
}

vi.mock('@/lib/supabase/service', () => ({ createServiceClient: () => db }))

const prompts: string[] = []
vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    messages = {
      create: async (req: { messages: Array<{ content: string }> }) => {
        prompts.push(req.messages[0].content)
        return { content: [{ type: 'text', text: 'Leads with a specific number.' }] }
      },
    }
  },
}))

import { LEARN_CONSENT_BASIS } from './learning-consent'
import { accountsWithYes, mayLearnFrom, mayLearnFromAll, onlyFromYesAccounts } from './learning-consent-server'
import { recordPostOutcome, recordSignal } from './learning'
import { SupabaseLearningStore } from './supabase-learning-store'
import { SupabaseGenomeStore } from './supabase-genome-store'

const YES = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const YES2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const NO = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const NEVER_ASKED = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const WITHDREW = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'

const signal = (userId: string, extra: Partial<Parameters<typeof recordSignal>[2]> = {}) => ({
  userId, threadContext: 'How do I screen tenants?', draftedReply: 'Draft', ...extra,
})
const supa = db as never

beforeEach(() => {
  for (const k of Object.keys(tables)) delete tables[k]
  failing.clear()
  throwing.clear()
  rpcRows = []
  prompts.length = 0
  tables.learning_consent = [
    { user_id: YES, learn_answer: 'yes' },
    { user_id: YES2, learn_answer: 'yes' },
    { user_id: NO, learn_answer: 'no' },
    // A yes that was switched off: the switch-off sets the answer to no and stamps the time.
    { user_id: WITHDREW, learn_answer: 'no', learn_withdrawn_at: '2026-12-26T00:00:00Z' },
  ]
  tables.shift_feedback = []
  tables.shift_learning_outcomes = []
  tables.shift_collective_patterns = []
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('mayLearnFrom', () => {
  it('is true only for a saved yes', async () => {
    expect(await mayLearnFrom(YES)).toBe(true)
    expect(await mayLearnFrom(NO)).toBe(false)
    expect(await mayLearnFrom(WITHDREW)).toBe(false)
    expect(await mayLearnFrom(NEVER_ASKED)).toBe(false)
    expect(await mayLearnFrom(null)).toBe(false)
    expect(await mayLearnFrom('')).toBe(false)
  })

  it('any read error is a no, and it never throws', async () => {
    failing.add('learning_consent')
    expect(await mayLearnFrom(YES)).toBe(false)
    failing.clear()
    throwing.add('learning_consent')
    expect(await mayLearnFrom(YES)).toBe(false)
    expect((await accountsWithYes([YES, YES2])).size).toBe(0)
  })

  it('a row that says anything but yes is never a yes, even if the filter let it through', async () => {
    tables.learning_consent = [{ user_id: YES, learn_answer: null }, { user_id: YES2, learn_answer: 'YES' }]
    expect(await mayLearnFrom(YES)).toBe(false)
    expect(await mayLearnFrom(YES2)).toBe(false)
  })

  it('everyone named must have a yes', async () => {
    expect(await mayLearnFromAll([YES, YES2])).toBe(true)
    expect(await mayLearnFromAll([YES, null])).toBe(true)
    expect(await mayLearnFromAll([YES, NO])).toBe(false)
    expect(await mayLearnFromAll([null, undefined])).toBe(false)
  })

  it('looks up many accounts in batches and still finds every yes', async () => {
    const many = Array.from({ length: 250 }, (_, i) => `user-${i}`)
    tables.learning_consent = many.map((id, i) => ({ user_id: id, learn_answer: i % 2 ? 'yes' : 'no' }))
    expect((await accountsWithYes(many)).size).toBe(125)
  })
})

describe('the accept / edit / reject record (shift_feedback)', () => {
  it('is not written without a yes', async () => {
    await recordSignal(supa, 'reject', signal(NEVER_ASKED))
    await recordSignal(supa, 'reject', signal(NO))
    await recordSignal(supa, 'accept', signal(WITHDREW))
    expect(tables.shift_feedback).toHaveLength(0)
  })

  it('is written with a yes', async () => {
    await recordSignal(supa, 'reject', signal(YES, { reason: 'off topic' }))
    expect(tables.shift_feedback).toHaveLength(1)
    expect(tables.shift_feedback[0]).toMatchObject({ user_id: YES, signal: 'reject', domain: 'surgeshift' })
  })

  it('in a shared workspace the member who acted must have said yes too', async () => {
    await recordSignal(supa, 'reject', signal(YES, { metadata: { actor_id: NO } }))
    await recordSignal(supa, 'reject', signal(YES, { metadata: { actor_id: NEVER_ASKED } }))
    expect(tables.shift_feedback).toHaveLength(0)
    // and a member's yes does not opt the owner's account in
    await recordSignal(supa, 'reject', signal(NO, { metadata: { actor_id: YES } }))
    expect(tables.shift_feedback).toHaveLength(0)
    await recordSignal(supa, 'reject', signal(YES, { metadata: { actor_id: YES2 } }))
    expect(tables.shift_feedback).toHaveLength(1)
  })

  it('an unreadable consent record writes nothing and never fails the action', async () => {
    failing.add('learning_consent')
    await expect(recordSignal(supa, 'accept', signal(YES))).resolves.toBeUndefined()
    failing.clear()
    throwing.add('learning_consent')
    await expect(recordSignal(supa, 'accept', signal(YES))).resolves.toBeUndefined()
    expect(tables.shift_feedback).toHaveLength(0)
  })

  it('the post still reports accept or edit when nothing is recorded', async () => {
    expect(await recordPostOutcome(supa, signal(NO, { postedReply: 'Something else' }))).toBe('edit')
    expect(await recordPostOutcome(supa, signal(NO, { postedReply: 'draft ' }))).toBe('accept')
    expect(tables.shift_feedback).toHaveLength(0)
  })

  it('the brain store obeys the same gate', async () => {
    const store = new SupabaseLearningStore(supa)
    expect(await store.recordFeedback({ userId: NO, signal: 'accept', originalText: 'x' })).toBeNull()
    expect(tables.shift_feedback).toHaveLength(0)
    expect(await store.recordFeedback({ userId: YES, signal: 'accept', originalText: 'x' })).toEqual(expect.any(String))
    expect(tables.shift_feedback).toHaveLength(1)
  })
})

describe('outcomes (shift_learning_outcomes)', () => {
  const store = () => new SupabaseLearningStore(supa)
  const outcome = (userId: string, predictionType: string) => ({ userId, predictionType, predictionId: 'p1', predictedValue: { score: 80 } })

  it('an account keeps its own score-vs-result rows whatever its answer: its Performance page reads them', async () => {
    await store().recordOutcome(outcome(NO, 'opportunity_score'))
    await store().recordOutcome(outcome(NEVER_ASKED, 'opportunity_score'))
    expect(tables.shift_learning_outcomes).toHaveLength(2)
  })

  it('any other outcome is a learning signal and waits for a yes', async () => {
    await store().recordOutcome(outcome(NO, 'reply_quality'))
    await store().recordOutcome(outcome(NEVER_ASKED, 'reply_quality'))
    expect(tables.shift_learning_outcomes).toHaveLength(0)
    await store().recordOutcome(outcome(YES, 'reply_quality'))
    expect(tables.shift_learning_outcomes).toHaveLength(1)
  })
})

describe('distill and export read only accounts with a yes right now', () => {
  const emb = JSON.stringify([1, 0, 0])
  const old = (user_id: string | null, text: string, metadata: Row | null = null): Row => ({
    id: crypto.randomUUID(), user_id, metadata, signal: 'accept', domain: 'surgeshift',
    original_text: text, edited_text: null, user_message: 'thread', response_embedding: emb,
    created_at: new Date().toISOString(),
  })

  it('onlyFromYesAccounts leaves out no, never asked, withdrawn, ownerless and mixed rows', async () => {
    const rows = [
      old(YES, 'kept'), old(NO, 'no'), old(NEVER_ASKED, 'never'), old(WITHDREW, 'withdrew'), old(null, 'ownerless'),
      old(YES, 'member said no', { actor_id: NO }), old(YES, 'both yes', { actor_id: YES2 }),
    ]
    expect((await onlyFromYesAccounts(rows)).map((r) => r.original_text)).toEqual(['kept', 'both yes'])
    failing.add('learning_consent')
    expect(await onlyFromYesAccounts(rows)).toEqual([])
  })

  it('the export leaves them out and deletes nothing', async () => {
    tables.shift_feedback = [old(YES, 'from yes'), old(NO, 'from no'), old(NEVER_ASKED, 'from never asked'), old(WITHDREW, 'from withdrawn')]
    const pairs = await new SupabaseGenomeStore(supa).exportFineTuningData('surgeshift')
    expect(pairs.map((p) => p.messages[1].content)).toEqual(['from yes'])
    expect(tables.shift_feedback).toHaveLength(4)
  })

  it('distill counts only yes accounts toward its minimum', async () => {
    tables.shift_feedback = [
      ...Array.from({ length: 4 }, (_, i) => old(YES, `yes ${i}`)),
      ...Array.from({ length: 6 }, (_, i) => old(NO, `no ${i}`)),
    ]
    const written = await new SupabaseGenomeStore(supa).distill('surgeshift', 'k', { embedOne: async () => [1, 0, 0] } as never)
    expect(written).toBe(0)
    expect(prompts).toHaveLength(0)
    expect(tables.shift_collective_patterns).toHaveLength(0)
  })

  it('distill builds a pattern only from yes accounts and stamps what allowed it', async () => {
    tables.shift_feedback = [
      ...Array.from({ length: 6 }, (_, i) => old(i % 2 ? YES : YES2, `yes draft ${i}`)),
      ...Array.from({ length: 5 }, (_, i) => old(NEVER_ASKED, `private draft ${i}`)),
      old(WITHDREW, 'withdrawn draft'),
    ]
    const written = await new SupabaseGenomeStore(supa).distill('surgeshift', 'k', { embedOne: async () => [1, 0, 0] } as never)
    expect(written).toBe(1)
    expect(LEARN_CONSENT_BASIS).toBe('opt_in:surgeshift:1')
    expect(tables.shift_collective_patterns).toHaveLength(1)
    expect(tables.shift_collective_patterns[0]).toMatchObject({ consent_basis: 'opt_in:surgeshift:1', signal_count: 6 })
    expect(prompts.join('\n')).toContain('yes draft')
    expect(prompts.join('\n')).not.toContain('private draft')
    expect(prompts.join('\n')).not.toContain('withdrawn draft')
    expect(JSON.stringify(tables.shift_collective_patterns)).not.toContain('private draft')
    expect(tables.shift_feedback).toHaveLength(12)
  })

  it('distill saves nothing while the consent_basis column is missing', async () => {
    tables.shift_feedback = Array.from({ length: 6 }, (_, i) => old(YES, `yes draft ${i}`))
    const store = new SupabaseGenomeStore({
      from: (t: string) => {
        const q = query(t)
        if (t !== 'shift_collective_patterns') return q
        return { ...q, insert: () => Promise.resolve({ data: null, error: { message: 'column "consent_basis" does not exist' } }) }
      },
    } as never)
    expect(await store.distill('surgeshift', 'k', { embedOne: async () => [1, 0, 0] } as never)).toBe(0)
    expect(tables.shift_collective_patterns).toHaveLength(0)
  })
})

describe('patterns going into a prompt', () => {
  const pattern = (id: string, consent_basis: string | null, confidence = 0.8): Row => ({
    id, domain: 'surgeshift', pattern: `pattern ${id}`, confidence, signal_count: 5, examples: [], updated_at: '2026-12-25', consent_basis,
  })
  const store = () => new SupabaseGenomeStore(supa)
  /** What the search function returns: it has no consent_basis column in its result. */
  const withoutBasis = (row: Row): Row => Object.fromEntries(Object.entries(row).filter(([k]) => k !== 'consent_basis'))

  it('leaves out every pattern with no consent_basis', async () => {
    tables.shift_collective_patterns = [pattern('old-1', null, 0.99), pattern('new-1', 'opt_in:surgeshift:1'), pattern('old-2', null)]
    expect((await store().getCollectivePatterns('surgeshift')).map((p) => p.id)).toEqual(['new-1'])
  })

  it('the similarity search is held to the same rule', async () => {
    tables.shift_collective_patterns = [pattern('old-1', null), pattern('new-1', 'opt_in:surgeshift:1'), pattern('old-2', null)]
    rpcRows = tables.shift_collective_patterns.map(withoutBasis)
    expect((await store().getCollectivePatterns('surgeshift', [1, 0, 0], 3)).map((p) => p.id)).toEqual(['new-1'])
    tables.shift_collective_patterns = [pattern('old-1', null), pattern('old-2', null)]
    rpcRows = tables.shift_collective_patterns.map(withoutBasis)
    expect(await store().getCollectivePatterns('surgeshift', [1, 0, 0], 3)).toEqual([])
  })

  it('fails closed, with no error, when the column is missing', async () => {
    tables.shift_collective_patterns = [pattern('old-1', null)]
    rpcRows = [pattern('old-1', null)]
    failing.add('shift_collective_patterns')
    expect(await store().getCollectivePatterns('surgeshift')).toEqual([])
    expect(await store().getCollectivePatterns('surgeshift', [1, 0, 0])).toEqual([])
    failing.clear()
    throwing.add('shift_collective_patterns')
    expect(await store().getCollectivePatterns('surgeshift')).toEqual([])
  })
})
