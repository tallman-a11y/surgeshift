import { timingSafeEqual } from 'node:crypto'

/**
 * Secrets a destination may use to report a conversion (POST /api/attribution/conversion).
 *
 * One per destination product, so each can be rotated or revoked on its own and none of
 * them needs another product's value: `ATTRIBUTION_SECRET` (RealShift, since 2026-12-03)
 * plus any `ATTRIBUTION_SECRET_<PRODUCT>` — `ATTRIBUTION_SECRET_WELDSHIFT`,
 * `ATTRIBUTION_SECRET_SHAPESHIFT` (2026-12-19). Empty values are ignored.
 */
export function attributionSecrets(env: Record<string, string | undefined> = process.env): string[] {
  return Object.entries(env)
    .filter(([k, v]) => (k === 'ATTRIBUTION_SECRET' || /^ATTRIBUTION_SECRET_[A-Z0-9_]+$/.test(k)) && !!v?.trim())
    .map(([, v]) => (v as string).trim())
}

/** Constant-time match of the header against every configured secret. */
export function secretMatches(given: string | null | undefined, secrets: string[]): boolean {
  if (!given) return false
  const a = Buffer.from(given)
  let ok = false
  for (const want of secrets) {
    const b = Buffer.from(want)
    if (a.length === b.length && timingSafeEqual(a, b)) ok = true
  }
  return ok
}
