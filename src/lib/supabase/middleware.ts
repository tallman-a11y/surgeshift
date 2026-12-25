import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'

export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() { return request.cookies.getAll() },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))
          supabaseResponse = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          )
        },
      },
    }
  )

  const { data: { user } } = await supabase.auth.getUser()

  const pathname = request.nextUrl.pathname
  const isAuthPage = pathname === '/login' || pathname.startsWith('/auth')
  const isApiRoute = pathname.startsWith('/api')
  // /u/<token> is the unsubscribe page a cold-email recipient opens — never behind a login.
  // /privacy and /terms are linked from the sign-in screen, so they must open without one.
  const isLegalPage = pathname === '/privacy' || pathname === '/terms'
  const isPublic = isAuthPage || isApiRoute || pathname === '/' || pathname.startsWith('/u/') || isLegalPage

  if (!user && !isPublic) {
    const url = request.nextUrl.clone()
    url.pathname = '/login'
    url.search = ''
    // Remember where they were going (the morning email links straight to /picks).
    url.searchParams.set('next', pathname + request.nextUrl.search)
    return NextResponse.redirect(url)
  }

  if (user && isAuthPage) {
    const url = request.nextUrl.clone()
    const next = request.nextUrl.searchParams.get('next')
    url.search = ''
    url.pathname = next && next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\') ? next.split('?')[0] : '/app'
    return NextResponse.redirect(url)
  }

  return supabaseResponse
}
