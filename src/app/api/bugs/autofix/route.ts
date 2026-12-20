import { verifyGithubOidc } from '@/lib/selfheal/githubOidc'
import { AUTOFIX_OUTCOMES, handleAutofixResult, type AutofixOutcome } from '@/lib/selfheal/bugFixes'
import { AUTOFIX_REPO } from '@/lib/selfheal/bugs'

// The self-healing pipeline's callback: GitHub's autofix workflows report how a fix went (live / decision /
// rejected / …). Authenticated by the workflow's own GitHub OIDC token — only this repo's two pipeline workflows,
// running from master, can call it. No shared secret.
export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const WORKFLOW_REFS = ['shift-autofix.yml', 'shift-autofix-review.yml'].map(
  (f) => `${AUTOFIX_REPO}/.github/workflows/${f}@refs/heads/master`,
)
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function text(v: unknown, max: number): string | null {
  return typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null
}

export async function POST(req: Request) {
  const token = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? null
  const claims = await verifyGithubOidc(token, {
    audience: 'surgeshift-autofix',
    repository: AUTOFIX_REPO,
    workflowRefs: WORKFLOW_REFS,
  }).catch(() => null)
  if (!claims) return Response.json({ error: 'unauthorized' }, { status: 401 })

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  const reportId = text(body?.report_id, 64)
  const outcome = text(body?.outcome, 32) as AutofixOutcome | null
  if (!reportId || !UUID.test(reportId)) return Response.json({ error: 'report_id required' }, { status: 400 })
  if (!outcome || !AUTOFIX_OUTCOMES.includes(outcome)) return Response.json({ error: 'unknown outcome' }, { status: 400 })

  let link = text(body?.link, 300)
  if (link && !link.startsWith(`https://github.com/${AUTOFIX_REPO}/`)) link = null

  const res = await handleAutofixResult({
    reportId,
    outcome,
    link,
    summary: text(body?.summary, 400),
    reason: text(body?.reason, 1500),
    question: text(body?.question, 300),
    remaining: text(body?.remaining, 1000),
  })
  return Response.json(res.body, { status: res.status })
}
