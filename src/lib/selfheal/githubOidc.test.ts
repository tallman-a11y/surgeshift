import { describe, it, expect, vi, beforeAll } from "vitest";
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { verifyGithubOidc } from "./githubOidc";

// The autofix callback (app/api/bugs/autofix) trusts only a GitHub OIDC token minted by this
// repo's pipeline workflows on master. Anything else must be refused.

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const stranger = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
const REPO = "tallman-a11y/surgeshift";
const REF = `${REPO}/.github/workflows/shift-autofix-review.yml@refs/heads/master`;
const EXPECT = { audience: "surgeshift-autofix", repository: REPO, workflowRefs: [REF] };

const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
function token(claims: Record<string, unknown>, header: Record<string, unknown> = { alg: "RS256", kid: "k1", typ: "JWT" }, key: KeyObject = privateKey) {
  const input = `${enc(header)}.${enc(claims)}`;
  return `${input}.${sign("RSA-SHA256", Buffer.from(input), key).toString("base64url")}`;
}
const now = () => Math.floor(Date.now() / 1000);
const good = (over: Record<string, unknown> = {}) => ({
  iss: "https://token.actions.githubusercontent.com",
  aud: "surgeshift-autofix",
  repository: REPO,
  workflow_ref: REF,
  ref: "refs/heads/master",
  run_id: "1",
  exp: now() + 300,
  nbf: now() - 10,
  ...over,
});

beforeAll(() => {
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" };
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ keys: [jwk] }), { status: 200 })));
});

describe("verifyGithubOidc", () => {
  it("accepts the pipeline workflow on main", async () => {
    const claims = await verifyGithubOidc(token(good()), EXPECT);
    expect(claims?.repository).toBe(REPO);
  });

  it.each([
    ["another audience", { aud: "someone-else" }],
    ["another repository", { repository: "evil/lendshift" }],
    ["another workflow", { workflow_ref: `${REPO}/.github/workflows/ci.yml@refs/heads/master` }],
    ["a branch other than master", { workflow_ref: `${REPO}/.github/workflows/shift-autofix-review.yml@refs/heads/autofix/x` }],
    ["an expired token", { exp: now() - 600 }],
    ["another issuer", { iss: "https://example.com" }],
  ])("refuses %s", async (_label, over) => {
    expect(await verifyGithubOidc(token(good(over)), EXPECT)).toBeNull();
  });

  it("refuses a token signed by another key", async () => {
    expect(await verifyGithubOidc(token(good(), undefined, stranger), EXPECT)).toBeNull();
  });

  it("refuses a tampered payload", async () => {
    const [h, , s] = token(good()).split(".");
    expect(await verifyGithubOidc(`${h}.${enc(good({ repository: "evil/x" }))}.${s}`, EXPECT)).toBeNull();
  });

  it("refuses an unsigned token and garbage", async () => {
    expect(await verifyGithubOidc(`${enc({ alg: "none" })}.${enc(good())}.`, EXPECT)).toBeNull();
    expect(await verifyGithubOidc("not-a-jwt", EXPECT)).toBeNull();
    expect(await verifyGithubOidc(null, EXPECT)).toBeNull();
  });
});
