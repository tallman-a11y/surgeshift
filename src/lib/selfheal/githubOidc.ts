import { createPublicKey, verify as verifySignature, type JsonWebKey } from "node:crypto";

/**
 * Verifies a GitHub Actions OIDC token (the JWT a workflow mints with `id-token: write`).
 * The self-healing pipeline's workflows call back into the app with one, so the callback
 * needs no shared secret: the signature proves the call came from THIS repo's workflow on
 * master, and the claims say which one. RS256 against GitHub's published JWKS; Node's
 * crypto imports JWKs directly, so no JWT library is needed.
 */

const ISSUER = "https://token.actions.githubusercontent.com";
type Jwk = JsonWebKey & { kid?: string };
let jwksCache: { at: number; keys: Jwk[] } | null = null;

async function loadKeys(force = false): Promise<Jwk[]> {
  if (!force && jwksCache && Date.now() - jwksCache.at < 3_600_000) return jwksCache.keys;
  const res = await fetch(`${ISSUER}/.well-known/jwks`, { cache: "no-store" });
  if (!res.ok) throw new Error(`GitHub JWKS ${res.status}`);
  const { keys } = (await res.json()) as { keys: Jwk[] };
  jwksCache = { at: Date.now(), keys };
  return keys;
}

export type GithubOidcClaims = {
  iss: string;
  aud: string | string[];
  repository: string;
  workflow_ref: string;
  ref: string;
  run_id: string;
  exp: number;
  nbf?: number;
};

export async function verifyGithubOidc(
  token: string | null | undefined,
  expect: { audience: string; repository: string; workflowRefs: string[] },
): Promise<GithubOidcClaims | null> {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [h, p, s] = parts;
  let header: { alg?: string; kid?: string };
  let claims: GithubOidcClaims;
  try {
    header = JSON.parse(Buffer.from(h, "base64url").toString("utf8"));
    claims = JSON.parse(Buffer.from(p, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (header.alg !== "RS256" || typeof header.kid !== "string") return null;

  let jwk = (await loadKeys()).find((k) => k.kid === header.kid);
  if (!jwk) jwk = (await loadKeys(true)).find((k) => k.kid === header.kid); // GitHub rotated keys
  if (!jwk) return null;

  let ok = false;
  try {
    ok = verifySignature("RSA-SHA256", Buffer.from(`${h}.${p}`), createPublicKey({ key: jwk, format: "jwk" }), Buffer.from(s, "base64url"));
  } catch {
    return null;
  }
  if (!ok) return null;

  const now = Math.floor(Date.now() / 1000);
  const auds = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss !== ISSUER) return null;
  if (!auds.includes(expect.audience)) return null;
  if (typeof claims.exp !== "number" || claims.exp < now - 30) return null;
  if (typeof claims.nbf === "number" && claims.nbf > now + 30) return null;
  if (claims.repository !== expect.repository) return null;
  if (!expect.workflowRefs.includes(claims.workflow_ref)) return null;
  return claims;
}
