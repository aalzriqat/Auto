import { describe, expect, test } from "vitest";
import { check } from "./checkPrSkillEvidence.mjs";

// The merge-queue judge is bound to the head that queueRevision.mjs proved built the group (EXPECTED_HEAD_SHA). The PR
// side never sets it, so its behaviour is unchanged.
const LIVE = "a".repeat(40);
const PR = { number: 7, head: { sha: LIVE, repo: { full_name: "o/r" } }, base: { ref: "main", sha: "c".repeat(40), repo: { full_name: "o/r" } }, changed_files: 0, commits: 0, body: "" };

function fakeFetch() {
  const urls: string[] = [];
  const fetchImpl = async (url: URL) => {
    urls.push(url.pathname + url.search);
    const isPr = url.pathname.endsWith("/pulls/7");
    return { ok: true, status: 200, headers: new Headers(), json: async () => (isPr ? PR : []) };
  };
  return { fetchImpl: fetchImpl as unknown as typeof fetch, urls };
}
const env = (over: Record<string, string> = {}) => ({ REPO: "o/r", PR_NUMBER: "7", GH_TOKEN: "t", ...over });

describe("EXPECTED_HEAD_SHA", () => {
  test("a live PR head other than the proven one is refused before anything else is read", async () => {
    const { fetchImpl, urls } = fakeFetch();
    const result = await check(env({ EXPECTED_HEAD_SHA: "b".repeat(40) }), fetchImpl);
    expect(result.exitCode).toBe(1);
    expect(result.lines.join("\n")).toMatch(/head .* is not the revision proven/i);
    expect(urls.some((u) => u.includes("/files"))).toBe(false);
  });

  test("the proven head lets the check continue", async () => {
    const { fetchImpl, urls } = fakeFetch();
    await check(env({ EXPECTED_HEAD_SHA: LIVE }), fetchImpl).catch(() => undefined);
    expect(urls.some((u) => u.includes("/files"))).toBe(true);
  });

  test("unset or empty (the PR side) changes nothing", async () => {
    for (const over of [{}, { EXPECTED_HEAD_SHA: "" }] as Record<string, string>[]) {
      const { fetchImpl, urls } = fakeFetch();
      await check(env(over), fetchImpl).catch(() => undefined);
      expect(urls.some((u) => u.includes("/files"))).toBe(true);
    }
  });

  test("a head that moves after the inventory is read is refused, even when nothing is required", async () => {
    const urls: string[] = [];
    let prReads = 0;
    const fetchImpl = (async (url: URL) => {
      urls.push(url.pathname);
      const isPr = url.pathname.endsWith("/pulls/7");
      if (isPr) prReads += 1;
      // first read: the proven head; every later read: the PR has moved
      const body = isPr ? { ...PR, head: { ...PR.head, sha: prReads === 1 ? LIVE : "d".repeat(40) } } : [];
      return { ok: true, status: 200, headers: new Headers(), json: async () => body };
    }) as unknown as typeof fetch;
    const result = await check(env({ EXPECTED_HEAD_SHA: LIVE }), fetchImpl);
    expect(result.exitCode).toBe(1);
    expect(result.lines.join("\n")).toMatch(/moved|changed/i);
    expect(prReads).toBeGreaterThan(1);
  });
});