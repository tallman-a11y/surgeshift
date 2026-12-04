/**
 * Nationwide, per Tyler (2026-12-03). The 100 largest US metros by population,
 * interleaved by region so consecutive days don't all land in one part of the
 * country. The build job walks this list, one (market × query) search at a time,
 * and never repeats a search (outreach_searches).
 */
export const MARKETS: string[] = [
  'Houston, TX', 'Atlanta, GA', 'Phoenix, AZ', 'Chicago, IL', 'Philadelphia, PA',
  'Dallas, TX', 'Tampa, FL', 'Denver, CO', 'Detroit, MI', 'Charlotte, NC',
  'San Antonio, TX', 'Orlando, FL', 'Las Vegas, NV', 'Columbus, OH', 'Pittsburgh, PA',
  'Austin, TX', 'Jacksonville, FL', 'Salt Lake City, UT', 'Indianapolis, IN', 'Baltimore, MD',
  'Fort Worth, TX', 'Nashville, TN', 'Sacramento, CA', 'Kansas City, MO', 'Richmond, VA',
  'Oklahoma City, OK', 'Memphis, TN', 'Portland, OR', 'St. Louis, MO', 'Raleigh, NC',
  'Tulsa, OK', 'Birmingham, AL', 'Tucson, AZ', 'Cincinnati, OH', 'Virginia Beach, VA',
  'El Paso, TX', 'Louisville, KY', 'Albuquerque, NM', 'Cleveland, OH', 'Hartford, CT',
  'Little Rock, AR', 'New Orleans, LA', 'Boise, ID', 'Milwaukee, WI', 'Providence, RI',
  'Omaha, NE', 'Greenville, SC', 'Colorado Springs, CO', 'Minneapolis, MN', 'Buffalo, NY',
  'Wichita, KS', 'Knoxville, TN', 'Spokane, WA', 'Grand Rapids, MI', 'Rochester, NY',
  'Des Moines, IA', 'Columbia, SC', 'Fresno, CA', 'Dayton, OH', 'Albany, NY',
  'Baton Rouge, LA', 'Charleston, SC', 'Bakersfield, CA', 'Akron, OH', 'Allentown, PA',
  'Lexington, KY', 'Chattanooga, TN', 'Reno, NV', 'Toledo, OH', 'Syracuse, NY',
  'Jackson, MS', 'Augusta, GA', 'Ogden, UT', 'Madison, WI', 'Harrisburg, PA',
  'Huntsville, AL', 'Savannah, GA', 'Fort Myers, FL', 'Springfield, MO', 'Scranton, PA',
  'Mobile, AL', 'Pensacola, FL', 'Stockton, CA', 'Lansing, MI', 'Worcester, MA',
  'Shreveport, LA', 'Lakeland, FL', 'Provo, UT', 'Fort Wayne, IN', 'Greensboro, NC',
  'Corpus Christi, TX', 'Montgomery, AL', 'Palm Bay, FL', 'Youngstown, OH', 'Durham, NC',
  'Lubbock, TX', 'Killeen, TX', 'Winston-Salem, NC', 'Evansville, IN', 'Topeka, KS',
]

/** The next search to run: walk markets × queries in order, skipping any already run. */
export function nextSearch(queries: string[], done: Set<string>): { query: string; market: string } | null {
  for (const market of MARKETS) {
    for (const q of queries) {
      const query = `${q} in ${market}`
      if (!done.has(query)) return { query, market }
    }
  }
  return null
}
