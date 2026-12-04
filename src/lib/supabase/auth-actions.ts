'use server'

import { createClient } from './server'
import { redirect } from 'next/navigation'

/** Only a same-site path ("/picks"), never "//evil.com" or a full URL. */
export async function safeNext(next: string | null | undefined): Promise<string> {
  return next && next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\') ? next : '/app'
}

export async function signIn(email: string, password: string, next?: string | null) {
  const supabase = await createClient()
  const { error } = await supabase.auth.signInWithPassword({ email, password })
  if (error) return { error: error.message }
  redirect(await safeNext(next))
}

export async function signOut() {
  const supabase = await createClient()
  await supabase.auth.signOut()
  redirect('/login')
}
