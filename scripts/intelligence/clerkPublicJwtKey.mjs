import { createPublicKey } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MAX_JWKS_BYTES = 64 * 1024;
const TEST_PUBLISHABLE_PREFIX = "pk_test_";
const TEST_FRONTEND_API_HOST = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.clerk\.accounts\.dev$/;

// Clerk Backend API v1 (https://clerk.com/docs/reference/backend-api). Used only
// when the instance publishes several signing keys (a rotation).
const CLERK_BACKEND_API = "https://api.clerk.com/v1";
// Built at runtime so no key-shaped literal lives in source.
const TEST_SECRET_PREFIX = ["sk", "test", ""].join("_");
const USER_ID = /^user_[A-Za-z0-9]{1,64}$/;
const SESSION_ID = /^sess_[A-Za-z0-9]{1,64}$/;
const SAFE_LABEL = /[^A-Za-z0-9._-]/g;
// A Clerk test secret is the test prefix plus alphanumerics. Anything else (an
// interior newline, a space) is refused before it can reach a header, because a
// header error would echo the value.
const TEST_SECRET_SHAPE = new RegExp("^" + TEST_SECRET_PREFIX + "[A-Za-z0-9]+$");

/**
 * Every message these errors carry is fixed text or an allowlisted label, never
 * a response body, token, identifier or credential. The CLI prints only these.
 */
class ResolverError extends Error {}
class ResolverTypeError extends TypeError {}

/**
 * Derive the public Clerk Frontend API origin from a development-instance
 * publishable key. The browser swarm deliberately refuses pk_live_ here:
 * candidate code may observe an authenticated test session, so the identity
 * provider itself must be non-production.
 *
 * @param {string | undefined} publishableKey
 */
export function clerkTestFrontendApiOrigin(publishableKey) {
  if (!publishableKey?.startsWith(TEST_PUBLISHABLE_PREFIX)) {
    throw new ResolverError(
      "Trusted browser swarm requires a Clerk pk_test_ publishable key.",
    );
  }

  const encoded = publishableKey.slice(TEST_PUBLISHABLE_PREFIX.length);
  if (!encoded || !/^[A-Za-z0-9_-]+={0,2}$/.test(encoded)) {
    throw new ResolverError("Clerk test publishable key payload is malformed.");
  }

  let decoded;
  try {
    decoded = Buffer.from(encoded, "base64url").toString("utf8");
  } catch {
    throw new ResolverError("Clerk test publishable key payload is not valid base64url.");
  }

  if (!decoded.endsWith("$")) {
    throw new ResolverError("Clerk test publishable key payload is missing its host terminator.");
  }

  const hostname = decoded.slice(0, -1).toLowerCase();
  if (!TEST_FRONTEND_API_HOST.test(hostname)) {
    throw new ResolverError(
      "Trusted browser swarm publishable key must resolve to *.clerk.accounts.dev.",
    );
  }

  return "https://" + hostname;
}

/**
 * Log-safe label for a remote JWKS member: a short allowlisted alphabet, so no
 * newline or "::" can reach a GitHub Actions log. Never used for n/e.
 *
 * @param {unknown} value
 */
function label(value) {
  if (value === undefined) return "-";
  if (typeof value !== "string") return "?";
  return value.slice(0, 64).replace(SAFE_LABEL, "?") || "-";
}

/**
 * @param {unknown} entry
 * @returns {entry is Record<string, unknown>}
 */
function isRecord(entry) {
  return Boolean(entry) && typeof entry === "object" && !Array.isArray(entry);
}

/**
 * RS256-only eligibility (RFC 7517 section 4: kty/use/alg describe a key's
 * intended use).
 *
 * @param {unknown} entry
 * @returns {entry is Record<string, unknown>}
 */
function isEligibleSigningKey(entry) {
  if (!isRecord(entry)) return false;
  return (
    entry.kty === "RSA" &&
    (entry.use === undefined || entry.use === "sig") &&
    (entry.alg === undefined || entry.alg === "RS256") &&
    typeof entry.n === "string" &&
    typeof entry.e === "string"
  );
}

/**
 * @param {unknown} value
 * @returns {{ keys: unknown[], eligible: Record<string, unknown>[] }}
 */
function readJwks(value) {
  if (!isRecord(value)) {
    throw new ResolverTypeError("Clerk JWKS payload must be an object.");
  }
  const keys = value.keys;
  if (!Array.isArray(keys)) {
    throw new ResolverTypeError("Clerk JWKS payload is missing keys.");
  }
  return { keys, eligible: keys.filter(isEligibleSigningKey) };
}

/**
 * kid/kty/alg/use of every published key, for failure messages. Never n or e.
 *
 * @param {unknown[]} keys
 * @param {number} eligible
 */
function describeKeys(keys, eligible) {
  const listed = keys.slice(0, 16).map((entry) => {
    if (!isRecord(entry)) return "{non-object}";
    return (
      "{kid=" + label(entry.kid) +
      " kty=" + label(entry.kty) +
      " alg=" + label(entry.alg) +
      " use=" + label(entry.use) + "}"
    );
  });
  return (
    String(eligible) + " eligible of " + String(keys.length) +
    " published: " + listed.join(" ")
  );
}

/**
 * @param {Record<string, unknown>} key
 * @returns {string}
 */
function pemOf(key) {
  let publicKey;
  try {
    // Only the public members reach the parser, so a published d/p/q/x5c can
    // neither be parsed as private material nor influence the output.
    publicKey = createPublicKey({
      key: /** @type {JsonWebKey} */ ({ kty: "RSA", n: key.n, e: key.e }),
      format: "jwk",
    });
  } catch {
    throw new ResolverError("Clerk JWKS signing key could not be converted to a public key.");
  }

  if (publicKey.asymmetricKeyType !== "rsa") {
    throw new ResolverError("Clerk JWKS signing key is not RSA.");
  }

  return publicKey.export({ type: "spki", format: "pem" }).toString();
}

/**
 * Convert one Clerk RSA signing JWK into the PEM format consumed by
 * CLERK_JWT_KEY.
 *
 * - exactly one eligible key: its PEM; `activeKid` is not consulted;
 * - several eligible keys (a rotation): only the key whose kid equals
 *   `activeKid` (RFC 7517 section 4.5, "kid" selects a key within a set).
 *   Without `activeKid`, no kid selection exists, so this fails closed;
 * - duplicate kids, an unknown active kid or zero eligible keys fail closed.
 *
 * @param {unknown} value
 * @param {string | undefined} [activeKid]
 */
export function clerkJwtPemFromJwks(value, activeKid) {
  const { keys, eligible } = readJwks(value);

  if (eligible.length === 1) return pemOf(eligible[0]);

  if (eligible.length === 0 || activeKid === undefined) {
    throw new ResolverError(
      "Trusted browser swarm requires exactly one Clerk RSA signing key (" +
        describeKeys(keys, eligible.length) + ").",
    );
  }

  const kids = eligible.map((key) => key.kid);
  if (new Set(kids).size !== kids.length) {
    throw new ResolverError(
      "Clerk publishes several eligible signing keys that share a kid (" +
        describeKeys(keys, eligible.length) + ").",
    );
  }

  const active = eligible.find((key) => key.kid === activeKid);
  if (!active) {
    throw new ResolverError(
      "Clerk's active signing kid " + label(activeKid) +
        " is not among the eligible published keys (" +
        describeKeys(keys, eligible.length) + ").",
    );
  }

  return pemOf(active);
}

/**
 * Clerk's Backend API OpenAPI spec (clerk/openapi-specs, bapi/2025-04-10.yml)
 * declares `application/json` as the only media type of POST
 * /sessions/{session_id}/tokens (optional `{ expires_in_seconds }` object). A
 * POST with no body and no Content-Type is answered with HTTP 415, so every
 * POST passes a JSON object (`{}` when it has no fields).
 *
 * @param {string} method
 * @param {string} secretKey
 * @param {string} urlPath
 * @param {unknown} body
 * @param {typeof fetch} fetchImpl
 * @param {string} what log-safe description, no values
 */
async function backendCall(method, secretKey, urlPath, body, fetchImpl, what) {
  const response = await fetchImpl(CLERK_BACKEND_API + urlPath, {
    method,
    headers: {
      authorization: "Bearer " + secretKey,
      accept: "application/json",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    redirect: "error",
  });
  if (!response.ok) {
    // Status only: the body of an error response is never echoed.
    throw new ResolverError(
      "Clerk Backend API " + what + " failed with HTTP " + String(response.status) + ".",
    );
  }
  const declaredLength = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > MAX_JWKS_BYTES) {
    throw new ResolverError("Clerk Backend API " + what + " response exceeds the size limit.");
  }
  const raw = await response.text();
  if (Buffer.byteLength(raw, "utf8") > MAX_JWKS_BYTES) {
    throw new ResolverError("Clerk Backend API " + what + " response exceeds the size limit.");
  }
  try {
    return JSON.parse(raw);
  } catch {
    // The parser error would quote the body, which can hold a token or an id.
    throw new ResolverError("Clerk Backend API " + what + " returned malformed JSON.");
  }
}

/**
 * The kid in a JWT's protected header (RFC 7515 section 4.1.4). The signature
 * is not verified: the header only tells us which published key to emit, and
 * the emitted key must still be one of the eligible published keys.
 *
 * @param {unknown} jwt
 */
function jwtHeaderKid(jwt) {
  if (typeof jwt !== "string") throw new ResolverError("Clerk session token is missing.");
  const [encodedHeader] = jwt.split(".");
  let header;
  try {
    header = JSON.parse(Buffer.from(encodedHeader ?? "", "base64url").toString("utf8"));
  } catch {
    throw new ResolverError("Clerk session token header is not valid JSON.");
  }
  if (!isRecord(header) || typeof header.kid !== "string" || header.kid === "") {
    throw new ResolverError("Clerk session token header carries no kid.");
  }
  if (header.alg !== "RS256") {
    throw new ResolverError("Clerk session token alg " + label(header.alg) + " is not RS256.");
  }
  return header.kid;
}

/**
 * The kid of the signing key Clerk uses for NEW session tokens: create a
 * session for the one E2E user, mint a session token, read its header kid, and
 * revoke the session again (always, even when minting failed).
 *
 * Backend API: GET /v1/users (email_address filter), POST /v1/sessions,
 * POST /v1/sessions/{id}/tokens, POST /v1/sessions/{id}/revoke. Session
 * creation is for development/test instances, so a non-test secret key is
 * refused up front. Neither the secret, the user id nor the token is logged.
 *
 * @param {{ secretKey: string | undefined, loginUser: string | undefined, fetchImpl?: typeof fetch }} options
 */
export async function fetchActiveClerkKid({ secretKey: rawSecretKey, loginUser, fetchImpl = fetch }) {
  const secretKey = rawSecretKey?.replace(/\s+$/, "");
  if (!secretKey || !TEST_SECRET_SHAPE.test(secretKey)) {
    throw new ResolverError(
      "Clerk published several signing keys; resolving the active one needs a test-instance CLERK_SECRET_KEY, which is missing or not a test key of the expected shape.",
    );
  }
  if (!loginUser?.trim()) {
    throw new ResolverError(
      "Clerk published several signing keys; resolving the active one needs E2E_LOGIN_USER, which is not set.",
    );
  }

  const users = await backendCall(
    "GET", secretKey,
    "/users?email_address=" + encodeURIComponent(loginUser.trim()) + "&limit=2",
    undefined, fetchImpl, "user lookup",
  );
  const list = Array.isArray(users) ? users : users?.data;
  if (!Array.isArray(list) || list.length !== 1) {
    throw new ResolverError(
      "E2E_LOGIN_USER must match exactly one Clerk user; found " +
        String(Array.isArray(list) ? list.length : "an unreadable result") + ".",
    );
  }
  const userId = list[0]?.id;
  if (typeof userId !== "string" || !USER_ID.test(userId)) {
    throw new ResolverError("Clerk returned a user id of an unexpected shape.");
  }

  /** @type {string | undefined} */
  let sessionId;
  try {
    const session = await backendCall(
      "POST", secretKey, "/sessions", { user_id: userId }, fetchImpl, "session creation",
    );
    const createdId = session?.id;
    if (typeof createdId !== "string" || !SESSION_ID.test(createdId)) {
      throw new ResolverError("Clerk returned a session id of an unexpected shape.");
    }
    sessionId = createdId;
    const token = await backendCall(
      "POST", secretKey, "/sessions/" + sessionId + "/tokens", {}, fetchImpl,
      "session token creation",
    );
    return jwtHeaderKid(token?.jwt);
  } finally {
    if (sessionId) {
      try {
        await backendCall(
          "POST", secretKey, "/sessions/" + sessionId + "/revoke", {}, fetchImpl,
          "session revoke",
        );
      } catch (error) {
        // Never mask the primary outcome; a leftover test session expires by itself.
        console.error(error instanceof Error ? error.message : "Clerk session revoke failed.");
      }
    }
  }
}

/**
 * @param {{
 *   publishableKey: string | undefined,
 *   secretKey?: string,
 *   loginUser?: string,
 *   fetchImpl?: typeof fetch,
 * }} options
 */
export async function fetchClerkTestJwtPem({
  publishableKey,
  secretKey,
  loginUser,
  fetchImpl = fetch,
}) {
  const origin = clerkTestFrontendApiOrigin(publishableKey);
  const response = await fetchImpl(origin + "/.well-known/jwks.json", {
    headers: { accept: "application/json" },
    redirect: "error",
  });

  if (!response.ok) {
    throw new ResolverError(
      "Clerk JWKS request failed with HTTP " + String(response.status) + ".",
    );
  }

  const declaredLength = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > MAX_JWKS_BYTES) {
    throw new ResolverError("Clerk JWKS response exceeds the trusted size limit.");
  }

  const raw = await response.text();
  if (Buffer.byteLength(raw, "utf8") > MAX_JWKS_BYTES) {
    throw new ResolverError("Clerk JWKS response exceeds the trusted size limit.");
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ResolverError("Clerk JWKS response is not valid JSON.");
  }

  // The Backend API is touched only when the JWKS is ambiguous.
  if (readJwks(parsed).eligible.length <= 1) return clerkJwtPemFromJwks(parsed);

  const activeKid = await fetchActiveClerkKid({ secretKey, loginUser, fetchImpl });
  console.error("Clerk published several signing keys; active kid is " + label(activeKid) + ".");
  return clerkJwtPemFromJwks(parsed, activeKid);
}

/**
 * Resolve the test-instance public signing key and write only the PEM bytes to
 * stdout. The CLI accepts no output path: the trusted workflow owns temporary
 * file placement, so caller-controlled arguments cannot steer filesystem writes.
 *
 * @param {{
 *   publishableKey?: string,
 *   secretKey?: string,
 *   loginUser?: string,
 *   fetchImpl?: typeof fetch,
 * }} [options]
 */
export async function printClerkTestJwtPem({
  publishableKey = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
  secretKey = process.env.CLERK_SECRET_KEY,
  loginUser = process.env.E2E_LOGIN_USER,
  fetchImpl = fetch,
} = {}) {
  const pem = await fetchClerkTestJwtPem({ publishableKey, secretKey, loginUser, fetchImpl });
  process.stdout.write(pem);
  return pem;
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : undefined;
if (invokedPath && invokedPath === fileURLToPath(import.meta.url)) {
  try {
    await printClerkTestJwtPem();
  } catch (error) {
    // Never the stack, cause or a raw thrown value: only a message this module
    // wrote. Anything else (a network or runtime error) is reduced to fixed text.
    const known = error instanceof ResolverError || error instanceof ResolverTypeError;
    console.error(known ? error.message : "Clerk key resolution failed unexpectedly.");
    process.exitCode = 1;
  }
}
