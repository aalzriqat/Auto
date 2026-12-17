/**
 * SCRUM-1149 phase 2(c): the non-required shadow check that compares the
 * failing test files of the full run with the affected selection.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { collectFailures, compareFailures, main, parseFailingTestFiles } from "./shadowMissCheck.mjs";

const ESC = String.fromCharCode(27);

describe("parseFailingTestFiles reads vitest's FAIL lines out of a job log", () => {
  test("a failed test, a failed suite, ANSI colour, a timestamp and a project prefix", () => {
    const log = [
      "2026-12-17T10:00:00.1234567Z  ❯ convex/a.test.ts (3 tests | 1 failed) 20ms",
      `2026-12-17T10:00:01.0000000Z ${ESC}[41m${ESC}[1m FAIL ${ESC}[22m${ESC}[49m convex/payroll.test.ts > payroll > pays${ESC}[0m`,
      "2026-12-17T10:00:02.0000000Z  FAIL  scripts/x/y.test.ts [ scripts/x/y.test.ts ]",
      "2026-12-17T10:00:03.0000000Z  FAIL  |unit| components/Z.test.tsx > renders",
      "2026-12-17T10:00:04.0000000Z  FAIL  convex/payroll.test.ts > payroll > again",
      "2026-12-17T10:00:05.0000000Z  FAIL  app/(dashboard)/[orgId]/approvals/page.test.tsx > shows",
    ].join("\r\n");
    expect(parseFailingTestFiles(log)).toEqual(["app/(dashboard)/[orgId]/approvals/page.test.tsx", "components/Z.test.tsx", "convex/payroll.test.ts", "scripts/x/y.test.ts"]);
  });

  test("passing lines, summaries and the word FAIL without a test file are ignored", () => {
    const log = ["✓ convex/ok.test.ts (4 tests) 10ms", "Test Files  1 failed | 3 passed", "Error: assertion FAIL in helper", "FAIL: something else.ts"].join("\n");
    expect(parseFailingTestFiles(log)).toEqual([]);
  });
});

describe("compareFailures", () => {
  test("a failing file outside the selection is a miss", () => {
    expect(compareFailures({ failing: ["a.test.ts", "b.test.ts"], selected: ["a.test.ts"] })).toEqual({ misses: ["b.test.ts"], covered: ["a.test.ts"] });
  });
  test("no failures, no misses", () => {
    expect(compareFailures({ failing: [], selected: ["a.test.ts"] })).toEqual({ misses: [], covered: [] });
  });
});

type Job = { id: number; name: string; conclusion: string | null };
const slice = (n: number, conclusion: string | null): Job => ({ id: n, name: `unit-and-integration slice ${n}/12`, conclusion });
const api = (jobs: Job[], logs: Record<number, string>) => ({
  getJson: async (p: string) => {
    const page = Number(/[?&]page=(\d+)/.exec(p)?.[1] ?? "1");
    return { jobs: jobs.slice((page - 1) * 100, page * 100) };
  },
  getText: async (p: string) => logs[Number(/jobs\/(\d+)\/logs/.exec(p)?.[1])] ?? "",
});

describe("collectFailures", () => {
  test("reads logs only for failed slices and ignores other jobs", async () => {
    const result = await collectFailures({
      repo: "o/r",
      runId: "1",
      attempt: "1",
      ...api([slice(1, "success"), slice(2, "failure"), { id: 99, name: "lint", conclusion: "failure" }, slice(3, "skipped")], { 2: " FAIL  convex/x.test.ts > t", 99: " FAIL  lint/never.test.ts > t" }),
    });
    expect(result).toEqual({ sliceCount: 3, failedSlices: 1, failing: ["convex/x.test.ts"], unattributed: [] });
  });

  test("a cancelled slice and a failed slice whose log names no test are unattributed, never invented", async () => {
    const result = await collectFailures({ repo: "o/r", runId: "1", attempt: "1", ...api([slice(1, "cancelled"), slice(2, "failure")], { 2: "Error: runner lost" }) });
    expect(result.failing).toEqual([]);
    expect(result.unattributed).toEqual(["unit-and-integration slice 1/12 (cancelled)", "unit-and-integration slice 2/12 (failure)"]);
  });

  // Sonar S2871: the explicit comparator keeps the default (code-unit) order: digits, upper case, `_`, then lower case.
  test("the failing files come back in code-unit order, whatever the log order", async () => {
    const log = [" FAIL  convex/b.test.ts > t", " FAIL  convex/_x.test.ts > t", " FAIL  convex/B.test.ts > t", " FAIL  convex/Z.test.ts > t", " FAIL  convex/a.test.ts > t", " FAIL  convex/9.test.ts > t"].join("\n");
    const expected = ["convex/9.test.ts", "convex/B.test.ts", "convex/Z.test.ts", "convex/_x.test.ts", "convex/a.test.ts", "convex/b.test.ts"];
    expect(parseFailingTestFiles(log)).toEqual(expected);
    const result = await collectFailures({ repo: "o/r", runId: "1", attempt: "1", ...api([slice(1, "failure"), slice(2, "failure")], { 1: log, 2: " FAIL  convex/A.test.ts > t\n FAIL  convex/c.test.ts > t" }) });
    expect(result.failing).toEqual(["convex/9.test.ts", "convex/A.test.ts", "convex/B.test.ts", "convex/Z.test.ts", "convex/_x.test.ts", "convex/a.test.ts", "convex/b.test.ts", "convex/c.test.ts"]);
  });
  test("follows pagination", async () => {
    const jobs: Job[] = Array.from({ length: 130 }, (_, i) => ({ id: i + 1, name: i < 100 ? `other ${i}` : `unit-and-integration slice ${i - 99}/12`, conclusion: "failure" }));
    const logs = Object.fromEntries(jobs.map((j) => [j.id, ` FAIL  convex/job${j.id}.test.ts > t`]));
    const result = await collectFailures({ repo: "o/r", runId: "1", attempt: "1", ...api(jobs, logs) });
    const slices = jobs.filter((j) => j.name.startsWith("unit-and-integration slice"));
    expect(result.sliceCount).toBe(slices.length);
    expect(result.failing).toEqual(slices.map((j) => `convex/job${j.id}.test.ts`).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  });
});

describe("main", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });
  const run = async (affected: unknown, jobs: Job[], logs: Record<number, string>, io: { getJson?: (p: string) => Promise<unknown>; summaryIsDirectory?: boolean } = {}) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shadow-"));
    dirs.push(dir);
    fs.writeFileSync(path.join(dir, "unit-plan.json"), JSON.stringify({ mode: "full", affected }));
    const summary = io.summaryIsDirectory ? dir : path.join(dir, "summary.md");
    const lines: string[] = [];
    const log = console.log;
    console.log = (...args: unknown[]) => void lines.push(args.join(" "));
    try {
      const code = await main(["--plan", "unit-plan.json"], { GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "7", GITHUB_RUN_ATTEMPT: "1", GITHUB_STEP_SUMMARY: summary }, dir, { ...api(jobs, logs), ...(io.getJson ? { getJson: io.getJson as never } : {}) });
      return { code, out: lines.join("\n"), summary: !io.summaryIsDirectory && fs.existsSync(summary) ? fs.readFileSync(summary, "utf8") : "" };
    } finally {
      console.log = log;
    }
  };
  const selected = { status: "selected", reason: "r", selected: ["convex/a.test.ts"], total: 10 };

  test("a failure inside the selection passes", async () => {
    const result = await run(selected, [slice(1, "failure")], { 1: " FAIL  convex/a.test.ts > t" });
    expect(result.code).toBe(0);
    expect(result.summary).toContain("1 inside the selection, 0 outside");
  });

  test("a failure outside the selection is a SELECTION MISS and exits 1", async () => {
    const result = await run(selected, [slice(1, "failure")], { 1: " FAIL  convex/b.test.ts > t" });
    expect(result.code).toBe(1);
    expect(result.out).toContain("::error title=SELECTION MISS::convex/b.test.ts");
    expect(result.summary).toContain("**SELECTION MISS.**");
  });

  test("an API error (a 503 on the jobs list) is NO DATA: exit 0, a warning, never a crash and never a miss", async () => {
    const result = await run(selected, [], {}, { getJson: async () => { throw new Error("GitHub GET repos/o/r/actions/runs/7/attempts/1/jobs answered 503"); } });
    expect(result.code).toBe(0);
    expect(result.summary).toContain("No data: GitHub GET repos/o/r/actions/runs/7/attempts/1/jobs answered 503");
    expect(result.out).toContain("::warning title=Shadow check::no data");
    expect(result.out).not.toContain("SELECTION MISS");
  });

  test("zero slice jobs in the attempt (a retry of other jobs) is NO DATA, not zero misses", async () => {
    const result = await run(selected, [{ id: 5, name: "lint", conclusion: "failure" }], {});
    expect(result.code).toBe(0);
    expect(result.summary).toContain("No data");
    expect(result.summary).toContain("Zero misses is NOT claimed");
    expect(result.summary).not.toContain("0 outside");
  });

  test("an unreadable plan file is NO DATA, not a crash", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shadow-"));
    dirs.push(dir);
    expect(await main(["--plan", "missing.json"], { GITHUB_REPOSITORY: "o/r" }, dir, api([], {}))).toBe(0);
  });

  test("an unwritable job summary does not hide a miss", async () => {
    const result = await run(selected, [slice(1, "failure")], { 1: " FAIL  convex/b.test.ts > t" }, { summaryIsDirectory: true });
    expect(result.code).toBe(1);
    expect(result.out).toContain("::error title=SELECTION MISS::convex/b.test.ts");
    expect(result.out).toContain("::warning title=Shadow check::job summary not written");
  });

  test("a green full run passes", async () => {
    expect((await run(selected, [slice(1, "success")], {})).code).toBe(0);
  });

  test("an unreadable failed slice warns and does not claim a miss", async () => {
    const result = await run(selected, [slice(1, "failure")], { 1: "runner lost" });
    expect(result.code).toBe(0);
    expect(result.out).toContain("::warning title=Shadow check::unit-and-integration slice 1/12 (failure)");
  });

  test.each([
    [{ status: "full", reason: "package.json forces full" }],
    [{ status: "ineligible", reason: "label full-ci" }],
    [undefined],
  ])("no reduced selection (%j) means nothing to compare", async (affected) => {
    const result = await run(affected, [slice(1, "failure")], { 1: " FAIL  convex/b.test.ts > t" });
    expect(result.code).toBe(0);
    expect(result.summary).toContain("Nothing to compare");
  });
});
