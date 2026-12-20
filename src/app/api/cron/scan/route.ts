import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { runScan } from '@/lib/scanner'

export const runtime = 'nodejs'
export const maxDuration = 300

// Vercel cron hits this with no user session, so the cookie-based client sees
// nothing under RLS (brands → [] → "No active brands", forever). Use the
// service-role client for the whole run: reading brands, de-duping, inserting
// opportunities and logging scan_runs.
export async function GET(req: NextRequest) {
  const auth = req.headers.get('authorization')
  if (auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const supabase = createServiceClient()

  // `?brand=<id>` scans one brand now (same CRON_SECRET gate) — used to run a newly
  // added or refreshed brand's first scan without re-scanning (and re-paying for)
  // every other brand. The daily cron passes nothing and scans them all.
  const only = req.nextUrl.searchParams.get('brand')
  if (only && !/^[0-9a-f-]{36}$/i.test(only)) {
    return NextResponse.json({ error: 'brand must be a brand id' }, { status: 400 })
  }

  let query = supabase.from('brands').select('*').eq('active', true)
  if (only) query = query.eq('id', only)
  const { data: brands, error } = await query

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  if (!brands || brands.length === 0) {
    return NextResponse.json({ message: 'No active brands' })
  }

  type BrandRow = {
    id: string
    name: string
    tagline: string
    description: string
    url: string
    voice_notes?: string
    keywords: string[]
    subreddits: string[]
    user_id: string
  }

  const results = []
  for (const brand of brands as BrandRow[]) {
    try {
      const scanResults = await runScan(brand, brand.user_id, supabase, { maxToScore: 40 })
      results.push({ brand: brand.name, ...scanResults[0] })
    } catch (err) {
      results.push({ brand: brand.name, error: String(err) })
    }
  }

  return NextResponse.json({ scanned: results.length, results })
}
