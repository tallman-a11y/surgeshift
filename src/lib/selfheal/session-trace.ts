// Client-side session trace: a small ring buffer of what the user has been doing
// (routes, clicks, companion events, failed requests). It never leaves the
// browser on its own — SessionMonitor ships it in two cases: attached to an
// auto-detected issue (so the trace shows what led up to it), and on chat calls to Shift.
// (SurgeShift has no heartbeat yet — drainCrumbs is kept for it).
// Nothing typed into inputs is ever recorded; only element labels and routes.

export const BUILD = process.env.NEXT_PUBLIC_BUILD_ID || "dev";

export type Crumb = { t: number; k: string; d?: string };

const MAX = 120;
const buf: Crumb[] = [];
let pendingStart = 0; // first crumb not yet shipped by a heartbeat

export function sessionIdOf(): string {
  try {
    let id = sessionStorage.getItem("shift_session_id");
    if (!id) {
      id = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
      sessionStorage.setItem("shift_session_id", id);
    }
    return id;
  } catch {
    return "nosess";
  }
}

export function crumb(k: string, d?: string): void {
  buf.push({ t: Date.now(), k, d: d ? d.slice(0, 160) : undefined });
  if (buf.length > MAX) {
    const drop = buf.length - MAX;
    buf.splice(0, drop);
    pendingStart = Math.max(0, pendingStart - drop);
  }
}

/** The last `n` crumbs, oldest first — attached to issue reports. */
export function recentCrumbs(n = 40): Crumb[] {
  return buf.slice(-n);
}

/** Crumbs added since the last drain — shipped by the heartbeat. */
export function drainCrumbs(): Crumb[] {
  const out = buf.slice(pendingStart);
  pendingStart = buf.length;
  return out;
}

/** The chat call's trace header stays well under any proxy's header limit. */
export const MAX_TRACE_HEADER = 3_500;

/** The newest crumbs that fit in one header, URI-encoded (headers carry ASCII only). Empty if none fit. */
export function traceHeader(crumbs: Crumb[], max = MAX_TRACE_HEADER): string {
  let rows = crumbs.slice(-25);
  let enc = encodeURIComponent(JSON.stringify(rows));
  while (enc.length > max && rows.length > 1) {
    rows = rows.slice(Math.ceil(rows.length / 4));
    enc = encodeURIComponent(JSON.stringify(rows));
  }
  return enc.length > max ? "" : enc;
}
