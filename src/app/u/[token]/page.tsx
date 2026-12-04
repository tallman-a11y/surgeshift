import { verifyUnsubscribeToken } from '@/lib/outreach/compliance'
import { unsubscribeProspect } from '@/lib/outreach/unsubscribe'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Unsubscribed', robots: { index: false } }

/**
 * Where the footer's unsubscribe link lands. Opening it is the opt-out — no
 * login, no "are you sure", no second step.
 */
export default async function UnsubscribePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  const id = verifyUnsubscribeToken(decodeURIComponent(token))
  const result = id ? await unsubscribeProspect(id) : { ok: false, company: null, brand: null, sender: null }

  return (
    <main style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#f6f7f9', padding: 16, fontFamily: '-apple-system, Segoe UI, sans-serif' }}>
      <div style={{ maxWidth: 440, background: '#fff', border: '1px solid #e3e6ec', borderRadius: 12, padding: '28px 28px 24px', color: '#1a1d26' }}>
        <h1 style={{ fontSize: 20, margin: '0 0 8px' }}>{result.ok ? 'You’re unsubscribed' : 'This link didn’t work'}</h1>
        <p style={{ fontSize: 15, lineHeight: 1.55, color: '#4a5060', margin: 0 }}>
          {result.ok
            ? `You won’t get any more emails from ${result.sender?.split(' ')[0] ?? 'us'}${result.brand ? ` about ${result.brand}` : ''}. Sorry for the interruption.`
            : 'The link may be incomplete. Reply to the email with “unsubscribe” and you won’t hear from us again.'}
        </p>
      </div>
    </main>
  )
}
