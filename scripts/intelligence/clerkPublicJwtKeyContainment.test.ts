import { describe, expect, it, vi } from "vitest";
import { fetchClerkTestJwtPem } from "./clerkPublicJwtKey.mjs";
import {
  jwtWithHeader, loginUser, rotation, rotationOptions, spkiPem, testSecret,
} from "./clerkPublicJwtKeyTestKit";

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
  /** A 2xx whose body is truncated JSON that quotes real tokens and ids. */
  malformed?: "users" | "sessions" | "tokens" | "revoke";
}

const fixedRotation = rotation();

function strictRig(options: StrictRigOptions = {}) {
  const captures: Capture[] = [];
  const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
  const broken = () =>
    new Response(
      '{"id":"' + USER_ID + '","session":"' + SESSION_ID + '","jwt":"' +
        jwtWithHeader(options.tokenHeader ?? { alg: "RS256", kid: "kid-b" }) +
        '","note":"' + BODY_SENTINEL + '" BROKEN',
      { status: 200 },
    );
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
      if (options.malformed === "users") return broken();
      return options.usersStatus ? fail(options.usersStatus) : ok(options.users ?? [{ id: USER_ID }]);
    }
    if (url.endsWith("/v1/sessions")) {
      if (options.malformed === "sessions") return broken();
      return options.createStatus ? fail(options.createStatus) : ok({ id: options.createId ?? SESSION_ID });
    }
    if (url.endsWith("/tokens")) {
      if (options.malformed === "tokens") return broken();
      return options.tokenStatus
        ? fail(options.tokenStatus)
        : ok({ jwt: jwtWithHeader(options.tokenHeader ?? { alg: "RS256", kid: "kid-b" }) });
    }
    if (url.endsWith("/revoke") && options.malformed === "revoke") return broken();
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
  { name: "malformed 200 user lookup", rig: { malformed: "users" }, outcome: "reject", sessionCreated: false, message: /user lookup returned malformed JSON/ },
  { name: "malformed 200 session create", rig: { malformed: "sessions" }, outcome: "reject", sessionCreated: false, message: /session creation returned malformed JSON/ },
  { name: "malformed 200 token", rig: { malformed: "tokens" }, outcome: "reject", sessionCreated: true, message: /session token creation returned malformed JSON/ },
  { name: "malformed 200 revoke", rig: { malformed: "revoke" }, outcome: "resolve", sessionCreated: true },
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
describe("Clerk resolver: secret shape and response size (SCRUM-1131)", () => {
  it("refuses a secret with an interior newline or space before any call, and never echoes it", async () => {
    const out = captureConsole();
    try {
      for (const bad of [testSecret + "\nX-Injected: 1", testSecret + " tail", testSecret.slice(0, -1) + "-", "sk_test_"]) {
        const r = strictRig();
        const result = await settle(
          fetchClerkTestJwtPem({ ...rotationOptions(), secretKey: bad, fetchImpl: r.fetchImpl }),
        );
        expect(result.message).toMatch(/expected shape/);
        expect(result.message + out.text()).not.toContain(bad.slice(0, 12) + bad.slice(12));
        expect(result.message + out.text()).not.toContain("X-Injected");
        expect(r.backend()).toEqual([]);
      }
    } finally {
      out.restore();
    }
  });

  it("tolerates trailing whitespace on the secret, sending it trimmed", async () => {
    const r = strictRig();
    await fetchClerkTestJwtPem({ ...rotationOptions(), secretKey: testSecret + "\n", fetchImpl: r.fetchImpl });
    expect(r.backend()[0].headers.authorization).toBe("Bearer " + testSecret);
  });

  it("refuses an oversized Backend API response, declared or actual", async () => {
    const huge = "x".repeat(70 * 1024);
    for (const response of [
      () => new Response(JSON.stringify([{ id: USER_ID, pad: huge }]), { status: 200 }),
      () => new Response("[]", { status: 200, headers: { "content-length": String(70 * 1024) } }),
    ]) {
      const fetchImpl = vi.fn(async (resource: string | URL | Request) =>
        String(resource).endsWith("/jwks.json")
          ? new Response(JSON.stringify(fixedRotation.jwks))
          : response(),
      ) as unknown as typeof fetch;
      await expect(fetchClerkTestJwtPem({ ...rotationOptions(), fetchImpl })).rejects.toThrow(/user lookup response exceeds the size limit/);
    }
  });
});