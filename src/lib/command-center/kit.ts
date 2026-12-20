import { createHash, timingSafeEqual } from 'node:crypto'
import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js'

/**
 * Shift Command's act door kit (allshiftai.com/dev, stage 2) — the same small kit in every Shift
 * product. A product's catalog lists typed actions (name, JSON-schema input, risk class); the
 * door runs them AS a persona with a real signed-in session, so the product's own code and its
 * own row-level security decide everything, exactly as if that person had clicked.
 *   read    — looks only
 *   write   — changes data on Tyler's click; returns an undo where one exists
 *   confirm — public, money, or can't be taken back: returns the exact preview until confirmed
 * Contract: shift-ops/command-center-blocks.md §9.1.
 */

// ── key ──────────────────────────────────────────────────────────────────────────────────────
export const clean = (s: string | null | undefined) => (s ?? '').replace(/^﻿/, '').replace(/(?:\\[nr]|\s)+$/, '').trim()

/** Constant-time check of the act door's key. Fails closed when either side is empty or short. */
export function isActKey(sent: string | null | undefined, secret: string | null | undefined): boolean {
  const a = clean(sent?.replace(/^Bearer\s+/i, ''))
  const b = clean(secret)
  if (b.length < 32 || !a) return false
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest())
}

// ── personas ─────────────────────────────────────────────────────────────────────────────────
export type PersonaKey = 'owner' | 'tester'
export type Persona = { key: PersonaKey; userId: string; email: string; label: string; test: boolean }

export const ownerEmail = () => clean(process.env.COMMAND_CENTER_OWNER_EMAIL || 't.allman@allshiftai.com').toLowerCase()
export const testerEmail = () => clean(process.env.COMMAND_CENTER_TESTER_EMAIL || 't.allman+tester@allshiftai.com').toLowerCase()
/** Only Tyler's own plus-addresses can ever be the test account (never a real user's inbox). */
export const TESTER_ADDRESS = /^t\.allman\+[a-z0-9-]+@allshiftai\.com$/
export const isAppReview = (email: string) => /(^|[^a-z])appreview@/i.test(email)

const users = new Map<string, { at: number; user: User | null }>()

/** The auth user behind an address (service client), cached briefly. */
export async function findUser(admin: SupabaseClient, email: string): Promise<User | null> {
  const hit = users.get(email)
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.user
  let found: User | null = null
  for (let page = 1; page <= 20 && !found; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 })
    if (error) throw new ActError(`Couldn't read accounts: ${error.message}`, 500)
    found = data.users.find((u) => (u.email ?? '').toLowerCase() === email) ?? null
    if (data.users.length < 1000) break
  }
  users.set(email, { at: Date.now(), user: found })
  return found
}
export const forgetUser = (email: string) => users.delete(email)

const sessions = new Map<string, { exp: number; client: SupabaseClient }>()

/**
 * A client signed in AS this person — a real session minted server-side (admin magic-link token,
 * verified here, never emailed), so every query runs under the product's own RLS for them.
 * Reused until five minutes before it expires.
 */
export async function sessionFor(admin: SupabaseClient, email: string): Promise<SupabaseClient> {
  const hit = sessions.get(email)
  if (hit && hit.exp - Date.now() > 5 * 60_000) return hit.client
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
  const { data: link, error: linkErr } = await admin.auth.admin.generateLink({ type: 'magiclink', email })
  const tokenHash = link?.properties?.hashed_token
  if (linkErr || !tokenHash) throw new ActError(`Couldn't sign in as ${email}: ${linkErr?.message ?? 'no token'}`, 500)
  const client = createClient(url, anon, { auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false } })
  const { data, error } = await client.auth.verifyOtp({ type: 'magiclink', token_hash: tokenHash })
  if (error || !data.session) throw new ActError(`Couldn't sign in as ${email}: ${error?.message ?? 'no session'}`, 500)
  sessions.set(email, { exp: (data.session.expires_at ?? 0) * 1000 || Date.now() + 50 * 60_000, client })
  return client
}

// ── results ──────────────────────────────────────────────────────────────────────────────────
export type ColumnKind = 'text' | 'money' | 'date' | 'number' | 'pill' | 'percent'
export type Column = { key: string; label: string; kind?: ColumnKind }
export type RowAction = { action: string; label: string; bind: Record<string, string>; ask?: string[] }
export type Table = { kind: 'table'; title: string; summary: string; columns: Column[]; rows: Array<Record<string, unknown> & { id: string }>; rowActions?: RowAction[] }
export type Undo = { kind: string; input: Record<string, unknown>; label: string }
export type WriteResult = { kind: 'write'; detail: string; target: string | null; before: unknown; after: unknown; undo: Undo | null }
export type Preview = { kind: 'preview'; preview: string }

export class ActError extends Error {
  constructor(message: string, readonly status = 400) { super(message) }
}

// ── input schemas (a small JSON-Schema subset, so the catalog and the check are one thing) ──────
export type Prop = {
  type: 'string' | 'number' | 'integer' | 'boolean'
  title: string
  enum?: string[]
  format?: 'uuid' | 'date' | 'month' | 'email' | 'uri'
  minLength?: number
  maxLength?: number
  minimum?: number
  maximum?: number
}
export type Schema = { type: 'object'; properties: Record<string, Prop>; required?: string[]; additionalProperties: false }

export const obj = (properties: Record<string, Prop> = {}, required: string[] = []): Schema => ({ type: 'object', properties, required, additionalProperties: false })

const FORMAT: Record<string, RegExp> = {
  uuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  date: /^\d{4}-\d{2}-\d{2}$/,
  month: /^\d{4}-(0[1-9]|1[0-2])$/,
  email: /^[^@\s]+@[^@\s]+\.[^@\s]+$/,
  uri: /^https?:\/\/\S+$/,
}

/** Check input against a schema. Unknown keys are refused; blanks count as missing. */
export function validate<T = Record<string, unknown>>(schema: Schema, raw: unknown): T {
  if (raw === null || raw === undefined) raw = {}
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new ActError('input: must be an object')
  const input = raw as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const k of Object.keys(input)) if (!schema.properties[k]) throw new ActError(`${k}: not an input of this action`)
  for (const [k, p] of Object.entries(schema.properties)) {
    const v = input[k]
    if (v === undefined || v === null || v === '') {
      if (schema.required?.includes(k)) throw new ActError(`${k}: required`)
      continue
    }
    const bad = (why: string) => new ActError(`${k}: ${why}`)
    if (p.type === 'string') {
      if (typeof v !== 'string') throw bad('must be text')
      const s = v.trim()
      if (p.minLength !== undefined && s.length < p.minLength) throw bad(`at least ${p.minLength} characters`)
      if (p.maxLength !== undefined && s.length > p.maxLength) throw bad(`at most ${p.maxLength} characters`)
      if (p.format && !FORMAT[p.format].test(s)) throw bad(`must be a ${p.format}`)
      if (p.enum && !p.enum.includes(s)) throw bad(`must be one of ${p.enum.join(', ')}`)
      out[k] = s
    } else if (p.type === 'number' || p.type === 'integer') {
      if (typeof v !== 'number' || !Number.isFinite(v)) throw bad('must be a number')
      if (p.type === 'integer' && !Number.isInteger(v)) throw bad('must be a whole number')
      if (p.minimum !== undefined && v < p.minimum) throw bad(`at least ${p.minimum}`)
      if (p.maximum !== undefined && v > p.maximum) throw bad(`at most ${p.maximum}`)
      out[k] = v
    } else {
      if (typeof v !== 'boolean') throw bad('must be true or false')
      out[k] = v
    }
  }
  return out as T
}

// ── catalog plumbing ─────────────────────────────────────────────────────────────────────────
export type Ctx = { persona: Persona; db: SupabaseClient; admin: SupabaseClient; today: string }

export type Def = {
  name: string
  title: string
  summary: string
  risk: 'read' | 'write' | 'confirm'
  /** yes = the test account may run it; in-app = only when the effect stays inside the product; no = never. */
  tester: 'yes' | 'in-app' | 'no'
  input: Schema
  undo?: string
  preview?: (ctx: Ctx, input: Record<string, unknown>) => Promise<string>
  run: (ctx: Ctx, input: Record<string, unknown>) => Promise<Table | WriteResult>
}

export function catalogOf(product: string, title: string, defs: Def[]) {
  return {
    product,
    title,
    version: 1,
    actions: defs.map((d) => ({ name: d.name, title: d.title, summary: d.summary, risk: d.risk, tester: d.tester, undo: d.undo ?? null, output: d.risk === 'read' ? 'table' : 'write', input: d.input })),
  }
}

export async function runDef(defs: Def[], ctx: Ctx, name: string, rawInput: unknown, confirmed: boolean): Promise<Table | WriteResult | Preview> {
  const def = defs.find((d) => d.name === name)
  if (!def) throw new ActError(`No action “${name}”.`, 404)
  if (ctx.persona.test && def.tester === 'no') throw new ActError('That stays off for the test account.', 403)
  const input = validate(def.input, rawInput)
  if (def.risk === 'confirm' && !confirmed) return { kind: 'preview', preview: def.preview ? await def.preview(ctx, input) : def.summary }
  return def.run(ctx, input)
}

export const centralDay = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(d)
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`
