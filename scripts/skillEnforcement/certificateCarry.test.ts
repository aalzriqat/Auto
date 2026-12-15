import { describe, expect, test } from "vitest";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { check, getJson, safeLogLine } from "./checkPrSkillEvidence.mjs";
import { refresh } from "./refreshPrSkillEvidence.mjs";

const env = { REPO: "o/r", PR_NUMBER: "7", GH_TOKEN: "test" };
const oldBase = "1".repeat(40), main = "2".repeat(40), certified = "3".repeat(40), head = "4".repeat(40);
const foreign = "5".repeat(40);
const session = "df7e4a61-cb22-4774-9ed8-3c191d397ed2";
const source = "scripts/skillEnforcement/checkPrSkillEvidence.mjs";
const testFile = "scripts/skillEnforcement/certificateCarry.test.ts";
const reviewUrl = "https://github.com/o/r/pull/7#issuecomment-123";
const file = (filename: string) => ({ filename, status: "modified", additions: 1, deletions: 1, changes: 2,
  patch: "@@ -1 +1 @@\n-before\n+after" });
const files = () => [file(source), file(testFile)];
const seat2 = "7d1c0a52-3f0e-4b8e-9a57-0c6a1e2b9f44";
const withMessage = (c: { sha: string }) => ({ ...c, commit: { message: "Implement the change" } });
const seat2Url = "https://github.com/o/r/pull/7#issuecomment-124";
const seat2Report = (sha = certified) => `Local Codex session: ${seat2}\nLocal Codex model: gpt-6.1-sol\nLocal Codex effort: medium\nLocal Codex SHA: ${sha}\nLocal Codex verdict: CERTIFY\nSigned: Codex Seat 2\n`;
const body = (sha = certified, seat2Sha = certified) => `## Skill evidence
- Skills run: tdd, blast-radius, two-axis-review, engineering-principles, technical-writing, unslop
- Red run:
\`\`\`
FAIL ${testFile}: 1 failed
\`\`\`
- /simplify output:
\`\`\`
Reviewed the gate for reuse and simplification; no changes needed.
\`\`\`
- Seat 1 session: local:${session}
- Implementer session: 01a15fef-a4fe-79e2-a9a5-d91bff56cd10
- Seat 1 review: ${reviewUrl}
- Seat 1 model: claude-opus-5-5
- Seat 1 SHA: ${sha}
- Seat 2 model: gpt-6.1-sol
- Seat 2 effort: medium
- Seat 2 SHA: ${seat2Sha}
- Seat 2 session: local:${seat2}
- Seat 2 review: ${seat2Url}
`;
const report = (sha = certified) => `Local Claude session: ${session}
Local Claude model: claude-opus-5-5
Local Claude effort: high
Local Claude SHA: ${sha}
Local Claude verdict: CERTIFY
Signed: Claude Seat 1
`;
const comparison = (base: string, tip: string, changed = files()) => ({
  base_commit: { sha: base }, merge_base_commit: { sha: base },
  status: base === tip ? "identical" : "ahead", total_commits: base === tip ? 0 : 1,
  commits: base === tip ? [] : [{ sha: tip }], files: changed,
});

function fixture(exactHead = false) {
  const routes = new Map<string, unknown>();
  const pr = { body: body(exactHead ? head : certified, exactHead ? head : certified), head: { sha: head },
    base: { sha: main, ref: "main", repo: { full_name: "o/r" } }, commits: 2, changed_files: 2 };
  routes.set("/pulls/7", pr);
  routes.set("/pulls/7/files?per_page=100&page=1", files());
  routes.set("/pulls/7/commits?per_page=100&page=1", [{ sha: certified }, { sha: head }].map(withMessage));
  const comment = { html_url: reviewUrl, issue_url: "https://api.github.com/repos/o/r/issues/7",
    author_association: "OWNER", body: report(exactHead ? head : certified) };
  routes.set("/issues/comments/123", comment);
  routes.set("/issues/comments/124", { ...comment, html_url: seat2Url, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z", body: seat2Report(exactHead ? head : certified) });
  const before = { ...comparison(main, certified), status: "diverged", merge_base_commit: { sha: oldBase } };
  const after = comparison(main, head);
  const delta = comparison(oldBase, main, [file("other.txt")]);
  routes.set(`/compare/${main}...${certified}?per_page=100&page=1`, before);
  routes.set(`/compare/${main}...${head}?per_page=100&page=1`, after);
  routes.set(`/compare/${main}...${main}?per_page=100&page=1`, comparison(main, main, []));
  routes.set(`/compare/${oldBase}...${main}?per_page=100&page=1`, delta);
  const merge = { sha: head, tree: { sha: head }, parents: [{ sha: certified }, { sha: main }] };
  routes.set(`/git/commits/${head}`, merge);
  for (const sha of [oldBase, main, certified]) {
    routes.set(`/git/commits/${sha}`, { sha, tree: { sha }, parents: [{ sha: oldBase }] });
  }
  const trees = new Map<string, { sha: string; truncated: boolean; tree: Array<{ path: string; mode: string; type: string; sha: string }> }>();
  for (const sha of [oldBase, main, certified, head]) {
    const tree = { sha, truncated: false, tree: [source, testFile, "other.txt"].map((path) => ({
      path, mode: "100644", type: "blob", sha: path === "other.txt" ? ([oldBase, certified].includes(sha) ? oldBase : main) :
        ([head, certified].includes(sha) ? certified : oldBase),
    })) };
    trees.set(sha, tree);
    routes.set(`/git/trees/${sha}?recursive=1`, tree);
  }
  const mainCommit = { sha: main, files: [file("other.txt")] };
  routes.set(`/commits/${main}?per_page=100&page=1`, mainCommit);
  const errors = new Map<string, number>();
  const fetchImpl = (async (url: string) => {
    const path = String(url).replace("https://api.github.com/repos/o/r", "");
    if (errors.has(path)) return { ok: false, status: errors.get(path) } as Response;
    if (!routes.has(path)) throw new Error(`Unexpected API request ${path}`);
    return { ok: true, status: 200, json: async () => routes.get(path) } as Response;
  }) as typeof fetch;
  return { routes, errors, pr, comment, before, after, delta, merge, trees, mainCommit,
    run: () => check(env, fetchImpl) };
}

// Seat 2's SCRUM-874 reproduction: identical +/- lines in different functions.
function relocatedEdit() {
  const base = ["export function canReadPublic() {", "  return false;", "}",
    ...Array.from({ length: 10 }, (_, i) => `// separate function ${i}`),
    "export function canSendPayment() {", "  return false;", "}", ""].join("\n");
  const reviewed = base.replace("  return false;", "  return true;");
  const at = base.lastIndexOf("  return false;");
  const relocated = base.slice(0, at) + base.slice(at).replace("  return false;", "  return true;");
  const directory = mkdtempSync(join(tmpdir(), "auto874-relocation-"));
  const paths = ["base", "reviewed", "relocated"].map((name) => join(directory, name));
  try {
    [base, reviewed, relocated].forEach((content, i) => writeFileSync(paths[i], content));
    const patches = paths.slice(1).map((path) => {
      const diff = spawnSync("git", ["diff", "--no-index", "--no-ext-diff", "--unified=3", paths[0], path], { encoding: "utf8" });
      expect(diff.status).toBe(1);
      return diff.stdout.slice(diff.stdout.indexOf("@@")).trimEnd();
    });
    const blobs = [base, reviewed, relocated].map((content) => createHash("sha1")
      .update(`blob ${Buffer.byteLength(content)}\0`).update(content).digest("hex"));
    expect(blobs[1]).not.toBe(blobs[2]);
    return { patches, blobs };
  } finally {
    paths.forEach((path) => unlinkSync(path));
    rmdirSync(directory);
  }
}

function addMiddleUpdate(f: ReturnType<typeof fixture>) {
  const middle = "6".repeat(40);
  f.pr.commits = 3;
  f.routes.set("/pulls/7/commits?per_page=100&page=1", [{ sha: certified }, { sha: middle }, { sha: head }].map(withMessage));
  f.merge.parents[0].sha = middle;
  f.routes.set(`/git/commits/${middle}`, { sha: middle, tree: { sha: middle }, parents: [{ sha: certified }, { sha: main }] });
  const tree = { ...structuredClone(f.trees.get(head)!), sha: middle };
  f.trees.set(middle, tree);
  f.routes.set(`/git/trees/${middle}?recursive=1`, tree);
  f.routes.set(`/compare/${main}...${middle}?per_page=100&page=1`, comparison(main, middle));
  return middle;
}

describe("certificate carry across update-from-main (SCRUM-874)", () => {
  test("refuses a merge that relocates the reviewed edit", async () => {
    const f = fixture();
    const { patches, blobs } = relocatedEdit();
    f.before.files[0].patch = patches[0];
    f.after.files[0].patch = patches[1];
    for (const [sha, blob] of [[oldBase, blobs[0]], [main, blobs[0]], [certified, blobs[1]], [head, blobs[2]]]) {
      f.trees.get(sha)!.tree[0].sha = blob;
    }
    expect((await f.run()).exitCode).toBe(1);
  });

  test.each([source, "other.txt"])("refuses an impure intermediate update merge changing %s even when H restores it", async (path) => {
    const f = fixture();
    const middle = addMiddleUpdate(f);
    f.trees.get(middle)!.tree.find((entry) => entry.path === path)!.sha = foreign;
    expect((await f.run()).exitCode).toBe(1);
  });

  test.each(["reviewed", "base"])("refuses different %s blobs despite identical patch lines and modes", async (side) => {
    const f = fixture();
    f.trees.get(side === "reviewed" ? head : main)!.tree[0].sha = foreign;
    const result = await f.run();
    expect(result.exitCode).toBe(1);
    expect(result.lines.join("\n")).toContain(`PR ${side} blob changed`);
  });

  test("a rename carries only while the blob at its old base path is unchanged", async () => {
    const f = fixture();
    const renamed = { ...file("renamed.mjs"), status: "renamed", previous_filename: source };
    f.before.files[0] = renamed;
    f.after.files[0] = renamed;
    f.routes.set("/pulls/7/files?per_page=100&page=1", [renamed, file(testFile)]);
    for (const sha of [certified, head]) f.trees.get(sha)!.tree[0].path = renamed.filename;
    expect((await f.run()).exitCode).toBe(0);
    f.trees.get(main)!.tree[0].sha = foreign;
    const result = await f.run();
    expect(result.exitCode).toBe(1);
    expect(result.lines.join("\n")).toContain(`PR base blob changed for ${source}`);
  });

  test.each(["added", "removed"])("a clean %s file carries with matching absence and blob evidence", async (status) => {
    const f = fixture();
    const changed = status === "added"
      ? { ...file(source), status, additions: 1, deletions: 0, changes: 1, patch: "@@ -0,0 +1 @@\n+after" }
      : { ...file(source), status, additions: 0, deletions: 1, changes: 1, patch: "@@ -1 +0,0 @@\n-before" };
    f.before.files[0] = changed;
    f.after.files[0] = changed;
    for (const sha of status === "added" ? [oldBase, main] : [certified, head]) f.trees.get(sha)!.tree.shift();
    expect((await f.run()).exitCode).toBe(0);
  });

  test.each(["missing", "truncated"])("refuses %s intermediate tree evidence", async (condition) => {
    const f = fixture();
    const middle = addMiddleUpdate(f);
    if (condition === "missing") f.errors.set(`/git/trees/${middle}?recursive=1`, 403);
    else f.trees.get(middle)!.truncated = true;
    const result = await f.run();
    expect(result.exitCode).toBe(1);
    expect(result.lines.join("\n")).not.toContain("carried from");
  });

  // Owner ruling 2026-12-09 (SCRUM-1129): an Opus 5.5 Seat 1 report at medium or high carries; anything else does not.
  test.each([["medium", 0], ["high", 0], ["low", 0], ["xhigh", 1], ["max", 1], ["high-ish", 1], ["highest", 1], ["medium (xhigh)", 1], ["MEDIUM", 1], ["High", 1]])("carries a Seat 1 report signed at %s effort only when allowed", async (effort, exitCode) => {
    const f = fixture();
    f.after.files[0].patch = "@@ -80 +80 @@\n-before\n+after";
    f.comment.body = f.comment.body.replace("Local Claude effort: high", `Local Claude effort: ${effort}`);
    expect((await f.run()).exitCode).toBe(exitCode);
  });

  test("a clean merge carries the original report and states the proof without certifying H", async () => {
    const f = fixture();
    f.after.files[0].patch = "@@ -80 +80 @@\n-before\n+after";
    const result = await f.run();
    expect(result.lines.join("\n")).toContain(`carried from ${certified} to ${head}`);
    expect(result.exitCode).toBe(0);
    const output = result.lines.join("\n");
    expect(output).toContain(`carried from ${certified} to ${head}`);
    expect(output).toContain(`merge commits ${head}`);
    expect(output).toMatch(/2 files/);
    expect(output).toMatch(/disjoint/i);
    expect(output).not.toMatch(new RegExp(`certif(?:ied|ication) at ${head}`, "i"));
    expect(output).toContain("CI");
  });

  const refusals: Array<[string, (f: ReturnType<typeof fixture>) => void, RegExp]> = [
    ["ordinary commit after C", (f) => { f.merge.parents = [{ sha: certified }]; }, /merge commit/],
    ["added parent outside main", (f) => {
      f.merge.parents[1].sha = foreign;
      f.routes.set(`/compare/${foreign}...${main}?per_page=100&page=1`, {
        ...comparison(foreign, main, []), status: "diverged", merge_base_commit: { sha: oldBase },
      });
    }, /reachable from main/],
    ["conflict resolution changes contributed lines", (f) => { f.after.files[0].patch = "@@ -1 +1 @@\n-before\n+changed"; }, /contributed lines/],
    ["file added", (f) => { f.after.files.push(file("new.txt")); }, /file set/],
    ["file removed", (f) => { f.after.files.pop(); }, /file set/],
    ["status changed", (f) => { f.after.files[0].status = "added"; }, /status/],
    ["mode changed", (f) => { f.trees.get(head)!.tree[0].mode = "100755"; }, /file mode changed/],
    ["main touched a PR file", (f) => { f.mainCommit.files = [file(source)]; }, /disjointness/],
    ["missing patch", (f) => { delete (f.after.files[0] as Partial<ReturnType<typeof file>>).patch; }, /patch/],
    ["truncated patch", (f) => { f.after.files[0].patch = "@@ -1,2 +1,2 @@\n-before\n+after"; }, /patch/],
    ["compare API file limit", (f) => { f.after.files = Array.from({ length: 300 }, (_, i) => file(`f${i}`)); }, /300/],
    ["incomplete PR commits", (f) => { f.pr.commits = 251; }, /commit list/],
    ["truncated tree", (f) => { f.trees.get(head)!.truncated = true; }, /tree/],
    ["compare omitted file", (f) => { f.before.files.pop(); f.after.files.pop(); }, /complete|file set/],
    ["invalid signed verdict", (f) => { f.comment.body = report().replace("CERTIFY", "BLOCK"); }, /CERTIFY/],
    ["C not a PR commit", (f) => { f.routes.set("/pulls/7/commits?per_page=100&page=1", [{ sha: head }, { sha: foreign }]); }, /commit of this PR/],
    ["compare API error", (f) => { f.errors.set(`/compare/${main}...${certified}?per_page=100&page=1`, 403); }, /403/],
    ["unexpected compare shape", (f) => { f.routes.set(`/compare/${main}...${certified}?per_page=100&page=1`, {}); }, /compare/],
    ["base outside main", (f) => { f.pr.base.ref = "other"; }, /Main\/base/],
    ["patch cut between hunks", (f) => { f.after.files[0].additions = 2; }, /patch/],
    ["whitespace changed", (f) => { f.after.files[0].patch = "@@ -1 +1 @@\n-before\n+after "; }, /contributed lines/],
    ["main commit file pagination", (f) => { f.mainCommit.files = Array.from({ length: 100 }, (_, i) => file(`f${i}`)); }, /pagination/],
    ["end-of-file newline changed", (f) => { f.after.files[0].patch += "\n\\ No newline at end of file"; }, /contributed lines/],
  ];
  test.each(refusals)("refuses %s and requires exact-head evidence", async (_name, change, reason) => {
    const f = fixture();
    change(f);
    const result = await f.run();
    expect(result.exitCode).toBe(1);
    expect(result.lines.join("\n")).toMatch(reason);
    expect(result.lines.join("\n")).not.toContain("carried from");
  });

  test("an exact-head local report and an exact-head Seat 2 retain today's behavior (nothing carried)", async () => {
    const result = await fixture(true).run();
    expect(result.exitCode).toBe(0);
    expect(result.lines.join("\n")).not.toContain("carried from");
  });

  test("a signed Seat 2 certified at an older PR commit carries, and is refused when its certificate cannot carry", async () => {
    const carried = await fixture().run();
    expect(carried.exitCode).toBe(0);
    const f = fixture();
    f.routes.set("/issues/comments/124", { ...(f.routes.get("/issues/comments/124") as object), body: seat2Report().replace("CERTIFY", "BLOCK") });
    expect((await f.run()).exitCode).toBe(1);
    const g = fixture();
    g.pr.body = body(certified, foreign);
    g.routes.set("/issues/comments/124", { ...(g.routes.get("/issues/comments/124") as object), body: seat2Report(foreign) });
    const refused = await g.run();
    expect(refused.exitCode).toBe(1);
    expect(refused.lines.join("\n")).toContain("Seat 2 must certify the full current PR head SHA");
  });
  test("Seat 2's own carry proof refuses alone: Seat 1 at the exact head, no other check refuses", async () => {
    const f = fixture(true);
    const body = f.pr.body.replace(`Seat 2 SHA: ${head}`, `Seat 2 SHA: ${certified}`);
    f.pr.body = body;
    f.routes.set("/issues/comments/124", { ...(f.routes.get("/issues/comments/124") as object), body: seat2Report(certified) });
    expect((await f.run()).exitCode).toBe(0);
    f.routes.set(`/commits/${main}?per_page=100&page=1`, { sha: main, files: [file(source)] });
    const result = await f.run();
    expect(result.exitCode).toBe(1);
    const problems = result.lines.filter((text) => text.startsWith("- "));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("Seat 2 must certify the full current PR head SHA. Carry refused:");
    expect(problems[0]).toContain("disjointness failed");
  });
  test("a second update merge carries across the entire first-parent path", async () => {
    const f = fixture();
    const middle = addMiddleUpdate(f);
    const result = await f.run();
    expect(result.exitCode).toBe(0);
    expect(result.lines.join("\n")).toContain(`merge commits ${middle}, ${head}`);
    f.routes.set(`/git/commits/${middle}`, { sha: middle, parents: [{ sha: certified }] });
    expect((await f.run()).exitCode).toBe(1);
  });

  test("main commit pagination includes a reverted touch on a later page", async () => {
    const f = fixture();
    const mainShas = Array.from({ length: 101 }, (_, i) => (i + 100).toString(16).padStart(40, "0"));
    mainShas[100] = main;
    f.delta.total_commits = 101;
    f.delta.commits = mainShas.slice(0, 100).map((sha) => ({ sha }));
    f.routes.set(`/compare/${oldBase}...${main}?per_page=100&page=2`, {
      ...f.delta, files: undefined, commits: [{ sha: mainShas[100] }],
    });
    for (const sha of mainShas) f.routes.set(`/commits/${sha}?per_page=100&page=1`, { sha, files: [file("other.txt")] });
    expect((await f.run()).exitCode).toBe(0);
    f.routes.set(`/commits/${mainShas[100]}?per_page=100&page=1`, { sha: mainShas[100], files: [file(source)] });
    const result = await f.run();
    expect(result.exitCode).toBe(1);
    expect(result.lines.join("\n")).toContain("disjointness failed");
  });

  test("PR commit pagination proves membership beyond the first page", async () => {
    const f = fixture();
    const commits = [...Array.from({ length: 99 }, (_, i) => ({ sha: (i + 100).toString(16).padStart(40, "0") })),
      { sha: certified }, { sha: head }].map(withMessage);
    f.pr.commits = commits.length;
    f.routes.set("/pulls/7/commits?per_page=100&page=1", commits.slice(0, 100));
    f.routes.set("/pulls/7/commits?per_page=100&page=2", commits.slice(100));
    expect((await f.run()).exitCode).toBe(0);
    f.routes.set("/pulls/7/commits?per_page=100&page=2", []);
    const result = await f.run();
    expect(result.exitCode).toBe(1);
    expect(result.lines.join("\n")).toContain("commit list is incomplete");
  });

  test("editing the carried report to BLOCK revokes the refresh result on H", async () => {
    const f = fixture();
    expect((await f.run()).exitCode).toBe(0);
    f.comment.body = report().replace("CERTIFY", "BLOCK");
    const writes: Array<Record<string, unknown>> = [];
    f.routes.set("/pulls/7", { ...f.pr, state: "open" });
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      if (init?.method) {
        writes.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return { ok: true, json: async () => ({ id: 100 }) } as Response;
      }
      const path = String(url).replace("https://api.github.com/repos/o/r", "");
      if (!f.routes.has(path)) throw new Error(`Unexpected API request ${path}`);
      return { ok: true, json: async () => f.routes.get(path) } as Response;
    }) as typeof fetch;
    expect(await refresh({ ...env, COMMENT_ID: "123" }, fetchImpl)).toEqual({ refreshed: true, head, conclusion: "failure" });
    expect(writes[0]).toMatchObject({ name: "skill-evidence", head_sha: head });
    expect(writes[1]).toMatchObject({ conclusion: "failure" });
  });
});

describe("getJson path and log hardening (Sonar S7044/S8476/S5145)", () => {
  const ok = async () => new Response("{}", { status: 200 });
  test.each([
    "/repos/aalzriqat/Auto/pulls/7/../../../user",
    "/repos/aalzriqat/Auto/./pulls/7",
    "repos/aalzriqat/Auto/pulls/7",
    "//evil.example/x",
    "/repos/aalzriqat/Auto/pulls/7#frag",
    "/repos/aalzriqat/Auto/pulls/7\nX-Injected: 1",
    "/repos/aalzriqat/Auto/pulls/%2e%2e/user",
  ])("refuses an unsafe API path before any request: %j", async (path) => {
    let called = false;
    const spy = async () => { called = true; return ok(); };
    await expect(getJson(spy as unknown as typeof fetch, "t", path, "aalzriqat/Auto")).rejects.toThrow("Unsafe GitHub API path");
    expect(called).toBe(false);
  });
  test.each([
    `/repos/aalzriqat/Auto/compare/${certified}...${head}?per_page=100&page=1`,
    `/repos/aalzriqat/Auto/git/trees/${head}?recursive=1`,
    "/repos/aalzriqat/Auto/issues/comments/42",
  ])("allows the API paths the check uses: %s", async (path) => {
    await expect(getJson(ok as unknown as typeof fetch, "t", path, "aalzriqat/Auto")).resolves.toEqual({});
  });
  test.each([
    "/user", "/repos/other/repo/pulls/7", "/repos/o/rogue/pulls/7",
    "/repos/o/r-extra/pulls/7", "https://evil.example/repos/o/r/pulls/7",
    ...["..", "%2e%2e", "/", "?", "#", "@", "https://evil.example", "0", "-1", "1.5", "9007199254740992"]
      .map((part) => `/repos/o/r/pulls/${part}`),
    ...["..", "%2e%2e", "/", "?", "#", "@", "https://evil.example", "abc123", "a".repeat(39), "A".repeat(40)]
      .flatMap((part) => [`/repos/o/r/git/commits/${part}`, `/repos/o/r/compare/${certified}...${part}?per_page=100&page=1`]),
    "/repos/o/r/pulls/7?per_page=100&page=1&redirect=evil",
  ])("confines API reads to trusted repository endpoints before fetching: %j", async (path) => {
    let called = false;
    const noFetch = (async () => { called = true; throw new Error("Fetch must not be called"); }) as typeof fetch;
    await expect(getJson(noFetch, "t", path, "o/r")).rejects.toThrow("Unsafe GitHub API path");
    expect(called).toBe(false);
  });
  test.each(["0", "00", "01", "9007199254740992", "..", "%2e%2e", "7/../8", "7?x", "7#x", "7@evil", "https://evil.example"])(
    "refuses malformed PR numbers before any fetch: %s", async (pr) => {
      let called = false;
      const noFetch = (async () => { called = true; throw new Error("Fetch must not be called"); }) as typeof fetch;
      await expect(check({ ...env, PR_NUMBER: pr }, noFetch)).rejects.toThrow(/required|Invalid/);
      expect(called).toBe(false);
    });
  test.each(["../r", "o/..", "%2e%2e/r", "o/r/other", "o/r?x", "o/r#x", "o/r@evil", "https://evil.example/r"])(
    "refuses malformed trusted repositories before any fetch: %s", async (repo) => {
      let called = false;
      const noFetch = (async () => { called = true; throw new Error("Fetch must not be called"); }) as typeof fetch;
      await expect(check({ ...env, REPO: repo }, noFetch)).rejects.toThrow(/required|Invalid|Unsafe/);
      expect(called).toBe(false);
    });
  test("confines accepted requests to GitHub and disables redirects", async () => {
    const fetchImpl = (async (url: URL | RequestInfo, options?: RequestInit) => {
      expect(String(url)).toBe(`https://api.github.com/repos/o/r/git/commits/${head}`);
      expect(options?.redirect).toBe("error");
      return ok();
    }) as typeof fetch;
    await expect(getJson(fetchImpl, "t", `/repos/o/r/git/commits/${head}`, "o/r")).resolves.toEqual({});
  });
  test("strips control characters from a printed line", () => {
    expect(safeLogLine("a\r\nb\u001b[31mc")).toBe("a  b [31mc");
  });
});
