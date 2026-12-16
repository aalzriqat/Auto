/**
 * SCRUM-753: the secret-scan range decision, a port of gitleaks-action at ff98106e (src/index.js, src/gitleaks.js).
 * Pure cases use an injected `isCommit`; the last describe runs the real CLI against a real git repository and an
 * event file, the same path CI uses.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { decideScanRange, main } from "./gitleaksScanRange.mjs";

const hex = (c: string) => c.repeat(40);
const [A, B, C, D] = [hex("a"), hex("b"), hex("c"), hex("d")];
const ZERO = hex("0");
const known = (...shas: string[]) => { const set = new Set(shas); return (rev: string) => set.has(rev); };
const everything = known(A, B, C, D, `${A}^`, `${B}^`, `${C}^`, `${D}^`);
const decide = (eventName: string | undefined, event: unknown, isCommit = everything) => decideScanRange({ eventName, event, isCommit });
const scan = (logOpts: string | null) => ({ action: "scan", logOpts });
const commits = (...ids: unknown[]) => ids.map((id) => ({ id }));

describe("pull_request and merge_group", () => {
  const pr = (base: unknown, head: unknown) => ({ pull_request: { base: { sha: base }, head: { sha: head } } });
  it("scan the event's own base..head", () => {
    expect(decide("pull_request", pr(A, C))).toEqual(scan(`--no-merges --first-parent ${A}..${C}`));
    expect(decide("merge_group", { merge_group: { base_sha: A, head_sha: C } })).toEqual(scan(`--no-merges --first-parent ${A}..${C}`));
  });
  it.each([
    ["missing", undefined], ["not hex", "nothex"], ["with a newline", `${A}\n`], ["all zeros", ZERO], ["short", "abc123"], ["not in history", hex("e")], ["a number", 7],
  ])("refuse a base that is %s", (_l, base) => {
    expect(decide("pull_request", pr(base, C)).action).toBe("fail");
    expect(decide("merge_group", { merge_group: { base_sha: base, head_sha: C } }).action).toBe("fail");
  });
  it("refuse an unusable head and a missing payload section", () => {
    expect(decide("pull_request", pr(A, hex("e"))).action).toBe("fail");
    expect(decide("pull_request", {}).action).toBe("fail");
    expect(decide("pull_request", undefined).action).toBe("fail");
  });
});

describe("workflow_dispatch, schedule and unsupported events", () => {
  it.each(["workflow_dispatch", "schedule"])("%s scans all history (src/index.js:176-181)", (e) => {
    expect(decide(e, {})).toEqual(scan(null));
  });
  it.each(["issues", "workflow_run", "", undefined])("refuses the unsupported event %j (src/index.js:43-46)", (e) => {
    expect(decide(e, {}).action).toBe("fail");
  });
});

describe("push with a usable before", () => {
  it("scans before..after", () => {
    expect(decide("push", { before: A, after: C, commits: commits(B, C) })).toEqual(scan(`--no-merges --first-parent ${A}..${C}`));
  });
  it("does not need a payload at all", () => {
    expect(decide("push", { before: A, after: C })).toEqual(scan(`--no-merges --first-parent ${A}..${C}`));
  });
});

describe("push whose before is unusable: the range comes from the payload, as the action built it", () => {
  const unusable = [["missing", undefined], ["all zeros", ZERO], ["not hex", "nothex"], ["not in history", hex("e")]];
  it.each(unusable)("a two-commit push with a %s before scans <first>^..<last>", (_l, before) => {
    expect(decide("push", { before, after: C, commits: commits(B, C) })).toEqual(scan(`--no-merges --first-parent ${B}^..${C}`));
  });
  it.each(unusable)("a one-commit push with a %s before scans exactly that commit with -1", (_l, before) => {
    expect(decide("push", { before, after: C, commits: commits(C) })).toEqual(scan(`-1 ${C}`));
  });
  it("a single root commit (no parent) is scanned with -1", () => {
    const root = known(C);
    expect(decide("push", { before: ZERO, after: C, commits: commits(C) }, root)).toEqual(scan(`-1 ${C}`));
  });
  it("a single merge tip is itself, never an ancestor", () => {
    expect(decide("push", { before: ZERO, after: D, commits: commits(D) })).toEqual(scan(`-1 ${D}`));
  });
  it("a multi-commit push whose first commit is a root fails closed (the action's git error)", () => {
    expect(decide("push", { before: ZERO, after: C, commits: commits(B, C) }, known(B, C)).action).toBe("fail");
  });
  it("an empty payload scans nothing and passes (src/index.js:155-158)", () => {
    expect(decide("push", { before: ZERO, after: C, commits: [] })).toEqual({ action: "skip", reason: "No commits to scan" });
  });
  it.each([["a non-array", "nope"], ["an object", { id: C }], ["null", null], ["missing", undefined]])("a payload commit list that is %s fails closed", (_l, list) => {
    expect(decide("push", { before: ZERO, after: C, commits: list }).action).toBe("fail");
  });
  it.each([
    ["an id that is not hex", [{ id: "nothex" }]],
    ["an id with a trailing newline", [{ id: `${C}\n` }]],
    ["an id with a leading newline", [{ id: `\n${C}` }]],
    ["an upper-case id", [{ id: C.toUpperCase() }]],
    ["a 39-character id", [{ id: C.slice(1) }]],
    ["a missing id", [{}]],
    ["a null entry", [null]],
    ["a bad id in the middle", [{ id: B }, { id: "x" }, { id: C }]],
  ])("a payload with %s fails closed", (_l, list) => {
    expect(decide("push", { before: ZERO, after: C, commits: list }).action).toBe("fail");
  });
  it("newline ids are refused by the pattern itself, not only because git would not find them", () => {
    const lenient = (rev: string) => everything(rev.trim()); // a git that tolerated surrounding whitespace
    for (const id of [`${C}\n`, `\n${C}`, `${C}\r\n`]) {
      expect(decide("push", { before: ZERO, after: C, commits: [{ id }] }, lenient).action).toBe("fail");
      expect(decide("push", { before: ZERO, after: id, commits: commits(C) }, lenient).action).toBe("fail");
      expect(decide("pull_request", { pull_request: { base: { sha: id }, head: { sha: C } } }, lenient).action).toBe("fail");
    }
  });
  it("a payload whose last commit is not the pushed tip fails closed, so the tip is never left unscanned", () => {
    expect(decide("push", { before: ZERO, after: D, commits: commits(B, C) }).action).toBe("fail");
    expect(decide("push", { before: ZERO, after: undefined, commits: commits(B, C) }).action).toBe("fail");
    expect(decide("push", { before: ZERO, after: `${C}\n`, commits: commits(B, C) }).action).toBe("fail");
  });
  it("a tip that does not exist fails closed", () => {
    expect(decide("push", { before: ZERO, after: C, commits: commits(C) }, known()).action).toBe("fail");
  });
  it("a payload first commit that does not exist fails closed", () => {
    expect(decide("push", { before: ZERO, after: C, commits: commits(hex("e"), C) }).action).toBe("fail");
  });
});

describe("main reads the event file", () => {
  const run = (env: Record<string, string | undefined>, file: string | Error) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = main(env, () => { if (file instanceof Error) throw file; return file; }, everything, (s: string) => out.push(s), (s: string) => err.push(s));
    return { code, out, err };
  };
  it("prints the log opts, ALL or SKIP, and exits 0", () => {
    const file = JSON.stringify({ before: A, after: C });
    expect(run({ GITHUB_EVENT_NAME: "push", GITHUB_EVENT_PATH: "e.json" }, file)).toMatchObject({ code: 0, out: [`--log-opts=--no-merges --first-parent ${A}..${C}`] });
    expect(run({ GITHUB_EVENT_NAME: "schedule", GITHUB_EVENT_PATH: "e.json" }, "{}")).toMatchObject({ code: 0, out: ["ALL"] });
    expect(run({ GITHUB_EVENT_NAME: "push", GITHUB_EVENT_PATH: "e.json" }, JSON.stringify({ before: ZERO, after: C, commits: [] })))
      .toMatchObject({ code: 0, out: ["SKIP No commits to scan"] });
  });
  it("exits 1 for a refusal, an unreadable file, bad JSON and no path", () => {
    expect(run({ GITHUB_EVENT_NAME: "push", GITHUB_EVENT_PATH: "e.json" }, JSON.stringify({ before: ZERO, after: C }))).toMatchObject({ code: 1, out: [] });
    expect(run({ GITHUB_EVENT_NAME: "push", GITHUB_EVENT_PATH: "e.json" }, new Error("ENOENT")).code).toBe(1);
    expect(run({ GITHUB_EVENT_NAME: "push", GITHUB_EVENT_PATH: "e.json" }, "{nope").code).toBe(1);
    expect(run({ GITHUB_EVENT_NAME: "push" }, "{}").code).toBe(1);
  });
  it("has no payload size limit: 5,000 commits", () => {
    const list = Array.from({ length: 5000 }, (_v, i) => ({ id: i === 0 ? B : i === 4999 ? C : i.toString(16).padStart(40, "e") }));
    const r = run({ GITHUB_EVENT_NAME: "push", GITHUB_EVENT_PATH: "e.json" }, JSON.stringify({ before: ZERO, after: C, commits: list }));
    expect(r).toMatchObject({ code: 0, out: [`--log-opts=--no-merges --first-parent ${B}^..${C}`] });
  });
});

describe("the real CLI with real git and a real event file", () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "scan-range-"));
  afterAll(() => fs.rmSync(work, { recursive: true, force: true }));
  const git = (...args: string[]) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: work, encoding: "utf8" }).stdout.trim();
  git("init", "-q", ".");
  for (const m of ["root", "two", "three"]) git("commit", "-q", "--allow-empty", "-m", m);
  const [root, two, three] = git("log", "--reverse", "--format=%H").split("\n");
  git("checkout", "-q", "-b", "side", two);
  git("commit", "-q", "--allow-empty", "-m", "side");
  git("checkout", "-q", "-");
  git("merge", "-q", "--no-ff", "side", "-m", "merge");
  const merge = git("rev-parse", "HEAD");
  const cli = path.join(__dirname, "gitleaksScanRange.mjs");
  const runCli = (eventName: string, event: unknown, extraBytes = 0) => {
    const file = path.join(work, "event.json");
    fs.writeFileSync(file, JSON.stringify(event));
    const r = spawnSync(process.execPath, [cli], { cwd: work, encoding: "utf8", env: { ...process.env, GITHUB_EVENT_NAME: eventName, GITHUB_EVENT_PATH: file } });
    return { code: r.status, out: r.stdout.trim(), size: fs.statSync(file).size + extraBytes };
  };

  it("a single root commit pushed on its own is scanned", () => {
    expect(runCli("push", { before: ZERO, after: root, commits: commits(root) })).toMatchObject({ code: 0, out: `--log-opts=-1 ${root}` });
  });
  it("a multi-commit push from a root fails; from a later commit it scans <first>^..<last>", () => {
    expect(runCli("push", { before: ZERO, after: three, commits: commits(root, three) }).code).toBe(1);
    expect(runCli("push", { before: ZERO, after: three, commits: commits(two, three) })).toMatchObject({ code: 0, out: `--log-opts=--no-merges --first-parent ${two}^..${three}` });
  });
  it("a merge tip is scanned as itself", () => {
    expect(runCli("push", { before: ZERO, after: merge, commits: commits(merge) })).toMatchObject({ code: 0, out: `--log-opts=-1 ${merge}` });
  });
  it("the tip must be the last payload commit", () => {
    expect(runCli("push", { before: ZERO, after: merge, commits: commits(two, three) }).code).toBe(1);
  });
  it("a 5,000-commit payload file (over 200 KB, more than a Linux environment variable can hold) is read from disk without a size limit", () => {
    const list = Array.from({ length: 5000 }, (_v, i) => ({ id: i === 0 ? two : i === 4999 ? three : i.toString(16).padStart(40, "e") }));
    const r = runCli("push", { before: ZERO, after: three, commits: list });
    expect(r.size).toBeGreaterThan(200_000);
    expect(r).toMatchObject({ code: 0, out: `--log-opts=--no-merges --first-parent ${two}^..${three}` });
  });
  it("a usable before is checked against real history", () => {
    expect(runCli("push", { before: root, after: three, commits: [] })).toMatchObject({ code: 0, out: `--log-opts=--no-merges --first-parent ${root}..${three}` });
    expect(runCli("pull_request", { pull_request: { base: { sha: root }, head: { sha: hex("e") } } }).code).toBe(1);
  });
});
