import { describe, expect, it, vi } from "vitest";
import {
  jwtWithHeader, rotation, rotationOptions,
} from "./clerkPublicJwtKeyTestKit";
import { fetchClerkTestJwtPem } from "./clerkPublicJwtKey.mjs";

// Clerk Backend API (clerk/openapi-specs bapi/2025-04-10.yml): CreateSessionToken
// accepts only application/json, with an optional object body
// ({ expires_in_seconds }). A POST with no body and no Content-Type was answered
// with HTTP 415 (Unsupported Media Type). Every POST must declare JSON and carry
// a JSON object.

interface Recorded {
  method: string;
  url: string;
  contentType: string | null;
  body: unknown;
}

function recordingFetch(jwks: unknown) {
  const recorded: Recorded[] = [];
  const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
  const fetchImpl = vi.fn(async (resource: string | URL | Request, init?: RequestInit) => {
    const url = String(resource);
    const headers = new Headers(init?.headers);
    recorded.push({
      method: init?.method ?? "GET",
      url,
      contentType: headers.get("content-type"),
      body: init?.body,
    });
    if (url.endsWith("/.well-known/jwks.json")) return json(jwks);
    if (url.includes("/users?")) return json([{ id: "user_abc123" }]);
    if (url.endsWith("/v1/sessions")) return json({ id: "sess_abc123" });
    if (url.endsWith("/tokens")) {
      return json({ jwt: jwtWithHeader({ alg: "RS256", kid: "kid-b" }) });
    }
    return json({});
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, recorded };
}

describe("Clerk Backend API request shape", () => {
  it("sends application/json and a JSON object on the session token POST", async () => {
    const { jwks } = rotation();
    const r = recordingFetch(jwks);

    await fetchClerkTestJwtPem({ ...rotationOptions(), fetchImpl: r.fetchImpl });

    const tokenCall = r.recorded.find((c) => c.url.endsWith("/sessions/sess_abc123/tokens"));
    expect(tokenCall?.method).toBe("POST");
    expect(tokenCall?.contentType).toBe("application/json");
    expect(tokenCall?.body).toBe("{}");
  });

  it("gives every Backend API POST a JSON content type and a body", async () => {
    const { jwks } = rotation();
    const r = recordingFetch(jwks);

    await fetchClerkTestJwtPem({ ...rotationOptions(), fetchImpl: r.fetchImpl });

    const posts = r.recorded.filter((c) => c.method === "POST");
    expect(posts.map((c) => c.url.replace("https://api.clerk.com/v1", ""))).toEqual([
      "/sessions",
      "/sessions/sess_abc123/tokens",
      "/sessions/sess_abc123/revoke",
    ]);
    for (const post of posts) {
      expect(post.contentType).toBe("application/json");
      expect(typeof post.body).toBe("string");
      expect(typeof JSON.parse(post.body as string)).toBe("object");
    }
  });
});
