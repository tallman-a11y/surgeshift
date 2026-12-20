// After the fix agent runs (shift-autofix.yml). An opened PR goes on to Shift's reviewer
// (CI → shift-autofix-review.yml). Otherwise report what happened: a "Decision needed" issue
// is the one kind of thing Tyler is asked about; anything else means no fix was made.
import { REPO, REPORT_MARK, gh, ghJson, reportOutcome } from "./shift-callback.mjs";

const log = (...a) => console.log("[after-agent]", ...a);
const BUG = process.env.BUG_ID ?? "";
const quote = (s) => s.trim().split(/\r?\n/).map((l) => `> ${l}`).join("\n");

if (!/^[0-9a-f-]{36}$/i.test(BUG)) {
  log("no bug id; nothing to report");
} else {
  const prs = ghJson(["pr", "list", "-R", REPO, "--head", `autofix/${BUG}`, "--state", "open", "--json", "number,url"]) ?? [];
  if (prs.length) {
    log(`PR opened: ${prs[0].url}; Shift's reviewer takes it from here`);
    // The reviewer checks the fix against the WHOLE report, so it gets the app's copy rather
    // than the agent's quote of it (autofix-review.mjs reportedText).
    const report = (process.env.REPORT_TEXT ?? "").trim();
    const carried = (process.env.FEEDBACK ?? "").trim();
    if (report) {
      const body = [
        REPORT_MARK,
        `**What the user reported** (the app's copy, attempt ${process.env.ATTEMPT || 1}):`,
        quote(report),
        ...(carried ? ["**Carried over from the previous attempt:**", quote(carried)] : []),
      ].join("\n\n");
      try {
        gh(["pr", "comment", String(prs[0].number), "-R", REPO, "--body", body]);
      } catch (e) {
        log(`couldn't post the report on the PR: ${e.message}`);
      }
    }
  } else {
    const issues = ghJson(["issue", "list", "-R", REPO, "--state", "open", "--limit", "40", "--json", "number,title,url,body"]) ?? [];
    const issue = issues.find((i) => i.title.includes(BUG));
    if (issue && /^decision needed/i.test(issue.title)) {
      const question = issue.title.replace(/^decision needed\s*(\([^)]*\))?\s*:?\s*/i, "").trim();
      await reportOutcome({ report_id: BUG, outcome: "decision", link: issue.url, question, reason: (issue.body ?? "").slice(0, 1200) });
    } else if (process.env.AGENT_OUTCOME && process.env.AGENT_OUTCOME !== "success") {
      await reportOutcome({ report_id: BUG, outcome: "stuck", link: issue?.url ?? null, reason: `The fix agent's run ended with "${process.env.AGENT_OUTCOME}" before opening a PR.` });
    } else {
      await reportOutcome({ report_id: BUG, outcome: "no_fix", link: issue?.url ?? null, reason: issue ? issue.title : "The fix agent made no change and opened no issue." });
    }
  }
}
