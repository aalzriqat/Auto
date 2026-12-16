/**
 * SCRUM-753: the repository moves from aalzriqat/Auto to AutoflowDealer/Auto. PR bodies written before the transfer
 * keep old-owner report links, and GitHub's API returns the new owner afterwards. Same-PR comment links under either
 * canonical owner are accepted; nothing else about the link loosens (other repository, other PR, issues path, fork).
 */
import { describe, expect, test } from "vitest";
import { check } from "./checkPrSkillEvidence.mjs";
import { classifyPaths } from "./policy.mjs";
import { refresh } from "./refreshPrSkillEvidence.mjs";
import { fillSigned, SEAT2_REVIEW_URL, SEAT2_UUID, SHA40 } from "./skillEvidenceFixtures";

const sha = SHA40;
const money = ["convex/sales.ts", "convex/sales.test.ts"];
const files = money.map((filename) => ({ filename, status: "modified", sha, additions: 1, deletions: 1, changes: 2, patch: "@@ -1 +1 @@\n-old\n+new" }));
const report = [`Local Claude session: ${SEAT2_UUID}`, "Local Claude model: claude-fable-5-2", "Local Claude effort: medium",
  `Local Claude SHA: ${sha}`, "Local Claude verdict: CERTIFY", "Signed: Some reviewer"].join("\n");

/** A PR in `repo` whose body links the Seat 2 report with `bodyUrl`; the API answers with the repo's own current URLs. */
function fetchFor(repo: string, bodyUrl: string, htmlUrl?: string) {
  const body = fillSigned({ "Seat 2 model": "claude-fable-5-2" }).replace(SEAT2_REVIEW_URL, bodyUrl);
  const comment = { html_url: htmlUrl ?? `https://github.com/${repo}/pull/7#issuecomment-124`, issue_url: `https://api.github.com/repos/${repo}/issues/7`,
    author_association: "OWNER", created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z", body: report };
  const pr = { state: "open", body, head: { sha }, base: { ref: "main", sha: "b".repeat(40) }, commits: 1, changed_files: files.length };
  return (async (input: string, init?: RequestInit) => {
    if (init?.method) return { ok: true, json: async () => ({ id: 42 }) } as Response;
    const path = new URL(String(input)).pathname;
    const json = path.endsWith("/comments/124") ? comment : path.endsWith("/files") ? files
      : path.endsWith("/commits") ? [{ sha, commit: { message: "Implement the change" } }] : pr;
    return { ok: true, status: 200, json: async () => json } as Response;
  }) as typeof fetch;
}
const run = (repo: string, bodyUrl: string) =>
  check({ REPO: repo, PR_NUMBER: "7", GH_TOKEN: "fixture" }, fetchFor(repo, bodyUrl), new Map());
const url = (owner: string, name = "Auto", path = "pull/7") => `https://github.com/${owner}/${name}/${path}#issuecomment-124`;

describe("signed-report links across the repository transfer", () => {
  test.each([
    ["aalzriqat/Auto", url("aalzriqat")],
    ["AutoflowDealer/Auto", url("AutoflowDealer")],
    ["AutoflowDealer/Auto", url("aalzriqat")],
    ["aalzriqat/Auto", url("AutoflowDealer")],
    ["AutoflowDealer/Auto", url("autoflowdealer")],
    ["fork-user/Auto", url("fork-user")],
  ])("repo %s accepts %s", async (repo, bodyUrl) => {
    expect((await run(repo, bodyUrl)).exitCode).toBe(0);
  });

  test.each([
    ["another owner", "AutoflowDealer/Auto", url("someone-else")],
    ["another repository name", "AutoflowDealer/Auto", url("aalzriqat", "Other")],
    ["another PR", "AutoflowDealer/Auto", url("aalzriqat", "Auto", "pull/8")],
    ["the issues path", "AutoflowDealer/Auto", url("aalzriqat", "Auto", "issues/7")],
    ["a lookalike owner", "AutoflowDealer/Auto", url("aalzriqat-evil")],
    ["a canonical owner from a fork", "fork-user/Auto", url("aalzriqat")],
    ["a canonical owner from a fork of the new name", "fork-user/Auto", url("AutoflowDealer")],
    ["the new owner on a non-canonical repository name", "aalzriqat/Other", url("AutoflowDealer", "Other")],
    ["the old owner on a non-canonical repository name", "AutoflowDealer/Other", url("aalzriqat", "Other")],
    ["an upper-case path segment", "AutoflowDealer/Auto", url("aalzriqat", "Auto", "PULL/7")],
    ["an upper-case path segment on the exact owner", "aalzriqat/Auto", url("AutoflowDealer", "Auto", "Pull/7")],
  ])("refuses %s", async (_label, repo, bodyUrl) => {
    expect((await run(repo, bodyUrl)).exitCode).toBe(1);
  });

  test("refresh recognises an old-owner link in the body after the transfer", async () => {
    const repo = "AutoflowDealer/Auto";
    expect(await refresh({ REPO: repo, PR_NUMBER: "7", COMMENT_ID: "124", GH_TOKEN: "fixture" }, fetchFor(repo, url("aalzriqat")), new Map()))
      .toEqual({ refreshed: true, head: sha, conclusion: "success" });
  });

  test("refresh ignores a link to a different repository", async () => {
    const repo = "AutoflowDealer/Auto";
    expect(await refresh({ REPO: repo, PR_NUMBER: "7", COMMENT_ID: "124", GH_TOKEN: "fixture" }, fetchFor(repo, url("someone-else")), new Map()))
      .toEqual({ refreshed: false });
  });


  test("refresh ignores an upper-case path segment and a non-canonical repository alias", async () => {
    const send = (repo: string, bodyUrl: string) =>
      refresh({ REPO: repo, PR_NUMBER: "7", COMMENT_ID: "124", GH_TOKEN: "fixture" }, fetchFor(repo, bodyUrl), new Map());
    expect(await send("AutoflowDealer/Auto", url("aalzriqat", "Auto", "PULL/7"))).toEqual({ refreshed: false });
    expect(await send("aalzriqat/Other", url("AutoflowDealer", "Other"))).toEqual({ refreshed: false });
  });

  test("refuses a comment whose own html_url is not the linked comment (the API answer must equal the link)", async () => {
    const repo = "aalzriqat/Auto";
    const result = await check({ REPO: repo, PR_NUMBER: "7", GH_TOKEN: "fixture" },
      fetchFor(repo, url("aalzriqat"), "https://github.com/aalzriqat/Auto/pull/7#issuecomment-999"), new Map());
    expect(result.exitCode).toBe(1);
  });
});

describe("gate classification of the scripts that decide what a required check runs (SCRUM-753)", () => {
  test("scripts/ci is gate code", () => {
    const c = classifyPaths(["scripts/ci/gitleaksScanRange.mjs", "scripts/ci/selectUnitTests.mjs", "scripts/ci/restampReusedCoverage.mjs", "scripts/cinema.ts"]);
    expect(c.gate).toEqual(["scripts/ci/gitleaksScanRange.mjs", "scripts/ci/selectUnitTests.mjs", "scripts/ci/restampReusedCoverage.mjs"]);
  });
});