import { createPublicKey, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

// The real CLI, run as the workflow runs it: `node scripts/intelligence/clerkPublicJwtKey.mjs`.
// Its global fetch is replaced by a preload module written into this test's
// own temp directory (`node --import`), so no network and no real credentials
// are involved. A subprocess is the only way to see what an uncaught exception
// or a stray write really puts on stdout and stderr.

const dir = mkdtempSync(path.join(tmpdir(), "clerk-cli-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const preload = path.join(dir, "mock-fetch.mjs");
writeFileSync(
  preload,
  `
const jwks = process.env.MOCK_JWKS;
const mode = process.env.MOCK_MODE;
const token = process.env.MOCK_TOKEN;
globalThis.fetch = async (resource) => {
  const url = String(resource);
  if (url.endsWith("/.well-known/jwks.json")) return new Response(jwks, { status: 200 });
  if (!url.startsWith("https://api.clerk.com/")) return new Response("{}", { status: 500 });
  if (url.includes("/users?")) return new Response(JSON.stringify([{ id: "user_abc123" }]));
  if (url.endsWith("/v1/sessions")) return new Response(JSON.stringify({ id: "sess_abc123" }));
  if (url.endsWith("/tokens")) {
    return mode === "malformed-token"
      ? new Response('{"jwt":"' + token + '","note":"body-sentinel-0451" BROKEN', { status: 200 })
      : new Response(JSON.stringify({ jwt: token }));
  }
  if (url.endsWith("/revoke")) return new Response("{}");
  return new Response("{}", { status: 404 });
};
`,
);

const secret = ["sk", "test", "cliunit"].join("_");
const email = "cli-user@example.test";
const publishableKey =
  ["pk", "test", ""].join("_") + Buffer.from("cli-host-1.clerk.accounts.dev$", "utf8").toString("base64url");

function jwk(kid: string) {
  const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return { ...publicKey.export({ format: "jwk" }), use: "sig", alg: "RS256", kid };
}

const keyA = jwk("kid-a");
const keyB = jwk("kid-b");
const jwksText = JSON.stringify({ keys: [keyA, keyB] });
const expectedPem = createPublicKey({ key: { kty: "RSA", n: keyB.n, e: keyB.e }, format: "jwk" })
  .export({ type: "spki", format: "pem" })
  .toString();
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
const token = b64({ alg: "RS256", kid: "kid-b" }) + "." + b64({ sub: "user_abc123" }) + ".sig-sentinel-77";

function runCli(mode: string, env: Record<string, string> = {}) {
  return spawnSync(
    process.execPath,
    ["--import", pathToFileURL(preload).href, "scripts/intelligence/clerkPublicJwtKey.mjs"],
    {
      cwd: process.cwd(),
      encoding: "utf8",
      env: {
        PATH: process.env.PATH ?? "",
        SystemRoot: process.env.SystemRoot ?? "",
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: publishableKey,
        CLERK_SECRET_KEY: secret,
        E2E_LOGIN_USER: email,
        MOCK_JWKS: jwksText,
        MOCK_MODE: mode,
        MOCK_TOKEN: token,
        ...env,
      } as unknown as NodeJS.ProcessEnv,
      timeout: 60_000,
    },
  );
}

const sentinels = [secret, email, encodeURIComponent(email), token, "sig-sentinel-77", "user_abc123", "sess_abc123", "body-sentinel-0451"];

describe("clerkPublicJwtKey.mjs as a CLI", () => {
  it("writes exactly the active key's PEM to stdout and only the kid line to stderr", () => {
    const result = runCli("ok");

    expect(result.status).toBe(0);
    expect(result.stdout).toBe(expectedPem);
    expect(result.stderr).toBe("Clerk published several signing keys; active kid is kid-b.\n");
    for (const value of sentinels) expect(result.stdout, value).not.toContain(value);
  });

  it("prints a fixed message, no body or token, and exits 1 on a malformed 200 token response", () => {
    const result = runCli("malformed-token");

    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("Clerk Backend API session token creation returned malformed JSON.\n");
    for (const value of sentinels) expect(result.stderr, value).not.toContain(value);
    expect(result.stderr).not.toMatch(/\bat \S+ \(|node:internal|SyntaxError|cause/);
  });

  it("prints only its fixed message, with no stack, for a refused publishable key", () => {
    const result = runCli("ok", { NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "not-a-key" });

    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("Trusted browser swarm requires a Clerk pk_test_ publishable key.\n");
  });
});
