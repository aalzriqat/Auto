import { createPublicKey, generateKeyPairSync } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  clerkJwtPemFromJwks,
  clerkTestFrontendApiOrigin,
  fetchActiveClerkKid,
  fetchClerkTestJwtPem,
} from "./clerkPublicJwtKey.mjs";

function publishableKey(hostname = "steady-hound-42.clerk.accounts.dev"): string {
  return "pk_test_" + Buffer.from(hostname + "$", "utf8").toString("base64url");
}

function rsaJwk(): JsonWebKey {
  const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return publicKey.export({ format: "jwk" });
}

describe("trusted Clerk public JWT key resolver", () => {
  it("classifies a non-object JWKS payload as a type error", () => {
    expect(() => clerkJwtPemFromJwks(null)).toThrow(TypeError);
  });

  it("derives only a Clerk development Frontend API origin", () => {
    expect(clerkTestFrontendApiOrigin(publishableKey())).toBe(
      "https://steady-hound-42.clerk.accounts.dev",
    );
  });

  it("refuses live Clerk publishable keys", () => {
    const encoded = Buffer.from(
      "clerk.example.com$",
      "utf8",
    ).toString("base64url");
    expect(() => clerkTestFrontendApiOrigin("pk_live_" + encoded)).toThrow(
      /pk_test_/,
    );
  });

  it("refuses a test-looking key that decodes to an arbitrary host", () => {
    expect(() =>
      clerkTestFrontendApiOrigin(
        "pk_test_" +
          Buffer.from("attacker.example$", "utf8").toString("base64url"),
      ),
    ).toThrow(/clerk\.accounts\.dev/);
  });

  it("converts exactly one RSA signing JWK to PEM", () => {
    const jwk = { ...rsaJwk(), use: "sig", alg: "RS256" };
    const pem = clerkJwtPemFromJwks({ keys: [jwk] });

    expect(pem).toContain("-----BEGIN PUBLIC KEY-----");
    expect(pem).toContain("-----END PUBLIC KEY-----");
  });

  it("fails closed when Clerk exposes multiple eligible signing keys", () => {
    const first = { ...rsaJwk(), use: "sig", alg: "RS256" };
    const second = { ...rsaJwk(), use: "sig", alg: "RS256" };

    expect(() => clerkJwtPemFromJwks({ keys: [first, second] })).toThrow(
      /exactly one/,
    );
  });

  it("fetches only the derived Clerk JWKS endpoint and returns PEM", async () => {
    const jwk = { ...rsaJwk(), use: "sig", alg: "RS256" };
    let requestedResource: string | URL | Request | undefined;
    const fetchImpl = vi.fn(async (resource: string | URL | Request) => {
      requestedResource = resource;
      return new Response(JSON.stringify({ keys: [jwk] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const pem = await fetchClerkTestJwtPem({
      publishableKey: publishableKey(),
      fetchImpl: fetchImpl as typeof fetch,
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(String(requestedResource)).toBe(
      "https://steady-hound-42.clerk.accounts.dev/.well-known/jwks.json",
    );
    expect(pem).toContain("-----BEGIN PUBLIC KEY-----");
  });
});

// ---------------------------------------------------------------------------
// Rotation: several published keys, the active kid comes from the Backend API.
// All fetches are mocked; no network, no real credentials.
// ---------------------------------------------------------------------------

const testSecret = ["sk", "test", "unit"].join("_");
const loginUser = "e2e-user@example.test";

function jwtWithHeader(header: Record<string, unknown>): string {
  const b64 = (value: unknown) =>
    Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
  return b64(header) + "." + b64({ sub: "user_1" }) + ".signature";
}

function spkiPem(jwk: object): string {
  return createPublicKey({ key: jwk as Record<string, unknown>, format: "jwk" })
    .export({ type: "spki", format: "pem" })
    .toString();
}

interface Rig {
  fetchImpl: typeof fetch;
  calls: { method: string; url: string }[];
  backendCalls: () => string[];
}

function rig(options: {
  jwks: unknown;
  users?: unknown[] | "fail";
  tokenKid?: string;
  failToken?: boolean;
  failCreate?: boolean;
}): Rig {
  const calls: { method: string; url: string }[] = [];
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status });
  const fetchImpl = vi.fn(async (resource: string | URL | Request, init?: RequestInit) => {
    const url = String(resource);
    const method = init?.method ?? "GET";
    calls.push({ method, url });
    if (url.endsWith("/.well-known/jwks.json")) return json(options.jwks);
    if (url.includes("/users?")) {
      return options.users === "fail" ? json({}, 500) : json(options.users ?? [{ id: "user_abc123" }]);
    }
    if (url.endsWith("/v1/sessions")) {
      return options.failCreate ? json({}, 403) : json({ id: "sess_abc123" });
    }
    if (url.endsWith("/tokens")) {
      return options.failToken
        ? json({}, 500)
        : json({ jwt: jwtWithHeader({ alg: "RS256", kid: options.tokenKid ?? "kid-b" }) });
    }
    if (url.endsWith("/revoke")) return json({});
    return json({}, 404);
  });
  return {
    fetchImpl: fetchImpl as unknown as typeof fetch,
    calls,
    backendCalls: () =>
      calls.filter((c) => c.url.startsWith("https://api.clerk.com/")).map((c) => c.method + " " + c.url),
  };
}

function rotation(extra: Record<string, unknown> = {}) {
  const a = { ...rsaJwk(), use: "sig", alg: "RS256", kid: "kid-a" };
  const b = { ...rsaJwk(), use: "sig", alg: "RS256", kid: "kid-b", ...extra };
  return { a, b, jwks: { keys: [a, b] } };
}

const rotationOptions = () => ({
  publishableKey: publishableKey(),
  secretKey: testSecret,
  loginUser,
});

describe("Clerk key rotation: emit the active signing key", () => {
  it("keeps the single-key PEM byte-identical and never calls the Backend API", async () => {
    const jwk = { ...rsaJwk(), use: "sig", alg: "RS256", kid: "only" };
    const r = rig({ jwks: { keys: [jwk] } });

    const pem = await fetchClerkTestJwtPem({ ...rotationOptions(), fetchImpl: r.fetchImpl });

    expect(pem).toBe(spkiPem(jwk));
    expect(pem.endsWith("-----END PUBLIC KEY-----\n")).toBe(true);
    expect(r.backendCalls()).toEqual([]);
    expect(r.calls).toHaveLength(1);
  });

  it("emits only the active key when several are published, then revokes the session", async () => {
    const { a, b, jwks } = rotation();
    const r = rig({ jwks, tokenKid: "kid-b" });

    const pem = await fetchClerkTestJwtPem({ ...rotationOptions(), fetchImpl: r.fetchImpl });

    expect(pem).toBe(spkiPem(b));
    expect(pem).not.toBe(spkiPem(a));
    expect(r.backendCalls()).toEqual([
      "GET https://api.clerk.com/v1/users?email_address=" + encodeURIComponent(loginUser) + "&limit=2",
      "POST https://api.clerk.com/v1/sessions",
      "POST https://api.clerk.com/v1/sessions/sess_abc123/tokens",
      "POST https://api.clerk.com/v1/sessions/sess_abc123/revoke",
    ]);
  });

  it("refuses when the active kid is not among the eligible keys", async () => {
    const r = rig({ jwks: rotation().jwks, tokenKid: "kid-unknown" });

    await expect(
      fetchClerkTestJwtPem({ ...rotationOptions(), fetchImpl: r.fetchImpl }),
    ).rejects.toThrow(/kid-unknown.*not among.*kid=kid-a.*kid=kid-b/);
    expect(r.backendCalls().at(-1)).toMatch(/revoke$/);
  });

  it("refuses an active kid that names an ineligible key", async () => {
    const a = { ...rsaJwk(), use: "sig", alg: "RS256", kid: "kid-a" };
    const b = { ...rsaJwk(), use: "sig", alg: "RS256", kid: "kid-b" };
    const enc = { ...rsaJwk(), use: "enc", kid: "kid-enc" };
    const r = rig({ jwks: { keys: [a, b, enc] }, tokenKid: "kid-enc" });

    await expect(
      fetchClerkTestJwtPem({ ...rotationOptions(), fetchImpl: r.fetchImpl }),
    ).rejects.toThrow(/not among/);
  });

  it("refuses and still revokes when minting the token fails", async () => {
    const r = rig({ jwks: rotation().jwks, failToken: true });

    await expect(
      fetchClerkTestJwtPem({ ...rotationOptions(), fetchImpl: r.fetchImpl }),
    ).rejects.toThrow(/session token creation failed with HTTP 500/);
    expect(r.backendCalls().at(-1)).toBe("POST https://api.clerk.com/v1/sessions/sess_abc123/revoke");
  });

  it("refuses when the session cannot be created, without a revoke", async () => {
    const r = rig({ jwks: rotation().jwks, failCreate: true });

    await expect(
      fetchClerkTestJwtPem({ ...rotationOptions(), fetchImpl: r.fetchImpl }),
    ).rejects.toThrow(/session creation failed with HTTP 403/);
    expect(r.backendCalls().some((c) => c.endsWith("/revoke"))).toBe(false);
  });

  it("refuses duplicate kids among eligible keys, with diagnostics", () => {
    const a = { ...rsaJwk(), use: "sig", alg: "RS256", kid: "dup" };
    const b = { ...rsaJwk(), use: "sig", alg: "RS256", kid: "dup" };

    expect(() => clerkJwtPemFromJwks({ keys: [a, b] }, "dup")).toThrow(
      /share a kid.*kid=dup kty=RSA alg=RS256 use=sig.*kid=dup/,
    );
  });

  it("refuses zero eligible keys", () => {
    const hs = { kty: "oct", kid: "k" };
    expect(() => clerkJwtPemFromJwks({ keys: [hs] }, "k")).toThrow(/0 eligible of 1.*kid=k kty=oct/);
  });

  it("never lets extra JWK members reach the output", () => {
    const { b, jwks } = rotation({ d: "AAAA", x5c: ["AAAA"], p: "AAAA" });
    const pem = clerkJwtPemFromJwks(jwks, "kid-b");

    expect(pem).toBe(spkiPem({ kty: "RSA", n: b.n, e: b.e }));
    expect(pem).not.toContain("AAAA");
    expect(pem).toMatch(/^-----BEGIN PUBLIC KEY-----\n/);
  });

  it("requires exactly one matching user", async () => {
    for (const users of [[], [{ id: "user_a" }, { id: "user_b" }]]) {
      const r = rig({ jwks: rotation().jwks, users });
      await expect(
        fetchClerkTestJwtPem({ ...rotationOptions(), fetchImpl: r.fetchImpl }),
      ).rejects.toThrow(/exactly one Clerk user/);
      expect(r.backendCalls().some((c) => c.includes("/sessions"))).toBe(false);
    }
  });

  it("refuses a missing secret, a non-test secret and a missing user before any Backend call", async () => {
    const liveLike = ["sk", "live", "x"].join("_");
    for (const override of [
      { secretKey: undefined },
      { secretKey: liveLike },
      { loginUser: "  " },
    ]) {
      const r = rig({ jwks: rotation().jwks });
      await expect(
        fetchClerkTestJwtPem({ ...rotationOptions(), ...override, fetchImpl: r.fetchImpl }),
      ).rejects.toThrow(/signing keys/);
      expect(r.backendCalls()).toEqual([]);
    }
  });

  it("never prints the secret, user id or token", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const r = rig({ jwks: rotation().jwks, tokenKid: "kid-b" });
      await fetchClerkTestJwtPem({ ...rotationOptions(), fetchImpl: r.fetchImpl });
      const logged = spy.mock.calls.flat().join("\n");
      expect(logged).toContain("kid-b");
      expect(logged).not.toContain(testSecret);
      expect(logged).not.toContain("user_abc123");
      expect(logged).not.toContain("signature");
    } finally {
      spy.mockRestore();
    }
  });

  it("rejects a session token that is not RS256 or has no kid", async () => {
    const mk = (jwt: string) =>
      vi.fn(async (resource: string | URL | Request) => {
        const url = String(resource);
        if (url.includes("/users?")) return new Response(JSON.stringify([{ id: "user_a1" }]));
        if (url.endsWith("/v1/sessions")) return new Response(JSON.stringify({ id: "sess_a1" }));
        if (url.endsWith("/tokens")) return new Response(JSON.stringify({ jwt }));
        return new Response("{}");
      }) as unknown as typeof fetch;

    await expect(
      fetchActiveClerkKid({ secretKey: testSecret, loginUser, fetchImpl: mk(jwtWithHeader({ alg: "HS256", kid: "k" })) }),
    ).rejects.toThrow(/not RS256/);
    await expect(
      fetchActiveClerkKid({ secretKey: testSecret, loginUser, fetchImpl: mk(jwtWithHeader({ alg: "RS256" })) }),
    ).rejects.toThrow(/no kid/);
  });

  it("emits a GITHUB_ENV heredoc block whose delimiter stands alone on its line", async () => {
    const { jwks } = rotation();
    const r = rig({ jwks, tokenKid: "kid-a" });
    const pem = await fetchClerkTestJwtPem({ ...rotationOptions(), fetchImpl: r.fetchImpl });

    const delimiter = "__AUTOFLOW_CLERK_JWT_KEY__";
    const block = "CLERK_JWT_KEY<<" + delimiter + "\n" + pem + delimiter + "\n";
    const lines = block.split("\n");

    expect(lines.filter((line) => line === delimiter)).toHaveLength(1);
    expect(lines[0]).toBe("CLERK_JWT_KEY<<" + delimiter);
    expect(lines.at(-2)).toBe(delimiter);
    expect(lines.at(-3)).toBe("-----END PUBLIC KEY-----");
  });
});
// ---------------------------------------------------------------------------
// Credential containment: where the secret may go, what may be printed, and
// that the session is always revoked. Fully mocked; no network.
// ---------------------------------------------------------------------------

const BODY_SENTINEL = "response-body-sentinel-0451";
const USER_ID = "user_abc123";
const SESSION_ID = "sess_abc123";
const BACKEND_ORIGIN = "https://api.clerk.com/";

interface Capture {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
  redirect: string | undefined;
}

interface StrictRigOptions {
  jwks?: unknown;
  jwksText?: string;
  jwksHeaders?: Record<string, string>;
  users?: unknown;
  usersStatus?: number;
  createStatus?: number;
  createId?: string;
  tokenStatus?: number;
  tokenHeader?: Record<string, unknown>;
  revokeStatus?: number;
}

const fixedRotation = rotation();

function strictRig(options: StrictRigOptions = {}) {
  const captures: Capture[] = [];
  const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
  const fail = (status: number) =>
    new Response(JSON.stringify({ errors: [{ message: BODY_SENTINEL }] }), { status });
  const fetchImpl = vi.fn(async (resource: string | URL | Request, init?: RequestInit) => {
    const url = String(resource);
    captures.push({
      url,
      method: init?.method ?? "GET",
      headers: Object.fromEntries(
        Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]),
      ),
      body: typeof init?.body === "string" ? init.body : "",
      redirect: init?.redirect,
    });
    if (url.endsWith("/.well-known/jwks.json")) {
      return new Response(options.jwksText ?? JSON.stringify(options.jwks ?? fixedRotation.jwks), {
        status: 200,
        headers: options.jwksHeaders,
      });
    }
    if (url.includes("/users?")) {
      return options.usersStatus ? fail(options.usersStatus) : ok(options.users ?? [{ id: USER_ID }]);
    }
    if (url.endsWith("/v1/sessions")) {
      return options.createStatus ? fail(options.createStatus) : ok({ id: options.createId ?? SESSION_ID });
    }
    if (url.endsWith("/tokens")) {
      return options.tokenStatus
        ? fail(options.tokenStatus)
        : ok({ jwt: jwtWithHeader(options.tokenHeader ?? { alg: "RS256", kid: "kid-b" }) });
    }
    if (url.endsWith("/revoke")) return options.revokeStatus ? fail(options.revokeStatus) : ok({});
    return fail(404);
  });
  const backend = () => captures.filter((c) => c.url.startsWith(BACKEND_ORIGIN));
  return { fetchImpl: fetchImpl as unknown as typeof fetch, captures, backend };
}

function captureConsole() {
  const spies = [
    vi.spyOn(console, "log").mockImplementation(() => undefined),
    vi.spyOn(console, "error").mockImplementation(() => undefined),
    vi.spyOn(console, "warn").mockImplementation(() => undefined),
    vi.spyOn(console, "info").mockImplementation(() => undefined),
    vi.spyOn(console, "debug").mockImplementation(() => undefined),
  ];
  return {
    text: () => spies.flatMap((spy) => spy.mock.calls.flat()).map(String).join("\n"),
    restore: () => spies.forEach((spy) => spy.mockRestore()),
  };
}

async function settle(promise: Promise<string>) {
  try {
    return { pem: await promise, message: "" };
  } catch (error) {
    return { pem: undefined, message: error instanceof Error ? error.message : String(error) };
  }
}

describe("Clerk resolver: credentials stay in the Backend API Authorization header", () => {
  it("sends the bearer header only to https://api.clerk.com/ and never in a URL or body", async () => {
    const r = strictRig();
    await fetchClerkTestJwtPem({ ...rotationOptions(), fetchImpl: r.fetchImpl });

    expect(r.captures.length).toBeGreaterThanOrEqual(5);
    for (const call of r.captures) {
      const onBackend = call.url.startsWith(BACKEND_ORIGIN);
      expect(Object.keys(call.headers).includes("authorization"), call.url).toBe(onBackend);
      if (onBackend) expect(call.headers.authorization).toBe("Bearer " + testSecret);
      expect(call.url).not.toContain(testSecret);
      expect(call.body).not.toContain(testSecret);
      expect(JSON.stringify(call.headers).replace("Bearer " + testSecret, "")).not.toContain(testSecret);
    }
    const jwksCall = r.captures.find((c) => c.url.endsWith("/.well-known/jwks.json"));
    expect(jwksCall?.url.startsWith("https://steady-hound-42.clerk.accounts.dev/")).toBe(true);
  });

  it("refuses redirects on every call, so a Location cannot carry the bearer elsewhere", async () => {
    const r = strictRig();
    await fetchClerkTestJwtPem({ ...rotationOptions(), fetchImpl: r.fetchImpl });
    expect(r.captures.map((c) => c.redirect)).toEqual(r.captures.map(() => "error"));
  });
});

interface FailureCase {
  name: string;
  rig: StrictRigOptions;
  outcome: "reject" | "resolve";
  sessionCreated: boolean;
  message?: RegExp;
}

const failureCases: FailureCase[] = [
  { name: "user lookup 500", rig: { usersStatus: 500 }, outcome: "reject", sessionCreated: false, message: /user lookup failed with HTTP 500/ },
  { name: "user lookup 0 matches", rig: { users: [] }, outcome: "reject", sessionCreated: false, message: /exactly one Clerk user; found 0/ },
  { name: "user lookup 2 matches", rig: { users: [{ id: USER_ID }, { id: "user_xyz789" }] }, outcome: "reject", sessionCreated: false, message: /found 2/ },
  { name: "create session 403", rig: { createStatus: 403 }, outcome: "reject", sessionCreated: false, message: /session creation failed with HTTP 403/ },
  { name: "token 500", rig: { tokenStatus: 500 }, outcome: "reject", sessionCreated: true, message: /session token creation failed with HTTP 500/ },
  { name: "token header without kid", rig: { tokenHeader: { alg: "RS256" } }, outcome: "reject", sessionCreated: true, message: /no kid/ },
  { name: "non-RS256 token", rig: { tokenHeader: { alg: "HS256", kid: "kid-b" } }, outcome: "reject", sessionCreated: true, message: /not RS256/ },
  { name: "unknown active kid", rig: { tokenHeader: { alg: "RS256", kid: "kid-unknown" } }, outcome: "reject", sessionCreated: true, message: /not among/ },
  { name: "revoke 500 after success", rig: { revokeStatus: 500 }, outcome: "resolve", sessionCreated: true },
  { name: "token 500 and revoke 500", rig: { tokenStatus: 500, revokeStatus: 500 }, outcome: "reject", sessionCreated: true, message: /session token creation failed with HTTP 500/ },
];

describe.each(failureCases)("Clerk resolver failure rig: $name", (testCase) => {
  it("leaks nothing, revokes once after any created session, and keeps the primary outcome", async () => {
    const out = captureConsole();
    try {
      const r = strictRig(testCase.rig);
      const result = await settle(fetchClerkTestJwtPem({ ...rotationOptions(), fetchImpl: r.fetchImpl }));

      // Primary outcome is preserved, even when the revoke itself fails.
      if (testCase.outcome === "resolve") {
        expect(result.pem).toBe(spkiPem(fixedRotation.b));
      } else {
        expect(result.pem).toBeUndefined();
        expect(result.message).toMatch(testCase.message as RegExp);
        expect(result.message).not.toMatch(/revoke/);
      }

      // Revoke on every path once the session exists; never when it does not.
      const revokes = r.backend().filter((c) => c.url.endsWith("/revoke"));
      expect(revokes).toHaveLength(testCase.sessionCreated ? 1 : 0);
      if (testCase.sessionCreated) {
        expect(r.backend().at(-1)?.url).toBe(BACKEND_ORIGIN + "v1/sessions/" + SESSION_ID + "/revoke");
      }

      // Neither the message nor any console level may carry a credential,
      // identifier, token or response body.
      const token = jwtWithHeader((testCase.rig.tokenHeader ?? { alg: "RS256", kid: "kid-b" }) as Record<string, unknown>);
      const forbidden = [
        testSecret, loginUser, encodeURIComponent(loginUser), USER_ID, "user_xyz789",
        SESSION_ID, token, ...token.split("."), BODY_SENTINEL,
      ];
      const surface = result.message + "\n" + out.text();
      for (const value of forbidden) expect(surface, value).not.toContain(value);
    } finally {
      out.restore();
    }
  });
});

describe("Clerk resolver: hardening pins", () => {
  it("refuses a user id that is not user_<alphanumerics> before creating a session", async () => {
    const r = strictRig({ users: [{ id: "../evil" }] });
    await expect(fetchClerkTestJwtPem({ ...rotationOptions(), fetchImpl: r.fetchImpl })).rejects.toThrow(/user id of an unexpected shape/);
    expect(r.backend().some((c) => c.url.includes("/sessions"))).toBe(false);
  });

  it("refuses a session id that could change the URL path, and never builds that URL", async () => {
    for (const createId of ["sess_a/../../x", "sess_a?x=1", "nope"]) {
      const r = strictRig({ createId });
      await expect(fetchClerkTestJwtPem({ ...rotationOptions(), fetchImpl: r.fetchImpl })).rejects.toThrow(/session id of an unexpected shape/);
      expect(r.captures.some((c) => c.url.includes("/tokens") || c.url.includes("/revoke") || c.url.includes(".."))).toBe(false);
    }
  });

  it("logs the active kid only in the sanitised label alphabet", async () => {
    const out = captureConsole();
    try {
      const r = strictRig({ tokenHeader: { alg: "RS256", kid: "evil\n::error::forged line" } });
      const result = await settle(fetchClerkTestJwtPem({ ...rotationOptions(), fetchImpl: r.fetchImpl }));
      const surface = result.message + "\n" + out.text();
      expect(surface).toContain("evil?");
      expect(surface).not.toContain("\n::");
      expect(surface).not.toContain("forged line");
    } finally {
      out.restore();
    }
  });

  it("looks the user up by the trimmed login", async () => {
    const r = strictRig();
    await fetchClerkTestJwtPem({ ...rotationOptions(), loginUser: "  " + loginUser + "\t", fetchImpl: r.fetchImpl });
    expect(r.backend()[0].url).toBe(
      BACKEND_ORIGIN + "v1/users?email_address=" + encodeURIComponent(loginUser) + "&limit=2",
    );
  });

  it("accepts the paginated { data: [...] } envelope for the user lookup", async () => {
    const r = strictRig({ users: { data: [{ id: USER_ID }], total_count: 1 } });
    const pem = await fetchClerkTestJwtPem({ ...rotationOptions(), fetchImpl: r.fetchImpl });
    expect(pem).toBe(spkiPem(fixedRotation.b));
  });

  it("refuses a JWKS body over 64 KiB, declared or actual", async () => {
    const big = JSON.stringify({ keys: [], pad: "x".repeat(70 * 1024) });
    const actual = strictRig({ jwksText: big });
    await expect(fetchClerkTestJwtPem({ ...rotationOptions(), fetchImpl: actual.fetchImpl })).rejects.toThrow(/size limit/);
    const declared = strictRig({ jwksText: "{}", jwksHeaders: { "content-length": String(70 * 1024) } });
    await expect(fetchClerkTestJwtPem({ ...rotationOptions(), fetchImpl: declared.fetchImpl })).rejects.toThrow(/size limit/);
  });
});