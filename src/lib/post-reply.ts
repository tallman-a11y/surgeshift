import type { SupabaseClient } from '@supabase/supabase-js'
import { getValidToken, TokenRefreshError, type PlatformConnection } from '@/lib/platform-tokens'
import { buildTrackedReply, type BrandForTracking, type OpportunityForTracking } from '@/lib/tracked-reply'
import { recordPostOutcome } from '@/lib/learning'
import { evaluatePosting, type PolicyBrand } from '@/lib/posting-policy'

/**
 * Posting a reply, one way for every caller: the Post button (/api/post-reply) and Shift's
 * post_reply tool in chat.
 *
 * The chat tool used to carry its own copy that skipped the posting governor and the
 * attribution tag. A reply sent from chat could land in a banned subreddit or go out
 * untraceable. It now runs the same order as the button: governor → tag → token → post →
 * record → learn.
 *
 * Shared workspace: the reply posts through the OWNER's connected account (`ownerId`); who
 * approved it is `actorId` (opportunities.approved_by), and the learning signal feeds the
 * owner's genome exactly as the owner's own approvals do.
 */

type Opportunity = {
  id: string
  brand_id: string
  platform: string
  thread_url: string
  title: string | null
  body: string | null
  subreddit: string | null
  source_published_at: string | null
  drafted_reply: string
  tracked_code: string | null
  status?: string
}

export type PostReplyInput = {
  opportunityId: string
  replyText: string
  /** Workspace owner: whose platform connection posts. */
  ownerId: string
  /** Who approved it: the signed-in user. */
  actorId: string
  actorName: string
}

export type PostReplyResult =
  | { ok: true; platform: string; permalink: string | null; signal: unknown }
  | { ok: false; status: number; error: string; policy?: unknown }

export function extractRedditPostId(url: string): string | null {
  return url.match(/reddit\.com\/r\/[^/]+\/comments\/([a-z0-9]+)/i)?.[1] ?? null
}

export function extractYouTubeIds(url: string): { videoId: string | null; commentId: string | null } {
  const videoId = url.match(/[?&]v=([^&]+)/)?.[1] ?? null
  const commentId = url.match(/[?&]lc=([^&]+)/)?.[1] ?? null
  return { videoId, commentId }
}

/** Identifies the comment we created, so its outcome can be followed up later. */
type PlatformPost = { ok: boolean; error?: string; commentId?: string; permalink?: string }

async function postToReddit(token: string, postId: string, text: string): Promise<PlatformPost> {
  const res = await fetch('https://oauth.reddit.com/api/comment', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': 'SurgeShift/1.0',
    },
    body: new URLSearchParams({ thing_id: `t3_${postId}`, text, api_type: 'json' }),
  })
  type RedditThing = { data?: { name?: string; id?: string; permalink?: string } }
  type RedditCommentResponse = { json?: { errors?: string[][]; data?: { things?: RedditThing[] } } }
  const data = await res.json() as RedditCommentResponse
  const errors = data.json?.errors ?? []
  if (!res.ok || errors.length > 0) return { ok: false, error: errors[0]?.join(' ') ?? `HTTP ${res.status}` }

  const thing = data.json?.data?.things?.[0]?.data
  return {
    ok: true,
    // `name` is the fullname (t1_abc123) the info endpoint wants.
    commentId: thing?.name ?? (thing?.id ? `t1_${thing.id}` : undefined),
    permalink: thing?.permalink ? `https://www.reddit.com${thing.permalink}` : undefined,
  }
}

async function postToYouTube(token: string, videoId: string, commentId: string | null, text: string): Promise<PlatformPost> {
  // Reply to an existing comment, or post a new top-level comment on the video
  if (commentId) {
    const res = await fetch('https://www.googleapis.com/youtube/v3/comments?part=snippet', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ snippet: { parentId: commentId, textOriginal: text } }),
    })
    if (!res.ok) { const e = await res.json() as { error?: { message?: string } }; return { ok: false, error: e.error?.message } }
    const created = await res.json() as { id?: string }
    return {
      ok: true,
      commentId: created.id,
      permalink: created.id ? `https://www.youtube.com/watch?v=${videoId}&lc=${created.id}` : undefined,
    }
  }
  const res = await fetch('https://www.googleapis.com/youtube/v3/commentThreads?part=snippet', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ snippet: { videoId, topLevelComment: { snippet: { textOriginal: text } } } }),
  })
  if (!res.ok) { const e = await res.json() as { error?: { message?: string } }; return { ok: false, error: e.error?.message } }
  const created = await res.json() as { id?: string; snippet?: { topLevelComment?: { id?: string } } }
  // For a thread the comment we care about is the top-level comment inside it.
  const id = created.snippet?.topLevelComment?.id ?? created.id
  return {
    ok: true,
    commentId: id,
    permalink: id ? `https://www.youtube.com/watch?v=${videoId}&lc=${id}` : undefined,
  }
}

export async function postReply(supabase: SupabaseClient, input: PostReplyInput): Promise<PostReplyResult> {
  const { opportunityId, replyText } = input
  if (!opportunityId || !replyText?.trim()) return { ok: false, status: 400, error: 'Missing opportunityId or replyText' }

  const { data: opp } = await supabase
    .from('opportunities')
    .select('id, brand_id, platform, thread_url, title, body, subreddit, source_published_at, drafted_reply, tracked_code, status')
    .eq('id', opportunityId)
    .single()
  if (!opp) return { ok: false, status: 404, error: 'Opportunity not found' }
  const opportunity = opp as Opportunity
  if (opportunity.status === 'posted') return { ok: false, status: 409, error: 'This reply was already posted.' }

  const { data: brand } = await supabase
    .from('brands')
    .select('id, name, url, user_id, subreddits, max_posts_per_day, subreddit_cooldown_days')
    .eq('id', opportunity.brand_id)
    .single()

  // The governor runs before anything is sent. A Reddit ban is permanent, so the
  // server refuses rather than trusting the client to have hidden the button.
  if (brand) {
    const verdict = await evaluatePosting(supabase, brand as PolicyBrand, {
      id: opportunity.id,
      platform: opportunity.platform,
      subreddit: opportunity.subreddit,
      source_published_at: opportunity.source_published_at,
    })
    if (verdict.decision === 'block') {
      return {
        ok: false,
        status: 409,
        error: verdict.reasons.filter(r => r.severity === 'block').map(r => r.message).join(' '),
        policy: verdict,
      }
    }
  }

  // Tag the link so this reply is attributable, reusing the code if Copy already
  // minted one — otherwise the same thread would report under two identities.
  let outgoingText = replyText
  if (brand) {
    const tracked = await buildTrackedReply(supabase, opportunity as OpportunityForTracking, brand as BrandForTracking, replyText)
    outgoingText = tracked.text
  }

  // The workspace owner's connection posts, whoever approved it.
  const { data: conn } = await supabase
    .from('platform_connections')
    .select('*')
    .eq('user_id', input.ownerId)
    .eq('platform', opportunity.platform)
    .single()
  if (!conn) {
    return { ok: false, status: 400, error: `Connect the ${opportunity.platform === 'reddit' ? 'Reddit' : 'YouTube'} account in Settings first.` }
  }

  // A dead refresh token used to fall through as "Bearer undefined" and surface
  // as a cryptic 401 from the platform. Now it is a clear "reconnect" message.
  let token: string
  try {
    token = await getValidToken(supabase, conn as PlatformConnection)
  } catch (err) {
    return { ok: false, status: 502, error: err instanceof TokenRefreshError ? err.message : 'Could not refresh the platform token.' }
  }

  let result: PlatformPost
  if (opportunity.platform === 'reddit') {
    const postId = extractRedditPostId(opportunity.thread_url)
    if (!postId) return { ok: false, status: 400, error: 'Could not extract Reddit post ID from URL' }
    result = await postToReddit(token, postId, outgoingText)
  } else if (opportunity.platform === 'youtube') {
    const { videoId, commentId } = extractYouTubeIds(opportunity.thread_url)
    if (!videoId) return { ok: false, status: 400, error: 'Could not extract YouTube video ID from URL' }
    result = await postToYouTube(token, videoId, commentId, outgoingText)
  } else {
    return { ok: false, status: 400, error: `Auto-posting not supported for ${opportunity.platform}` }
  }
  if (!result.ok) return { ok: false, status: 502, error: result.error ?? 'Platform API error' }

  // Mark as posted, keeping the exact text that went out — the delta between it
  // and drafted_reply is the training signal.
  await supabase.from('opportunities').update({
    status: 'posted',
    posted_at: new Date().toISOString(),
    posted_reply_text: outgoingText,
    approved_by: input.actorId,
    // Remember which comment is ours, or its outcome can never be followed up.
    posted_comment_id: result.commentId ?? null,
    posted_permalink: result.permalink ?? null,
  }).eq('id', opportunityId)

  const signal = await recordPostOutcome(supabase, {
    userId: input.ownerId,
    threadContext: `${opportunity.title ?? ''}\n\n${opportunity.body ?? ''}`.trim(),
    draftedReply: opportunity.drafted_reply,
    postedReply: replyText,
    metadata: {
      opportunity_id: opportunity.id,
      platform: opportunity.platform,
      subreddit: opportunity.subreddit,
      tracked_code: opportunity.tracked_code,
      actor_id: input.actorId,
      actor_name: input.actorName,
    },
  })

  return { ok: true, platform: opportunity.platform, permalink: result.permalink ?? null, signal }
}
