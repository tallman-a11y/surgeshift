// Report a self-healing pipeline outcome to the app (src/app/api/bugs/autofix).
// Signed with this run's GitHub OIDC token (needs `permissions: id-token: write`), which the
// app verifies against GitHub's keys — no shared secret.
import { execFileSync } from "node:child_process";

export const APP = process.env.APP_URL || "https://surgeshiftai.com";
export const REPO = process.env.GITHUB_REPOSITORY || "tallman-a11y/surgeshift";
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Starts the PR comment that carries the app's copy of the report to Shift's reviewer.
export const REPORT_MARK = "<!-- shift-report -->";

export function gh(args) {
  return execFileSync("gh", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim();
}
export function ghJson(args) {
  const out = gh(args);
  return out ? JSON.parse(out) : null;
}

export async function reportOutcome(payload) {
  const url = process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const tok = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!url || !tok) throw new Error("no OIDC token available (the workflow needs id-token: write)");
  const idRes = await fetch(`${url}&audience=surgeshift-autofix`, { headers: { Authorization: `bearer ${tok}` } });
  if (!idRes.ok) throw new Error(`OIDC token request failed: ${idRes.status}`);
  const { value } = await idRes.json();
  for (let i = 0; i < 3; i++) {
    try {
      const res = await fetch(`${APP}/api/bugs/autofix`, {
        method: "POST",
        headers: { Authorization: `Bearer ${value}`, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const text = await res.text();
      console.log(`[callback] ${payload.outcome} → ${res.status} ${text.slice(0, 500)}`);
      if (res.status < 500) return { status: res.status, text };
    } catch (e) {
      console.log(`[callback] ${payload.outcome} → network error: ${e.message}`);
    }
    await sleep(5000 * (i + 1));
  }
  return { status: 0, text: "callback failed" };
}
