import { createPublicKey, generateKeyPairSync } from "node:crypto";

// Shared fixtures for the Clerk key resolver tests. No network, no real keys.

export function publishableKey(hostname = "steady-hound-42.clerk.accounts.dev"): string {
  return "pk_test_" + Buffer.from(hostname + "$", "utf8").toString("base64url");
}

export function rsaJwk(): JsonWebKey {
  const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return publicKey.export({ format: "jwk" });
}
export const testSecret = ["sk", "test", "unit"].join("_");
export const loginUser = "e2e-user@example.test";

export function jwtWithHeader(header: Record<string, unknown>): string {
  const b64 = (value: unknown) =>
    Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
  return b64(header) + "." + b64({ sub: "user_1" }) + ".signature";
}

export function spkiPem(jwk: object): string {
  return createPublicKey({ key: jwk as Record<string, unknown>, format: "jwk" })
    .export({ type: "spki", format: "pem" })
    .toString();
}
export function rotation(extra: Record<string, unknown> = {}) {
  const a = { ...rsaJwk(), use: "sig", alg: "RS256", kid: "kid-a" };
  const b = { ...rsaJwk(), use: "sig", alg: "RS256", kid: "kid-b", ...extra };
  return { a, b, jwks: { keys: [a, b] } };
}

export const rotationOptions = () => ({
  publishableKey: publishableKey(),
  secretKey: testSecret,
  loginUser,
});
