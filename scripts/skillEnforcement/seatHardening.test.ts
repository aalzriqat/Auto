/**
 * SCRUM-1139 review round 2: revocation of a signed Seat 2 behind a cloud-linked Seat 1, and isolated cover for the
 * Seat 2 rules (separate review comments, one report prefix family, full 40-character SHA). Each isolated test
 * asserts that exactly one problem is reported, so no other check can be the reason for the refusal.
 */
import { describe, expect, test } from "vitest";
import { check } from "./checkPrSkillEvidence.mjs";
import { evaluate, localReviewUrls } from "./prSkillEvidence.mjs";
import { refresh } from "./refreshPrSkillEvidence.mjs";
import { fill, fillSigned, SEAT2_REVIEW_URL, SEAT2_UUID, SHA40, signedEvaluate } from "./skillEvidenceFixtures";

const money = ["convex/sales.ts", "convex/sales.test.ts"];
const sha = SHA40;
const env = { REPO: "o/r", PR_NUMBER: "7", GH_TOKEN: "fixture" };
const opus = "34ac5a8c-b7c5-4c86-b828-a441cf9d671a";
const implementer = "ec2081f1-524c-4529-bd10-f70bf3c03694";
const review1 = "https://github.com/o/r/pull/7#issuecomment-123";
const files = money.map((filename) => ({ filename, status: "modified", sha, additions: 1, deletions: 1, changes: 2, patch: "@@ -1 +1 @@\n-old\n+new" }));
const seat2Lines = (prefix: string, model = "claude-fable-5-2") =>
  [`${prefix} session: ${SEAT2_UUID}`, `${prefix} model: ${model}`, `${prefix} effort: medium`, `${prefix} SHA: ${sha}`,
    `${prefix} verdict: CERTIFY`, "Signed: Some reviewer"].join("\n");

describe("revocation of a signed Seat 2 behind a cloud-linked Seat 1", () => {
  // Seat 1 is the default claude.ai session link of fill(); only Seat 2 has a signed report.
  const body = fillSigned({ "Seat 2 model": "claude-fable-5-2" });

  function fetchFor(report: string, edited = false) {
    const comment = { html_url: SEAT2_REVIEW_URL, issue_url: "https://api.github.com/repos/o/r/issues/7", author_association: "OWNER",
      created_at: "2026-12-01T00:00:00Z", updated_at: edited ? "2026-12-01T00:05:00Z" : "2026-12-01T00:00:00Z", body: report };
    const pr = { state: "open", body, head: { sha }, base: { ref: "main", sha: "b".repeat(40) }, commits: 1, changed_files: files.length };
    return (async (input: string, init?: RequestInit) => {
      if (init?.method) return { ok: true, json: async () => ({ id: 42 }) } as Response;
      const path = new URL(String(input)).pathname;
      const json = path.endsWith("/comments/124") ? comment : path.endsWith("/files") ? files
        : path.endsWith("/commits") ? [{ sha, commit: { message: "Implement the change" } }] : pr;
      return { ok: true, status: 200, json: async () => json } as Response;
    }) as typeof fetch;
  }

  test("report discovery lists the Seat 2 report even when Seat 1 is a cloud link", () => {
    expect(localReviewUrls(body)).toEqual([SEAT2_REVIEW_URL]);
  });

  test("the unedited report passes directly and refresh publishes success", async () => {
    expect((await check(env, fetchFor(seat2Lines("Local Claude")), new Map())).exitCode).toBe(0);
    expect(await refresh({ ...env, COMMENT_ID: "124" }, fetchFor(seat2Lines("Local Claude")), new Map()))
      .toEqual({ refreshed: true, head: sha, conclusion: "success" });
  });

  test("an edited Seat 2 report makes refresh re-evaluate and refuse", async () => {
    const edited = fetchFor(seat2Lines("Local Claude"), true);
    expect((await check(env, edited, new Map())).exitCode).toBe(1);
    expect(await refresh({ ...env, COMMENT_ID: "124" }, edited, new Map()))
      .toEqual({ refreshed: true, head: sha, conclusion: "failure" });
  });
});

describe("isolated Seat 2 rules (exactly one problem each)", () => {
  const signedBody = (over: Record<string, string> = {}) => fill({
    "Seat 1 session": `local:${opus}`, "Seat 1 SHA": sha, "Seat 2 SHA": sha, "Seat 2 model": "claude-fable-5-2", "Seat 2 effort": "medium", ...over,
  }) + `- Implementer session: ${implementer}\n- Seat 1 review: ${review1}\n- Seat 2 session: local:${SEAT2_UUID}\n- Seat 2 review: ${SEAT2_REVIEW_URL}\n`;
  const run = (body: string) => evaluate({ body, files: money, head: sha, isPrCommit: async () => true,
    localReview: async () => [], geminiSeat2Review: async () => [] });

  test("Seat 2 review URL must differ from the Seat 1 review URL", async () => {
    const result = await run(signedBody().replace(SEAT2_REVIEW_URL, review1));
    expect(result.problems).toEqual(["Seat 1 and Seat 2 need two separate signed same-PR reports."]);
  });

  test("the control: two different review URLs pass", async () => {
    expect((await run(signedBody())).problems).toEqual([]);
  });

  test.each(["abc1234", "a".repeat(39), "a".repeat(41), "not-a-sha"])("Seat 2 SHA %j is not a full 40-character SHA", async (value) => {
    const result = await signedEvaluate({ body: fillSigned({ "Seat 2 SHA": value }), files: money, isPrCommit: async () => true });
    expect(result.problems.filter((p: string) => p.includes("Seat 2 must certify the full current PR head SHA"))).toHaveLength(1);
  });

  test("a 40-character Seat 2 SHA with a trailing note is accepted as the SHA", async () => {
    expect((await signedEvaluate({ body: fillSigned({ "Seat 2 SHA": `${sha} (head)` }), files: money, isPrCommit: async () => true })).problems).toEqual([]);
  });
});

describe("exactly one report prefix family per report", () => {
  const prFor = (seat2Report: string) => {
    const body = fillSigned({ "Seat 2 model": "claude-fable-5-2" });
    const comment = { html_url: SEAT2_REVIEW_URL, issue_url: "https://api.github.com/repos/o/r/issues/7", author_association: "OWNER",
      created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z", body: seat2Report };
    const pr = { state: "open", body, head: { sha }, base: { ref: "main", sha: "b".repeat(40) }, commits: 1, changed_files: files.length };
    return (async (input: string) => {
      const path = new URL(String(input)).pathname;
      const json = path.endsWith("/comments/124") ? comment : path.endsWith("/files") ? files
        : path.endsWith("/commits") ? [{ sha, commit: { message: "Implement the change" } }] : pr;
      return { ok: true, status: 200, json: async () => json } as Response;
    }) as typeof fetch;
  };
  const problemLines = (lines: string[]) => lines.filter((l) => l.startsWith("- "));

  test.each(["Local Claude", "Local Codex", "Claude", "Codex"])("a report using only the %s prefix passes", async (prefix) => {
    expect((await check(env, prFor(seat2Lines(prefix)), new Map())).exitCode).toBe(0);
  });

  test.each([["Local Claude", "Codex"], ["Local Codex", "Local Claude"], ["Claude", "Codex"]])(
    "a report with both the %s and %s prefixes is refused with one problem", async (one, two) => {
      const result = await check(env, prFor(`${seat2Lines(one)}\n${two} session: ${SEAT2_UUID}`), new Map());
      expect(result.exitCode).toBe(1);
      expect(problemLines(result.lines)).toHaveLength(1);
      expect(problemLines(result.lines)[0]).toContain("must match its review identifier");
    });
});
