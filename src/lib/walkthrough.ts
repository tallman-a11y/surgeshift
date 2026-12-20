/**
 * Shift's first-sign-in walkthrough for workspace members (Angela, Maureen).
 *
 * Scripted on purpose: the first five minutes have to be right every time, so the tour is
 * fixed copy driven by real numbers (today's picks, the brands), not a model's improvisation.
 * Free typing in the middle of the tour still goes to Shift in chat; the tour waits and offers
 * "Continue the tour" afterwards.
 *
 * Progress lives in workspace_members.walkthrough ({ step, done }) per person, so it resumes
 * on any device where they left off. Pure module: no I/O, safe on server and client.
 */

export type WalkthroughContext = {
  firstName: string
  ownerName: string
  brands: Array<{ name: string; tagline: string | null }>
  picksToday: number
}

export type QuickReply = {
  label: string
  /** next: advance one step · later: pause here · done: finish the tour */
  action: 'next' | 'later' | 'done'
  /** Open this page after saving progress. */
  href?: string
}

type Step = {
  id: string
  text: (c: WalkthroughContext) => string
  replies: (c: WalkthroughContext) => QuickReply[]
}

const NEXT_LATER: QuickReply[] = [{ label: 'Next', action: 'next' }, { label: 'Later', action: 'later' }]

function brandLines(c: WalkthroughContext): string {
  if (c.brands.length === 0) return `${c.ownerName}'s products`
  return c.brands.map(b => `- **${b.name}**${b.tagline ? ` — ${b.tagline}` : ''}`).join('\n')
}

function picksLine(c: WalkthroughContext): string {
  if (c.picksToday === 0) return 'There are no picks waiting right this minute; a fresh set arrives every morning.'
  return `Today there ${c.picksToday === 1 ? 'is **1 pick**' : `are **${c.picksToday} picks**`} waiting.`
}

export const STEPS: Step[] = [
  {
    id: 'welcome',
    text: c => `Hi ${c.firstName}, I'm Shift. ${c.ownerName} gave you full access to SurgeShift so you can help decide which replies go out.

I'll walk you through it one step at a time. It takes about two minutes, and you can stop whenever you like.`,
    replies: () => [{ label: "Let's go", action: 'next' }, { label: 'Later', action: 'later' }],
  },
  {
    id: 'what',
    text: c => `**What SurgeShift does**

Every day I look through Reddit, YouTube and other places for people asking questions that ${c.ownerName}'s products answer:
${brandLines(c)}

For each conversation I write a helpful reply in ${c.ownerName}'s voice. Your part is deciding which replies go out.`,
    replies: () => NEXT_LATER,
  },
  {
    id: 'picks',
    text: c => `**Today's picks**

I find far more conversations than anyone could answer, so each day I pick out the few best ones. That short list is the place to start. ${picksLine(c)}

You can open **Picks** from the menu any time.`,
    replies: c => [
      ...(c.picksToday > 0 ? [{ label: "Show me today's picks", action: 'next' as const, href: '/picks' }] : []),
      ...NEXT_LATER,
    ],
  },
  {
    id: 'card',
    text: () => `**Reading a card**

Each pick is a card with:
- a **score** from 0 to 100 for how good a fit the conversation is (80 and up is strong)
- what the person posted, and a short line in italics saying **why** I picked it
- **Open Thread**, to see the original post exactly as they wrote it
- the **reply I drafted**, in a box you can type in`,
    replies: () => NEXT_LATER,
  },
  {
    id: 'choices',
    text: c => `**Your three choices**

- **Approve**: the reply is good, so send it.
- **Edit**: click into the reply box and change anything that doesn't sound right, then approve.
- **Dismiss**: not a fit. Tap **Dismiss**, or tell me why here so I learn from it.

Every edit and every dismissal teaches me ${c.ownerName}'s voice and what to stop bringing you.`,
    replies: () => NEXT_LATER,
  },
  {
    id: 'approving',
    text: c => `**What approving does**

Approving posts the reply **publicly, under ${c.ownerName}'s accounts**, so only approve what you'd be happy for ${c.ownerName} to have said.

- **YouTube**: tap **Post Reply** and it goes out right away.
- **Reddit**: tap **Copy**, then **Open Thread**, paste it as a comment, then come back and tap **I posted it**.

A safety check also stops anything that would break a community's rules or post too often.`,
    replies: () => NEXT_LATER,
  },
  {
    id: 'feedback',
    text: c => `**Tell me anything**

If something looks broken or confusing, or you have an idea to make SurgeShift better, type it right here in your own words, the way you'd text ${c.ownerName}. That's all you need to do. I'll take it from there.`,
    replies: () => [{ label: 'Got it', action: 'next' }],
  },
  {
    id: 'done',
    text: c => `**That's the tour, ${c.firstName}.**

Start with today's picks, and ask me anything along the way.`,
    replies: c => [
      ...(c.picksToday > 0 ? [{ label: "Open today's picks", action: 'done' as const, href: '/picks' }] : []),
      { label: 'Thanks, Shift', action: 'done' },
    ],
  },
]

export const LAST_STEP = STEPS.length - 1

export function clampStep(n: unknown): number {
  const v = typeof n === 'number' && Number.isFinite(n) ? Math.floor(n) : 0
  return Math.min(Math.max(v, 0), LAST_STEP)
}

export type StepView = { id: string; text: string; replies: QuickReply[] }

/** The message Shift shows for a step. `resuming` adds the welcome-back line. */
export function stepView(step: number, c: WalkthroughContext, resuming = false): StepView {
  const s = STEPS[clampStep(step)]
  const text = s.text(c)
  return {
    id: s.id,
    text: resuming && step > 0 ? `Welcome back, ${c.firstName}. Let's pick up where we left off.\n\n${text}` : text,
    replies: s.replies(c),
  }
}

/** The step to save after a reply: next advances; later stays put; done finishes. */
export function afterReply(step: number, action: QuickReply['action']): { step: number; done: boolean } {
  const cur = clampStep(step)
  if (action === 'done') return { step: LAST_STEP, done: true }
  if (action === 'later') return { step: cur, done: false }
  const next = clampStep(cur + 1)
  // Reaching the last step finishes the tour; its message is the sign-off.
  return { step: next, done: next === LAST_STEP }
}

export const PAUSE_TEXT = (c: WalkthroughContext) =>
  `No problem, ${c.firstName}. I'll pick up right here next time you open Shift. Ask me anything in the meantime.`

export const MEMBER_PROMPTS = [
  "What are today's best picks?",
  'Walk me through how approving works',
  "Show me what's been posted this week",
  'I have an idea or found a problem',
]
