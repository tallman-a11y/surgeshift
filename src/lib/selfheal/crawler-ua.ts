// Crawler check for the session monitor and its ingest route (port of FundShift
// lib/crawlerUa.ts). Link-preview and index crawlers render pages but skip lazy
// chunks, so they file ChunkLoadErrors no person ever saw (FundShift 2026-12-08/13/14).
// The shared @allshift/platform botSignals replaces this when SurgeShift adopts it.
//
// An app shell is exempt FIRST: WKWebView reports are real users even when they
// look odd (RealShift lost every app error report for two weeks to that).

const UA_CRAWLER =
  /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|prerender|puppeteer|playwright|phantomjs|selenium|screenshot|facebookexternalhit|meta-externalagent|webindexer|embedly|python-requests|go-http|java\/|curl\/|wget|axios|node-fetch|okhttp|scrapy|applebot|bingpreview|yandex|baidu|duckduck|gptbot|claudebot|ccbot/i;

const SHELL_UA = /SurgeShiftApp\//;

export function isCrawlerUserAgent(ua: string | null | undefined, opts: { shellHeader?: string | null } = {}): boolean {
  if (opts.shellHeader) return false;
  const s = (ua ?? "").trim();
  if (SHELL_UA.test(s)) return false;
  if (!s) return true;
  return UA_CRAWLER.test(s);
}
