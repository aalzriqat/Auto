/**
 * SCRUM-753 review round 1: two owner aliases of ONE comment must not count as two separate reports.
 * One comment may hold the Gemini and the Local Codex report formats at once, so the only thing keeping the two seats
 * independent is that their links name different comments.
 */
import { describe, expect, test } from "vitest";
import { check, sameCommentUrl, scopeDigest } from "./checkPrSkillEvidence.mjs";
import { evaluate } from "./prSkillEvidence.mjs";
import { fill, SEAT2_UUID } from "./skillEvidenceFixtures";

const sha = "a".repeat(40);
const gemini = "https://autoflow-ncu1880.slack.com/archives/C0CEKAY4GL8/p1794613916827239";
const codex = "34ac5a8c-b7c5-4c86-b828-a441cf9d671a";
const implementer = "ec2081f1-524c-4529-bd10-f70bf3c03694";
const repo = "AutoflowDealer/Auto";
const baseSha = "b".repeat(40);
const beforeTree = "c".repeat(40);
const headTree = "d".repeat(40);
const link = (owner: string, id: number) => `https://github.com/${owner}/Auto/pull/7#issuecomment-${id}`;
const file = { filename: "scripts/intelligence/trustedBrowserJevSuggestions.mjs", status: "modified", sha, additions: 1, deletions: 1, changes: 2, patch: "@@ -1 +1 @@\n-old\n+new" };
const digest = scopeDigest([file]);
if (!digest) throw new Error("fixture needs a complete patch");
const registry = new Map([[7, { digest, implementer, Gemini: gemini, Codex: codex }]]);
const geminiLines = `Gemini review source: ${gemini}\nGemini model: Gemini 3.8 Flash\nGemini SHA: ${sha}\nGemini verdict: CERTIFY\nSigned: Gemini reviewer`;
const codexLines = `Local Codex session: ${codex}\nLocal Codex model: gpt-6.1-sol\nLocal Codex effort: medium\nLocal Codex SHA: ${sha}\nLocal Codex verdict: CERTIFY\nSigned: Codex reviewer`;

function fetchFor(seat1Url: string, seat2Url: string, bodyOfComment: (id: number) => string) {
  const body = fill({ "Seat 1 session": gemini, "Seat 1 model": "Gemini 3.8 Flash", "Seat 1 SHA": sha,
    "Seat 2 model": "gpt-6.1-sol", "Seat 2 effort": "medium", "Seat 2 SHA": sha }) +
    `- Implementer session: ${implementer}\n- Seat 1 review: ${seat1Url}\n- Seat 2 session: local:${codex}\n- Seat 2 review: ${seat2Url}\n`;
  const commits = [{ sha, commit: { message: "Implement provider recovery" } }];
  const pr = { state: "open", body, head: { sha }, base: { ref: "main", sha: baseSha }, commits: 1, changed_files: 1 };
  const tree = (head: boolean) => ({ sha: head ? headTree : beforeTree, truncated: false,
    tree: [{ path: file.filename, mode: "100644", sha: head ? sha : baseSha, type: "blob" }] });
  return (async (input: string) => {
    const url = new URL(String(input));
    const comment = url.pathname.match(/\/issues\/comments\/(\d+)$/);
    const replies: Record<string, unknown> = {
      [`compare/${baseSha}...${sha}`]: { base_commit: { sha: baseSha }, merge_base_commit: { sha: baseSha }, status: "ahead", total_commits: 1, commits },
      [`git/commits/${baseSha}`]: { sha: baseSha, tree: { sha: beforeTree } },
      [`git/commits/${sha}`]: { sha, tree: { sha: headTree } },
      [`git/trees/${beforeTree}`]: tree(false),
      [`git/trees/${headTree}`]: tree(true),
    };
    const json = comment
      ? { html_url: link("AutoflowDealer", Number(comment[1])), issue_url: `https://api.github.com/repos/${repo}/issues/7`,
        author_association: "OWNER", created_at: "2026-11-14T00:00:00Z", updated_at: "2026-11-14T00:00:00Z", body: bodyOfComment(Number(comment[1])) }
      : replies[url.pathname.replace(`/repos/${repo}/`, "")] ??
        (url.pathname.endsWith("/files") ? [file] : url.pathname.endsWith("/commits") ? commits : pr);
    return { ok: true, status: 200, json: async () => json } as Response;
  }) as typeof fetch;
}
const run = (fetchImpl: typeof fetch) => check({ REPO: repo, PR_NUMBER: "7", GH_TOKEN: "fixture" }, fetchImpl, registry);

describe("owner aliases of one comment are one report", () => {
  test("control: two different comments, one with the old owner, pass", async () => {
    const separate = (id: number) => (id === 123 ? geminiLines : codexLines);
    expect((await run(fetchFor(link("aalzriqat", 123), link("AutoflowDealer", 124), separate))).exitCode).toBe(0);
  });

  test.each([
    ["old owner then new owner", link("aalzriqat", 124), link("AutoflowDealer", 124)],
    ["new owner then old owner", link("AutoflowDealer", 124), link("aalzriqat", 124)],
    ["old owner then lower-case owner", link("aalzriqat", 124), link("autoflowdealer", 124)],
  ])("one comment holding both report formats cannot satisfy both seats (%s)", async (_label, seat1, seat2) => {
    const both = () => `${geminiLines.replace(/\nSigned:.*$/, "")}\n${codexLines}`;
    const result = await run(fetchFor(seat1, seat2, both));
    expect(result.exitCode).toBe(1);
    expect(result.lines.join("\n")).toContain("Two separate signed same-PR reports are required");
  });
});

describe("ordinary seats (local Seat 1, signed Seat 2): owner aliases of one comment are one report", () => {
  const opus = "34ac5a8c-b7c5-4c86-b828-a441cf9d671a";
  const money = ["convex/sales.ts", "convex/sales.test.ts"];
  const body = (seat1Url: string, seat2Url: string) => fill({
    "Seat 1 session": `local:${opus}`, "Seat 1 SHA": sha, "Seat 2 SHA": sha, "Seat 2 model": "claude-fable-5-2", "Seat 2 effort": "medium",
  }) + `- Implementer session: ${implementer}\n- Seat 1 review: ${seat1Url}\n- Seat 2 session: local:${SEAT2_UUID}\n- Seat 2 review: ${seat2Url}\n`;
  const run = (seat1Url: string, seat2Url: string) => evaluate({
    body: body(seat1Url, seat2Url), files: money, head: sha, isPrCommit: async () => true, localReview: async () => [], geminiSeat2Review: async () => [],
    canonicalReviewUrl: (url: string | undefined) => sameCommentUrl(url, repo, "7"),
  });

  test("control: two different comments pass", async () => {
    expect((await run(link("aalzriqat", 123), link("AutoflowDealer", 124))).problems).toEqual([]);
  });

  test.each([
    ["old owner then new owner", link("aalzriqat", 124), link("AutoflowDealer", 124)],
    ["new owner then old owner", link("AutoflowDealer", 124), link("aalzriqat", 124)],
    ["old owner then lower-case owner", link("aalzriqat", 124), link("autoflowdealer", 124)],
  ])("%s is refused as one report", async (_label, seat1, seat2) => {
    expect((await run(seat1, seat2)).problems).toEqual(["Seat 1 and Seat 2 need two separate signed same-PR reports."]);
  });
});