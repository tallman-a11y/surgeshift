import type { SupabaseClient } from '@supabase/supabase-js'

export type PlatformConnection = {
  id: string
  platform: string
  access_token: string
  refresh_token: string | null
  expires_at: string | null
  username: string | null
}

/** A refresh that the platform itself refused — the user has to reconnect. */
export class TokenRefreshError extends Error {
  constructor(public readonly platform: string, message: string) {
    super(message)
    this.name = 'TokenRefreshError'
  }
}

export async function refreshRedditToken(conn: PlatformConnection): Promise<string> {
  if (!process.env.REDDIT_CLIENT_ID || !process.env.REDDIT_CLIENT_SECRET) {
    throw new TokenRefreshError('reddit', 'Reddit app credentials are not configured yet (REDDIT_CLIENT_ID / REDDIT_CLIENT_SECRET).')
  }
  if (!conn.refresh_token) throw new TokenRefreshError('reddit', 'No Reddit refresh token stored — reconnect Reddit.')

  const res = await fetch('https://www.reddit.com/api/v1/access_token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Authorization': `Basic ${Buffer.from(`${process.env.REDDIT_CLIENT_ID}:${process.env.REDDIT_CLIENT_SECRET}`).toString('base64')}`,
      'User-Agent': 'SurgeShift/1.0',
    },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: conn.refresh_token }),
  })
  const data = await res.json().catch(() => ({})) as { access_token?: string; error?: string }
  if (!res.ok || !data.access_token) {
    throw new TokenRefreshError('reddit', `Reddit refused the token refresh (${data.error ?? `HTTP ${res.status}`}) — reconnect Reddit in Settings.`)
  }
  return data.access_token
}

/** Google grants (YouTube posting, Gmail sending) share one OAuth client. */
export async function refreshYouTubeToken(conn: PlatformConnection): Promise<string> {
  const label = conn.platform === 'gmail' ? 'Gmail' : 'YouTube'
  const where = conn.platform === 'gmail' ? 'on the Outreach page' : 'in Settings'
  if (!conn.refresh_token) throw new TokenRefreshError(conn.platform, `No ${label} refresh token stored — reconnect ${label} ${where}.`)

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: conn.refresh_token,
      client_id: process.env.GOOGLE_CLIENT_ID!,
      client_secret: process.env.GOOGLE_CLIENT_SECRET!,
    }),
  })
  const data = await res.json().catch(() => ({})) as { access_token?: string; error?: string; error_description?: string }
  if (!res.ok || !data.access_token) {
    // invalid_grant = the refresh token expired or was revoked (Google "Testing" apps expire them after 7 days).
    const why = data.error === 'invalid_grant'
      ? `${label} access expired or was revoked`
      : `Google refused the token refresh (${data.error ?? `HTTP ${res.status}`})`
    throw new TokenRefreshError(conn.platform, `${why} — reconnect ${label} ${where}.`)
  }
  return data.access_token
}

/**
 * Ask the platform to cancel the access it gave SurgeShift (disconnecting an account, or
 * deleting the SurgeShift account). Never throws: the caller deletes the stored keys
 * whether or not the platform answered, and says so when it did not.
 *
 * Google: revoking a token ends the whole grant for that Google account and this app.
 * YouTube and Gmail share one Google app, so when both were connected with the same
 * Google account, cancelling one cancels the other too.
 */
export async function revokeConnection(conn: PlatformConnection): Promise<{ ok: boolean; detail?: string }> {
  const token = conn.refresh_token || conn.access_token
  if (!token) return { ok: true }
  try {
    if (conn.platform === 'reddit') {
      if (!process.env.REDDIT_CLIENT_ID || !process.env.REDDIT_CLIENT_SECRET) {
        return { ok: false, detail: 'Reddit app credentials are not configured.' }
      }
      const res = await fetch('https://www.reddit.com/api/v1/revoke_token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Authorization': `Basic ${Buffer.from(`${process.env.REDDIT_CLIENT_ID}:${process.env.REDDIT_CLIENT_SECRET}`).toString('base64')}`,
          'User-Agent': 'SurgeShift/1.0',
        },
        body: new URLSearchParams({ token, token_type_hint: conn.refresh_token ? 'refresh_token' : 'access_token' }),
        signal: AbortSignal.timeout(8000),
      })
      return res.ok ? { ok: true } : { ok: false, detail: `Reddit answered HTTP ${res.status}.` }
    }
    // YouTube and Gmail are both Google grants.
    const res = await fetch('https://oauth2.googleapis.com/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }),
      signal: AbortSignal.timeout(8000),
    })
    if (res.ok) return { ok: true }
    const data = await res.json().catch(() => ({})) as { error?: string }
    // Google answers 400 invalid_token when the access is already gone: that is the state we wanted.
    if (res.status === 400 && data.error === 'invalid_token') return { ok: true }
    return { ok: false, detail: `Google answered ${data.error ?? `HTTP ${res.status}`}.` }
  } catch (e) {
    return { ok: false, detail: e instanceof Error ? e.name : 'request failed' }
  }
}

/**
 * Returns a usable access token, refreshing (and persisting) it when the stored one
 * is expired. `force` refreshes regardless — the only way to prove the grant is alive.
 * Throws TokenRefreshError when the platform refuses, so callers can tell the user
 * to reconnect instead of posting with a dead token.
 */
export async function getValidToken(
  supabase: SupabaseClient,
  conn: PlatformConnection,
  opts: { force?: boolean } = {},
): Promise<string> {
  const expired = !!conn.expires_at && new Date(conn.expires_at).getTime() < Date.now() + 60_000
  if (!expired && !opts.force) return conn.access_token

  const newToken = conn.platform === 'reddit'
    ? await refreshRedditToken(conn)
    : await refreshYouTubeToken(conn)

  await supabase.from('platform_connections').update({
    access_token: newToken,
    expires_at: new Date(Date.now() + 3600_000).toISOString(),
    updated_at: new Date().toISOString(),
  }).eq('id', conn.id)

  return newToken
}
