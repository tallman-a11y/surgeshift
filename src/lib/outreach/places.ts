/**
 * Google Places (New) text search: the business listings behind "property
 * management company in Tulsa, OK" — name, website and address. The website is
 * what matters: the public business email lives there.
 */

export type Place = {
  id: string
  name: string
  website: string
  address: string
}

type PlacesResponse = {
  places?: Array<{
    id: string
    displayName?: { text?: string }
    websiteUri?: string
    formattedAddress?: string
    businessStatus?: string
  }>
  error?: { message?: string; status?: string }
}

export async function searchPlaces(textQuery: string): Promise<{ places: Place[]; error: string | null }> {
  const key = process.env.GOOGLE_PLACES_API_KEY
  if (!key) return { places: [], error: 'GOOGLE_PLACES_API_KEY is not set' }

  const res = await fetch('https://places.googleapis.com/v1/places:searchText', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': key,
      'X-Goog-FieldMask': 'places.id,places.displayName,places.websiteUri,places.formattedAddress,places.businessStatus',
    },
    body: JSON.stringify({ textQuery, pageSize: 20 }),
  })
  const data = await res.json().catch(() => ({})) as PlacesResponse
  if (!res.ok) return { places: [], error: data.error?.message ?? `Places HTTP ${res.status}` }

  const places = (data.places ?? [])
    .filter(p => p.websiteUri && (!p.businessStatus || p.businessStatus === 'OPERATIONAL'))
    .map(p => ({
      id: p.id,
      name: p.displayName?.text ?? '',
      website: p.websiteUri as string,
      address: p.formattedAddress ?? '',
    }))
  return { places, error: null }
}

/** "123 Main St, Tulsa, OK 74103, USA" → { city: "Tulsa", state: "OK" } */
export function cityState(address: string): { city: string | null; state: string | null } {
  const parts = address.split(',').map(s => s.trim()).filter(Boolean)
  if (parts.length >= 3) {
    const stateZip = parts[parts.length - 2].match(/^([A-Z]{2})\b/)
    return { city: parts[parts.length - 3] ?? null, state: stateZip?.[1] ?? null }
  }
  return { city: null, state: null }
}
