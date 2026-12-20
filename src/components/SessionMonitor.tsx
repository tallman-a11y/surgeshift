"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { BUILD, crumb, recentCrumbs, sessionIdOf, traceHeader } from "@/lib/selfheal/session-trace";
import { isCrawlerUserAgent } from "@/lib/selfheal/crawler-ua";
import { suspendedReason } from "@/lib/selfheal/freeze-gap";

// Shift watches the session so nobody has to file anything (SurgeShift port of FundShift's
// SessionMonitor, which came from RealShift; Tyler there: "if she runs into an issue I want Shift to
// tell her issue detected, fixing now"). Detectors below raise an issue; raising it
//   1. files an auto bug report with the session trace (/api/observability/issue → triage → the fix
//      agent), and
//   2. tells the person, in Shift's voice, in a small notice (and a "shift:say" event for any panel
//      that wants to speak it).
// Demo sessions report silently. Anything not caught here they can still just TELL Shift (report_bug).
//
// It also hands Shift the context of a chat call — the page and what they did right before — as
// headers on POST /api/shift/chat, so "this is broken" arrives with the trace attached.

type IssueKind = "crash" | "api" | "deadtap" | "freeze" | "block" | "manual";

const FRIENDLY: Record<IssueKind, string> = {
  crash: "something on this screen just errored",
  api: "a request to the server just failed",
  deadtap: "that control isn't responding",
  freeze: "the screen froze for a moment",
  block: "a view failed to load",
  manual: "I hit a problem",
};

const PROD = process.env.NODE_ENV === "production";
const MAX_ISSUES_PER_SESSION = 4;
const PENDING_KEY = "shift_issue_pending";
// A device waking from sleep (or a tab coming back) fires its timers before the
// network is back; failures in that window are the device's, not ours.
const RESUME_GRACE_MS = 30_000;
// Hidden tabs get their intervals throttled to ~1/min; a longer silence = slept.
const SLEEP_GAP_MS = 90_000;
const PROBE_DELAY_MS = 2_500;

// Browser noise that is not a defect in our code.
const IGNORE = /ResizeObserver loop|^Script error\.?$|Load failed|Failed to fetch|NetworkError|AbortError|aborted|cancell?ed|ChunkLoadError|Loading chunk/i;

function labelOf(el: Element | null): string {
  if (!el) return "?";
  const a = el.closest<HTMLElement>("button, a, [role=button], input, select, textarea, label") ?? (el as HTMLElement);
  const tag = a.tagName.toLowerCase();
  const name = a.getAttribute("aria-label") || a.getAttribute("title")
    || (tag === "input" ? a.getAttribute("placeholder") || a.getAttribute("name") : null)
    || (a.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
  return `${tag}${name ? " " + name : ""}`;
}

export default function SessionMonitor() {
  const pathname = usePathname();
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => { crumb("route", pathname); }, [pathname]);

  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), 12_000);
    return () => window.clearTimeout(t);
  }, [notice]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const w = window as Window & { __shiftMonitor?: boolean; __shiftFetchPatched?: boolean };
    if (w.__shiftMonitor) return; // one monitor per JS context
    // A crawler's session is nobody's session. An app shell's UA is exempt FIRST
    // (WKWebView quirks are not bot signals).
    const shell = /SurgeShiftApp\//.test(navigator.userAgent);
    if (!shell && (navigator.webdriver || isCrawlerUserAgent(navigator.userAgent))) return;
    w.__shiftMonitor = true;

    const seen = new Set<string>();
    let raised = 0;
    const cleanups: Array<() => void> = [];

    function remember(fp: string, kind: IssueKind, id: string | null) {
      try { sessionStorage.setItem(PENDING_KEY, JSON.stringify({ fp, kind, id, build: BUILD, at: Date.now() })); } catch { /* private mode */ }
    }

    function raise(kind: IssueKind, message: string, detail?: Record<string, unknown>) {
      const fp = `${kind}:${message.slice(0, 120)}`;
      if (seen.has(fp) || raised >= MAX_ISSUES_PER_SESSION) return;
      seen.add(fp);
      raised++;
      crumb("issue", fp);
      remember(fp, kind, null);

      if (PROD) {
        const body = JSON.stringify({
          kind,
          message: message.slice(0, 2000),
          detail: detail ?? null,
          route: window.location.pathname,
          build: BUILD,
          sessionId: sessionIdOf(),
          crumbs: recentCrumbs(50),
          viewport: { w: window.innerWidth, h: window.innerHeight },
        });
        fetch("/api/observability/issue", { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true })
          .then((r) => (r.ok ? r.json() : null))
          .then((j) => { if (j?.id) remember(fp, kind, String(j.id)); })
          .catch(() => undefined);
      }

      // Demo sessions report silently.
      if (document.documentElement.classList.contains("demo-mode")) return;
      const text = `Issue detected — ${FRIENDLY[kind]}. I've logged what happened and flagged it for a fix, and I'll tell you in Shift when it's fixed. If it's blocking you, tell me what you were trying to do.`;
      setNotice(text);
      window.dispatchEvent(new CustomEvent("shift:say", { detail: { text, tag: "issue" } }));
    }

    // ── Uncaught errors / rejections ────────────────────────────────────────
    const onError = (e: ErrorEvent) => {
      const msg = e.message || "Uncaught error";
      if (IGNORE.test(msg)) return;
      raise("crash", msg, { filename: e.filename, line: e.lineno });
    };
    const onRejection = (e: PromiseRejectionEvent) => {
      const r = e.reason as { message?: string } | string | undefined;
      const msg = (typeof r === "string" ? r : r?.message) ?? "Unhandled promise rejection";
      if (IGNORE.test(msg)) return;
      raise("crash", msg);
    };
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    cleanups.push(() => { window.removeEventListener("error", onError); window.removeEventListener("unhandledrejection", onRejection); });

    // ── Failed API calls (5xx or network) ────────────────────────────────────
    // A network failure counts only if the tab is visible, the device isn't just waking, and the
    // server answers a probe a moment later (reachable, yet this call still couldn't get through).
    // Otherwise it's a crumb (RealShift/FundShift: a laptop waking from sleep is not a bug).
    let resumedAt = 0;
    let lastBeat = Date.now();
    const markResume = () => { resumedAt = Date.now(); };
    const sleepBeat = window.setInterval(() => {
      const now = Date.now();
      if (now - lastBeat > SLEEP_GAP_MS) resumedAt = now;
      lastBeat = now;
    }, 5_000);
    const onVisResume = () => { if (document.visibilityState === "visible") markResume(); };
    document.addEventListener("visibilitychange", onVisResume);
    window.addEventListener("online", markResume);
    cleanups.push(() => {
      window.clearInterval(sleepBeat);
      document.removeEventListener("visibilitychange", onVisResume);
      window.removeEventListener("online", markResume);
    });
    if (!w.__shiftFetchPatched) {
      w.__shiftFetchPatched = true;
      const orig = window.fetch.bind(window);
      const confirmUnreachable = async (path: string) => {
        const now = Date.now();
        if (now - lastBeat > SLEEP_GAP_MS) resumedAt = now; // the beat hasn't caught the wake yet
        if (document.visibilityState !== "visible" || !navigator.onLine || now - resumedAt < RESUME_GRACE_MS) {
          crumb("api", `network ${path} (device waking/offline — not reported)`);
          return;
        }
        await new Promise((r) => setTimeout(r, PROBE_DELAY_MS));
        try {
          const probe = await orig("/api/version", { cache: "no-store" });
          if (probe.ok && Date.now() - resumedAt < RESUME_GRACE_MS + PROBE_DELAY_MS) {
            crumb("api", `network ${path} (device just reconnected — not reported)`);
            return;
          }
        } catch {
          crumb("api", `network ${path} (device offline — not reported)`);
          return;
        }
        raise("api", `${path} failed to reach the server`);
      };
      window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        const path = url.startsWith("/") ? url.split(/[?#]/)[0] : (() => { try { const u = new URL(url); return u.origin === location.origin ? u.pathname : ""; } catch { return ""; } })();
        const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
        const watch = path.startsWith("/api/") && !path.startsWith("/api/observability/") && !path.startsWith("/api/version");
        // A chat call to Shift carries the page and what they did right before (lib/selfheal/tools.ts).
        if (path === "/api/shift/chat" && method === "POST") {
          try {
            const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
            headers.set("x-shift-route", location.pathname.slice(0, 300));
            headers.set("x-shift-build", BUILD.slice(0, 64));
            const trace = traceHeader(recentCrumbs(25));
            if (trace) headers.set("x-shift-trace", trace);
            init = { ...init, headers };
          } catch { /* never block the chat over context */ }
        }
        try {
          const res = await orig(input, init);
          if (watch && res.status >= 500) {
            crumb("api", `${res.status} ${path}`);
            raise("api", `${method} ${path} → ${res.status}`);
          }
          return res;
        } catch (err) {
          if (watch && !/abort/i.test(String((err as Error)?.name ?? err))) {
            crumb("api", `network ${path}`);
            void confirmUnreachable(path);
          }
          throw err;
        }
      };
    }

    // ── Clicks → crumbs, plus the dead-tap detector ──────────────────────────
    // Three taps on the same element within 2.5s with NO structural change to the page in between =
    // the control isn't doing anything. Style mutations are ignored on purpose (attributes aren't observed).
    let mutatedAt = 0;
    const mo = new MutationObserver(() => { mutatedAt = Date.now(); });
    mo.observe(document.body, { childList: true, subtree: true, characterData: true });
    cleanups.push(() => mo.disconnect());
    let tapTarget: EventTarget | null = null;
    let tapCount = 0;
    let tapFirst = 0;
    let tapPath = "";
    const onClick = (e: MouseEvent) => {
      const el = e.target as Element | null;
      const label = labelOf(el);
      crumb("click", label);
      const now = Date.now();
      if (e.target === tapTarget && now - tapFirst < 2500 && tapPath === location.pathname) {
        tapCount++;
        if (tapCount >= 3 && mutatedAt < tapFirst) {
          raise("deadtap", `${label} on ${location.pathname}`);
          tapCount = 0;
        }
      } else {
        tapTarget = e.target; tapCount = 1; tapFirst = now; tapPath = location.pathname;
      }
    };
    document.addEventListener("click", onClick, true);
    cleanups.push(() => document.removeEventListener("click", onClick, true));

    // ── Freeze detector (main thread stalled while visible) ──────────────────
    // Chrome's Long Animation Frame timing names the script behind a stall.
    type LoafScript = { invoker?: string; invokerType?: string; sourceURL?: string; sourceFunctionName?: string; duration: number };
    type Loaf = { startTime: number; duration: number; blockingDuration?: number; renderStart?: number; scripts?: LoafScript[] };
    const loafs: Loaf[] = [];
    let loafObs: PerformanceObserver | null = null;
    try {
      if (PerformanceObserver.supportedEntryTypes?.includes("long-animation-frame")) {
        loafObs = new PerformanceObserver((list) => {
          for (const e of list.getEntries() as unknown as Loaf[]) {
            loafs.push(e);
            if (loafs.length > 30) loafs.shift();
          }
        });
        loafObs.observe({ type: "long-animation-frame", buffered: false });
      }
    } catch { /* not supported: freezes still report, just without attribution */ }
    const blockersBetween = (from: number, to: number) => {
      if (!loafObs) return { attribution: "unsupported" };
      loafs.push(...(loafObs.takeRecords() as unknown as Loaf[]));
      const recent = loafs.filter((f) => f.startTime + f.duration >= from && f.startTime <= to);
      if (recent.length === 0) return { attribution: "none: nothing on the page's thread ran long (browser or device stall)" };
      const scripts = recent
        .flatMap((f) => f.scripts ?? [])
        .sort((a, b) => b.duration - a.duration)
        .slice(0, 4)
        .map((s) => ({
          ms: Math.round(s.duration),
          what: [s.invokerType, s.invoker].filter(Boolean).join(" ").slice(0, 100),
          fn: s.sourceFunctionName?.slice(0, 60) || undefined,
          src: s.sourceURL ? s.sourceURL.replace(/^https?:\/\/[^/]+/, "").replace(/\?.*$/, "").slice(0, 100) : undefined,
        }));
      const longest = recent.reduce((a, b) => (b.duration > a.duration ? b : a));
      const renderMs = longest.renderStart ? Math.round(longest.startTime + longest.duration - longest.renderStart) : undefined;
      return { attribution: "long-animation-frame", frames: recent.length, longestFrameMs: Math.round(longest.duration), renderMs, scripts };
    };
    let last = performance.now();
    let lastWall = Date.now();
    let ignoreUntil = 0;
    let lastResumeAt = -Infinity;
    let raf = 0;
    const onVis = () => { ignoreUntil = performance.now() + 3000; last = performance.now(); lastWall = Date.now(); lastResumeAt = performance.now(); };
    const onOnline = () => { lastResumeAt = performance.now(); };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("online", onOnline);
    const tick = () => {
      const now = performance.now();
      const gap = now - last;
      const wallNow = Date.now();
      const wallGap = wallNow - lastWall;
      last = now;
      lastWall = wallNow;
      if (gap > 2500 && document.visibilityState === "visible" && now > ignoreUntil) {
        const route = location.pathname;
        const from = now - gap;
        // The stalled frame's timing entry only arrives once that frame ends, so wait for it.
        setTimeout(() => {
          const blocking = blockersBetween(from, now);
          // Nothing on the page's thread ran long: rendering paused (browser/GPU/device), our code didn't block.
          if (blocking.attribution.startsWith("none:")) {
            crumb("freeze", `${Math.round(gap)}ms render pause, nothing on the page's thread ran long (not reported)`);
            return;
          }
          const suspended = suspendedReason({ gapMs: gap, wallGapMs: wallGap, attributed: blocking.attribution === "long-animation-frame", lastResumeAt, gapStart: from });
          if (suspended) {
            crumb("freeze", `${Math.round(gap)}ms gap, ${suspended} (not reported)`);
            return;
          }
          raise("freeze", "UI froze", { ms: Math.round(gap), route, blocking });
        }, 1000);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    cleanups.push(() => { cancelAnimationFrame(raf); document.removeEventListener("visibilitychange", onVis); window.removeEventListener("online", onOnline); loafObs?.disconnect(); });

    // ── Console errors → crumbs (context, not an issue by themselves) ────────
    const origConsoleError = console.error;
    console.error = (...args: unknown[]) => {
      try { crumb("console", args.map((a) => (a instanceof Error ? a.message : typeof a === "string" ? a : JSON.stringify(a))).join(" ").slice(0, 160)); } catch { /* ignore */ }
      origConsoleError(...args);
    };
    cleanups.push(() => { console.error = origConsoleError; });

    // ── Other components can raise an issue ──────────────────────────────────
    const onIssue = (e: Event) => {
      const d = (e as CustomEvent).detail as { kind?: IssueKind; message?: string; detail?: Record<string, unknown> } | undefined;
      if (!d?.message) return;
      raise(d.kind && d.kind in FRIENDLY ? d.kind : "manual", d.message, d.detail);
    };
    window.addEventListener("shift:issue", onIssue);
    cleanups.push(() => window.removeEventListener("shift:issue", onIssue));

    return () => {
      for (const c of cleanups) c();
      w.__shiftMonitor = false;
    };
  }, []);

  if (!notice) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed z-50 bottom-4 right-4 left-4 sm:left-auto sm:max-w-sm rounded-xl px-4 py-3 text-sm shadow-lg"
      style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
    >
      <div className="flex items-start gap-3">
        <p className="flex-1 leading-relaxed">
          <span className="font-semibold" style={{ color: "var(--color-accent)" }}>Shift · </span>
          {notice}
        </p>
        <button type="button" aria-label="Dismiss" onClick={() => setNotice(null)} className="shrink-0 text-xs" style={{ color: "var(--color-text-muted)" }}>
          ✕
        </button>
      </div>
    </div>
  );
}
