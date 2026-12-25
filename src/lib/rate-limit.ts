/**
 * A small in-memory limiter for routes a signed-in person calls by hand (an answer, a
 * disconnect, deleting the account).
 *
 * It lives in the memory of one server instance: it stops a tight loop or a stuck
 * button from hammering a route, and that is all it promises. It is not a count shared
 * across instances, so it is never the only thing protecting a route: each route still
 * checks who is signed in and refuses requests another site started.
 */
const hits = new Map<string, number[]>()

/** True when `key` has made fewer than `max` calls in the last `windowMs`, and counts this one. */
export function allow(key: string, max: number, windowMs: number, now = Date.now()): boolean {
  const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs)
  if (recent.length >= max) {
    hits.set(key, recent)
    return false
  }
  recent.push(now)
  hits.set(key, recent)
  // Keep the map from growing without end on a long-lived instance.
  if (hits.size > 5000) {
    for (const [k, v] of hits) if (!v.some((t) => now - t < windowMs)) hits.delete(k)
  }
  return true
}

/** Test helper: forget every count. */
export function resetRateLimits(): void {
  hits.clear()
}
