import { describe, expect, test } from "vitest";
import { check } from "./checkPrSkillEvidence.mjs";

// The merge-queue judge is bound to the head that queueRevision.mjs proved built the group (EXPECTED_HEAD_SHA). The PR
// side never sets it, so its behaviour is unchanged.
const LIVE = "a".repeat(40);
const PR = { number: 7, head: { sha: LIVE, repo: { full_name: "o/r" } }, base: { ref: "main", sha: "c".repeat(40), repo: { full_name: "o/r" } }, changed_files: 0, commits: 0, body: "" };

const BASE = PR.base.sha;
const compareBody = (files: unknown[] = [], total = 0) => ({
  base_commit: { sha: BASE }, merge_base_commit: { sha: BASE }, status: total ? "ahead" : "identical", total_commits: total,
  commits: Array.from({ length: total }, () => ({ sha: LIVE, commit: { message: "change" } })), files,
});

function fakeFetch(compare: unknown = compareBody(), prFiles: unknown[] = []) {
  const urls: string[] = [];
  const fetchImpl = async (url: URL) => {
    urls.push(url.pathname + url.search);
    const isPr = url.pathname.endsWith("/pulls/7");
    const body = isPr ? PR : url.pathname.includes("/compare/") ? compare : url.pathname.endsWith("/files") ? prFiles : [];
    return { ok: true, status: 200, headers: new Headers(), json: async () => body };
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
    expect(urls.some((u) => u.includes("/files") || u.includes("/compare/"))).toBe(false);
  });

  test("the proven head lets the check continue", async () => {
    const { fetchImpl, urls } = fakeFetch();
    await check(env({ EXPECTED_HEAD_SHA: LIVE }), fetchImpl);
    expect(urls.some((u) => u.includes(`/compare/${BASE}...${LIVE}`))).toBe(true);
    expect(urls.some((u) => u.includes("/pulls/7/files") || u.includes("/pulls/7/commits"))).toBe(false);
  });

  test("unset or empty (the PR side) changes nothing", async () => {
    for (const over of [{}, { EXPECTED_HEAD_SHA: "" }] as Record<string, string>[]) {
      const { fetchImpl, urls } = fakeFetch();
      await check(env(over), fetchImpl).catch(() => undefined);
      expect(urls.some((u) => u.includes("/pulls/7/files"))).toBe(true);
      expect(urls.some((u) => u.includes("/compare/"))).toBe(false);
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
      const body = isPr ? { ...PR, head: { ...PR.head, sha: prReads === 1 ? LIVE : "d".repeat(40) } } : url.pathname.includes("/compare/") ? compareBody() : [];
      return { ok: true, status: 200, headers: new Headers(), json: async () => body };
    }) as unknown as typeof fetch;
    const result = await check(env({ EXPECTED_HEAD_SHA: LIVE }), fetchImpl);
    expect(result.exitCode).toBe(1);
    expect(result.lines.join("\n")).toMatch(/moved|changed/i);
    expect(prReads).toBeGreaterThan(1);
  });

  test("A to B to A: an inventory that came from B is never used; files are read by the proven SHA", async () => {
    // The live head reads A (the proven head) every time, but the PR files endpoint now lists B's money file.
    // Compare is addressed by the proven SHA, so it still lists A's (empty) inventory.
    const moneyFile = { filename: "convex/sales.ts", status: "modified", sha: "e".repeat(40), patch: "@@ -1 +1 @@\n-a\n+b", additions: 1, deletions: 1 };
    const { fetchImpl, urls } = fakeFetch(compareBody([], 1), [moneyFile]);
    const result = await check(env({ EXPECTED_HEAD_SHA: LIVE }), fetchImpl);
    expect(urls.some((u) => u.includes("/pulls/7/files"))).toBe(false);
    expect(result.exitCode).toBe(0); // A touches nothing protected, so B's file cannot make it a different verdict
  });

  test("the inventory of the proven SHA decides: its protected file without evidence is refused", async () => {
    const moneyFile = { filename: "convex/sales.ts", status: "modified", sha: "e".repeat(40), patch: "@@ -1 +1 @@\n-a\n+b", additions: 1, deletions: 1 };
    const { fetchImpl } = fakeFetch(compareBody([moneyFile], 1), []);
    expect((await check(env({ EXPECTED_HEAD_SHA: LIVE }), fetchImpl)).exitCode).toBe(1);
  });

  test("a saturated compare file list (300 files) is refused", async () => {
    const rows = Array.from({ length: 300 }, (_, i) => ({ filename: `docs/f${i}.md`, status: "added", sha: "e".repeat(40) }));
    const { fetchImpl } = fakeFetch(compareBody(rows, 1));
    const result = await check(env({ EXPECTED_HEAD_SHA: LIVE }), fetchImpl);
    expect(result.exitCode).toBe(1);
    expect(result.lines.join("\n")).toMatch(/inventory is unavailable/);
  });

  test.each([["missing", undefined], ["null", null], ["an object", { a: 1 }], ["a string", "x"]])(
    "a compare response whose files field is %s is refused, not read as an empty inventory", async (_label, files) => {
      const body = { ...compareBody([], 1), files } as Record<string, unknown>;
      if (files === undefined) delete body.files;
      const { fetchImpl } = fakeFetch(body);
      const result = await check(env({ EXPECTED_HEAD_SHA: LIVE }), fetchImpl);
      expect(result.exitCode).toBe(1);
      expect(result.lines.join("\n")).toMatch(/inventory is unavailable/);
    });
});