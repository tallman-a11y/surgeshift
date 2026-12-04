import type { SupabaseClient } from '@supabase/supabase-js'
import { makeRefCode, withRef } from '@/lib/attribution'
import { nextSearch } from './markets'
import { searchPlaces, cityState } from './places'
import { domainOf, readSite } from './site'
import { draftOutreach, fillLinks } from './draft'

/**
 * The daily list builder: one nationwide market search, each business's own
 * website read for a public email, a fit judgement, and the three emails drafted
 * — then it waits for Tyler's OK on /outreach. Nothing is sent from here.
 *
 * Paced to the plan (about 15 new people a week): it stops drafting once enough
 * are waiting for approval, so the queue never becomes another wall.
 */

export const MAX_WAITING = 15
export const FIT_MIN = 55

// National chains and franchise corporates: their software is chosen at HQ.
const CHAIN_DOMAINS = /(^|\.)(greystar\.com|invitationhomes\.com|progressresidential\.com|mynd\.co|roofstock\.com|pathlightmgt\.com|firstkeyhomes\.com|amh\.com|tricon\.com|maymont\.com|bhmanagement\.com|cushmanwakefield\.com|cbre\.com|jll\.com|apartments\.com|zillow\.com|realtor\.com|redfin\.com|yelp\.com|facebook\.com|bbb\.org|nextdoor\.com|linkedin\.com)$/i

export type BrandForOutreach = {
  id: string
  user_id: string
  name: string
  url: string
  description: string | null
  voice_notes: string | null
  sender_name: string | null
  outreach_queries: string[] | null
  outreach_video_url: string | null
}

export type BuildReport = {
  brand: string
  waiting: number
  searches: Array<{ query: string; results: number; kept: number; error?: string }>
  drafted: number
  noEmail: number
  notAFit: number
  duplicates: number
  errors: string[]
}

function signupUrl(brandUrl: string): string {
  try { return new URL('/signup', brandUrl).toString() } catch { return brandUrl }
}

export async function buildAndDraft(
  supabase: SupabaseClient,
  brand: BrandForOutreach,
  opts: { deadline: number; maxDrafts?: number },
): Promise<BuildReport> {
  const report: BuildReport = { brand: brand.name, waiting: 0, searches: [], drafted: 0, noEmail: 0, notAFit: 0, duplicates: 0, errors: [] }
  const queries = brand.outreach_queries ?? []
  if (!queries.length) return report

  const { count: waiting } = await supabase
    .from('outreach_prospects').select('id', { count: 'exact', head: true })
    .eq('brand_id', brand.id).eq('status', 'drafted')
  report.waiting = waiting ?? 0
  const room = Math.min(opts.maxDrafts ?? 6, MAX_WAITING - report.waiting)
  if (room <= 0) return report

  const { data: doneRows } = await supabase.from('outreach_searches').select('query').eq('brand_id', brand.id)
  const done = new Set((doneRows ?? []).map(r => r.query as string))

  const { data: suppressed } = await supabase.from('outreach_suppressions').select('email').eq('user_id', brand.user_id)
  const suppressedSet = new Set((suppressed ?? []).map(r => (r.email as string).toLowerCase()))

  // Up to three market searches per run, until there's enough to approve or time runs out.
  for (let s = 0; s < 3 && report.drafted < room && Date.now() < opts.deadline; s++) {
    const next = nextSearch(queries, done)
    if (!next) { report.errors.push('every market has been searched'); break }
    done.add(next.query)

    const { places, error } = await searchPlaces(next.query)
    const search = { query: next.query, results: places.length, kept: 0, ...(error ? { error } : {}) }
    report.searches.push(search)
    if (error) {
      report.errors.push(error)
      break // a key/quota problem won't fix itself on the next market; don't burn the list
    }

    for (const place of places) {
      if (report.drafted >= room || Date.now() > opts.deadline - 25_000) break
      const domain = domainOf(place.website)
      if (!domain || CHAIN_DOMAINS.test(domain)) continue

      const { data: existing } = await supabase
        .from('outreach_prospects').select('id').eq('brand_id', brand.id).eq('domain', domain).maybeSingle()
      if (existing) { report.duplicates++; continue }

      const { city, state } = cityState(place.address)
      const base = {
        brand_id: brand.id,
        company: place.name || domain,
        website: place.website.split('?')[0],
        domain,
        city,
        state,
        source: 'google_places',
        source_ref: place.id,
      }

      const site = await readSite(place.website)
      if (!site?.email) {
        await supabase.from('outreach_prospects').insert({ ...base, status: 'no_email' })
        report.noEmail++
        continue
      }
      if (suppressedSet.has(site.email)) {
        await supabase.from('outreach_prospects').insert({ ...base, email: site.email, status: 'skipped', skip_reason: 'unsubscribed earlier' })
        continue
      }

      let draft
      try {
        draft = await draftOutreach(brand, { company: base.company, website: base.website, city, state, siteTitle: site.title, siteText: site.text }, { hasVideo: !!brand.outreach_video_url })
      } catch (e) {
        report.errors.push(`draft ${domain}: ${e instanceof Error ? e.message : String(e)}`)
        continue
      }
      if (!draft) { report.errors.push(`draft ${domain}: unreadable reply`); continue }

      if (draft.fit_score < FIT_MIN || !draft.email1.trim()) {
        await supabase.from('outreach_prospects').insert({
          ...base, email: site.email, status: 'skipped', fit_score: draft.fit_score, fit_reason: draft.fit_reason,
          skip_reason: 'not a fit',
        })
        report.notAFit++
        continue
      }

      // One tracked code per person: visits and signups from any of the three
      // emails trace back to this prospect (tracked_links.platform = 'email').
      const code = makeRefCode(brand.name)
      const signup = withRef(signupUrl(brand.url), code)
      const video = withRef(brand.outreach_video_url || brand.url, code)
      const { error: linkErr } = await supabase.from('tracked_links').insert({
        code, brand_id: brand.id, opportunity_id: null, target_url: signup, platform: 'email', subreddit: null,
      })

      const { data: prospect, error: insErr } = await supabase.from('outreach_prospects').insert({
        ...base,
        email: site.email,
        contact_name: draft.contact_name,
        fit_score: draft.fit_score,
        fit_reason: draft.fit_reason,
        status: 'drafted',
        tracked_code: linkErr ? null : code,
      }).select('id').single()
      if (insErr || !prospect) { report.errors.push(`save ${domain}: ${insErr?.message}`); continue }

      const links = { link: linkErr ? signupUrl(brand.url) : signup, video: linkErr ? (brand.outreach_video_url || brand.url) : video }
      await supabase.from('outreach_messages').insert([
        { prospect_id: prospect.id, step: 1, subject: draft.subject, body: fillLinks(draft.email1, links, ['link']) },
        { prospect_id: prospect.id, step: 2, subject: null, body: fillLinks(draft.email2, links, ['video']) },
        { prospect_id: prospect.id, step: 3, subject: null, body: fillLinks(draft.email3, links, []) },
      ])
      report.drafted++
      search.kept++
    }

    await supabase.from('outreach_searches').insert({ brand_id: brand.id, query: next.query, results: search.results, kept: search.kept })
  }

  return report
}
