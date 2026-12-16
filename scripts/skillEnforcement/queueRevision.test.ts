/**
 * The skill-evidence judge reads the PR's CURRENT head, so before success is posted on the merge group the PR's current
 * head must be provably the revision the group was built from. GitHub builds the group commit by merging the PR head
 * onto the group's base; so the group's tree must equal the tree of `git merge-tree --write-tree <base> <pr head>`
 * (git docs: git-merge-tree). A PR head that moved after enqueue yields a different tree and is refused.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { groupBuiltFromPrHead, main } from "./queueRevision.mjs";

let repo = "";
const git = (...args: string[]) =>
  execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();
const commit = (file: string, text: string, message: string) => {
  writeFileSync(path.join(repo, file), text);
  git("add", file);
  git("commit", "-q", "-m", message);
  return git("rev-parse", "HEAD");
};

let base = "";
let prHead = "";
let groupHead = "";
let movedHead = "";
let sameTreeHead = "";

beforeAll(() => {
  repo = mkdtempSync(path.join(tmpdir(), "queue-revision-"));
  git("init", "-q", "-b", "main");
  base = commit("a.txt", "one\n", "base");
  // another file lands on the base after the PR branched: the group's base is this newer commit
  const mainTip = commit("c.txt", "main moved\n", "main moves");
  git("checkout", "-q", "-b", "pr", base);
  prHead = commit("b.txt", "pr change\n", "pr");
  // the group head: a squash of the PR onto the newer base (same tree as the merge of prHead onto mainTip)
  git("checkout", "-q", "-b", "group", mainTip);
  git("merge", "-q", "--squash", "pr");
  git("commit", "-q", "-m", "group squash");
  groupHead = git("rev-parse", "HEAD");
  base = mainTip;
  // the PR head moved after enqueue
  git("checkout", "-q", "pr");
  movedHead = commit("b.txt", "pr change, edited after enqueue\n", "pr moved");
  // an amended PR head with identical content (new sha, same tree) is the same revision for this purpose
  git("checkout", "-q", "-b", "pr-amend", prHead);
  sameTreeHead = git("commit", "-q", "--amend", "-m", "pr, reworded") === "" ? git("rev-parse", "HEAD") : git("rev-parse", "HEAD");
});

afterAll(() => rmSync(repo, { recursive: true, force: true }));

const run = (prHeadSha: string) => groupBuiltFromPrHead({ baseSha: base, prHeadSha, groupHeadSha: groupHead, repo });

describe("groupBuiltFromPrHead", () => {
  test("the PR head that built the group is accepted", () => {
    expect(run(prHead)).toEqual({ ok: true, prHeadSha: prHead });
  });

  test("a PR head that moved after enqueue is refused", () => {
    const result = run(movedHead);
    expect(result.ok).toBe(false);
    expect(result).toMatchObject({ reason: expect.stringMatching(/not the revision/i) });
  });

  test("a reworded head with the same content is the same revision", () => {
    expect(run(sameTreeHead)).toEqual({ ok: true, prHeadSha: sameTreeHead });
  });

  test("a head that conflicts with the base, or an unknown object, is refused", () => {
    expect(run("0".repeat(40)).ok).toBe(false);
    expect(run("not-a-sha").ok).toBe(false);
  });
});

describe("main (env BASE_SHA, HEAD_SHA, PR_HEAD_REF, GITHUB_ENV)", () => {
  const exec = (args: string[]) => git(...args);
  const call = (over: Record<string, string | undefined>) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = main(
      { NODE_ENV: "test", BASE_SHA: base, HEAD_SHA: groupHead, PR_HEAD_REF: "pr-amend", GITHUB_ENV: "env", ...over },
      (_file: unknown, text: unknown) => { out.push(String(text)); }, exec, (line: string) => err.push(line),
    );
    return { code, out, err };
  };

  test("a head that built the group exports PROVEN_PR_HEAD", () => {
    const r = call({ PR_HEAD_REF: "pr-amend" });
    expect(r.code).toBe(0);
    expect(r.out).toEqual([`PROVEN_PR_HEAD=${sameTreeHead}\n`]);
  });

  test("a PR head that moved after enqueue exits 1 with an annotation and exports nothing", () => {
    const r = call({ PR_HEAD_REF: "pr" });
    expect(r.code).toBe(1);
    expect(r.out).toEqual([]);
    expect(r.err[0]).toMatch(/^::error::.*not the revision/);
  });

  test("an unfetched PR head ref exits 1", () => {
    const r = call({ PR_HEAD_REF: "refs/autoflow/missing" });
    expect(r.code).toBe(1);
    expect(r.err).toEqual(["::error::The PR head was not fetched; refusing to pass."]);
  });
});
