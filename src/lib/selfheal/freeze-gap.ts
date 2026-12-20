// Decides whether a long gap between animation frames was the page's own thread
// blocking (a freeze worth reporting) or the device/browser suspending the page
// (sleep, lock screen, app switch). Used by components/SessionMonitor (SurgeShift port of FundShift lib/freezeGap).
//
// 1900221c (2026-12-18): a lender's Safari tab sat idle 12+ minutes on /dashboard,
// then reported a 75 s "UI froze" with no attribution (WebKit has no Long Animation
// Frame timing) next to a "Load failed" fetch, the signature of a device waking
// before its network is back. Nothing of ours was running; the page was suspended.

/** Without Long Animation Frame attribution, a stall longer than this is treated as a
 *  suspension: script that really held the thread this long trips the browser's own
 *  unresponsive-page handling, and Chromium (which has attribution) still reports it. */
export const UNATTRIBUTED_MAX_FREEZE_MS = 30_000;

export type FreezeGapInput = {
  /** performance.now() gap between the two frames. */
  gapMs: number;
  /** Date.now() gap between the same two frames. */
  wallGapMs: number;
  /** Whether Long Animation Frame timing can attribute the stall. */
  attributed: boolean;
  /** performance.now() of the last visibilitychange, or the device coming back
   *  online (-Infinity if none). */
  lastResumeAt: number;
  /** performance.now() when the gap started. */
  gapStart: number;
};

/** Returns why the gap is not a freeze of ours, or null if it should be reported. */
export function suspendedReason(i: FreezeGapInput): string | null {
  // The page went hidden/visible or the network came back during the gap, or right
  // after it (the event can land after the first frame back).
  if (i.lastResumeAt >= i.gapStart) return "page was hidden or the device reconnected";
  // The monotonic clock stopped while the wall clock kept going: the device slept.
  if (i.wallGapMs - i.gapMs > 1_000) return "device slept";
  if (!i.attributed && i.gapMs > UNATTRIBUTED_MAX_FREEZE_MS) return "unattributed stall too long to be script (page suspended)";
  return null;
}
