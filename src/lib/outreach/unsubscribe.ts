import { createServiceClient } from '@/lib/supabase/service'

/**
 * Opt someone out, everywhere, immediately. Idempotent: clicking twice, or a mail
 * client's one-click POST plus the page, lands in the same state.
 */
export async function unsubscribeProspect(prospectId: string): Promise<{ ok: boolean; company: string | null; brand: string | null; sender: string | null }> {
  const supabase = createServiceClient()
  const { data: p } = await supabase
    .from('outreach_prospects')
    .select('id, email, company, brand_id, brands!inner(user_id, name, sender_name)')
    .eq('id', prospectId)
    .maybeSingle()
  if (!p) return { ok: false, company: null, brand: null, sender: null }
  const row = p as unknown as { id: string; email: string | null; company: string; brands: { user_id: string; name: string; sender_name: string | null } }

  if (row.email) {
    await supabase.from('outreach_suppressions').upsert(
      { user_id: row.brands.user_id, email: row.email.toLowerCase(), reason: 'unsubscribed' },
      { onConflict: 'user_id,email', ignoreDuplicates: true },
    )
  }
  await supabase.from('outreach_prospects').update({
    status: 'unsubscribed', next_send_at: null, updated_at: new Date().toISOString(),
  }).eq('id', row.id).neq('status', 'unsubscribed')
  await supabase.from('outreach_messages').update({ status: 'cancelled' }).eq('prospect_id', row.id).eq('status', 'draft')
  return { ok: true, company: row.company, brand: row.brands.name, sender: row.brands.sender_name }
}
