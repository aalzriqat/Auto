// @vitest-environment node
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
import { loadRecords, PLAYWRIGHT_REQUIRED_REPORTS, runPrScenarios, selectForPr } from "./prRunner.mjs";

// SCRUM-1057: the synthetic readiness control had no PR-time executor, so records bound to it could never pass when a
// PR edited a spec in their sourceGlobs (PR 1005). The PR workflow now executes it and joins its report as `readiness`.
// Only the Playwright listing subprocess is replaced; the judge, discovery join and verdicts are real.
vi.mock("node:child_process", async importOriginal => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, spawnSync: vi.fn(actual.spawnSync) };
});
const realSpawnSync = createRequire(import.meta.url)("node:child_process").spawnSync as typeof spawnSync;

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const roots: string[] = [];
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });

interface Spec { file: string; title: string; status: string }
const file = "readiness-control.spec.ts";
const title = "SCRUM-926: readiness revisits lazy rows appended after a completed scroll pass";
const readinessSpec: Spec = { file, title, status: "expected" };
const staticSpec: Spec = { file: "static.visual.spec.ts", title: "static screen", status: "expected" };
const configFiles: Record<string, string> = {
  visual: "playwright.visual.config.ts", "opening-visual": "playwright.opening.visual.config.ts", readiness: "playwright.readiness.config.ts",
};

function newProject(): string {
  const root = mkdtempSync(path.join(tmpdir(), "pr-readiness-fixture-"));
  roots.push(root);
  for (const name of [file, staticSpec.file]) writeFileSync(path.join(root, name), "");
  mkdirSync(path.join(root, "regression", "scenarios", "screen"), { recursive: true });
  writeFileSync(path.join(root, "regression", "scenarios", "screen", "readiness.scenario.json"), JSON.stringify({
    id: "readiness", domain: "screen", level: "browser", status: "active", sourceGlobs: ["components/fixture/**"],
    impl: { file, testName: title },
  }));
  return root;
}
const configOf = (root: string, label: string) => ({ version: "1.61.1", configFile: path.join(root, configFiles[label]), rootDir: root,
  argv: [process.execPath, "playwright/cli.js", "test", "--list", "--reporter=json"],
  projects: [{ id: "chromium", name: "chromium", testDir: root, testMatch: ["**/*"], testIgnore: [] as string[] }] });
const specOf = (spec: Spec, tests: object[]) => ({ file: spec.file, title: spec.title, tests });
const reportOf = (root: string, label: string, spec: Spec) => ({ errors: [], config: configOf(root, label), suites: [{ specs: [specOf(spec, [
  { projectId: "chromium", projectName: "chromium", status: spec.status, expectedStatus: "passed", results: [{ status: "passed", retry: 0 }] }])] }] });
const inventoryOf = (root: string, label: string, spec: Spec) => ({ errors: [], stats: { expected: 0, unexpected: 0, flaky: 0, skipped: 1 },
  config: configOf(root, label), suites: [{ specs: [specOf(spec, [{ projectId: "chromium", status: "skipped", results: [] }])] }] });

function judge(root: string, labelled: [string, Spec][]) {
  const inventories = labelled.map(([label, spec]) => inventoryOf(root, label, spec));
  for (const inventory of inventories) if (!existsSync(inventory.config.configFile)) writeFileSync(inventory.config.configFile, "export default {};\n");
  vi.mocked(spawnSync).mockImplementation((command, args, options) => {
    if (Array.isArray(args) && args.includes("--list")) {
      const listed = inventories.find(inventory => inventory.config.configFile === args[args.indexOf("--config") + 1]);
      return { status: listed ? 0 : 1, stdout: JSON.stringify(listed), stderr: "", signal: null, pid: 1, output: [] } as ReturnType<typeof spawnSync>;
    }
    return realSpawnSync(command, args as string[], options as Parameters<typeof spawnSync>[2]);
  });
  try {
    return runPrScenarios({ root, changedFiles: ["components/fixture/Panel.tsx"],
      playwrightReports: labelled.map(([label, spec]) => ({ configName: label, report: reportOf(root, label, spec) })) });
  } finally { vi.mocked(spawnSync).mockImplementation(realSpawnSync); }
}
const complete: [string, Spec][] = [["visual", staticSpec], ["opening-visual", staticSpec], ["readiness", readinessSpec]];

describe("SCRUM-1057 synthetic readiness control at PR time", () => {
  it("is a required PR report and a required full-tier report", () => {
    expect(PLAYWRIGHT_REQUIRED_REPORTS.pr).toContain("readiness");
    expect(PLAYWRIGHT_REQUIRED_REPORTS.full).toContain("readiness");
  });

  it("passes a selected readiness record when the readiness report holds its passing test", () => {
    expect(judge(newProject(), complete)).toMatchObject({ verdict: "PASS", selected: 1, passed: 1, failed: 0, issues: [] });
  });

  it.each([
    ["no readiness report", complete.slice(0, 2)],
    ["a readiness report without the bound test", [...complete.slice(0, 2), ["readiness", { ...staticSpec, title: "another control" }]] as [string, Spec][]],
  ])("refuses BROWSER_REPLAY_NOT_EXECUTED with %s", (_name, labelled) => {
    expect(judge(newProject(), labelled)).toMatchObject({ verdict: "FAIL", passed: 0, failureCodes: { BROWSER_REPLAY_NOT_EXECUTED: 1 } });
  });

  it("refuses a failing readiness test", () => {
    const failing: [string, Spec][] = [...complete.slice(0, 2), ["readiness", { ...readinessSpec, status: "unexpected" }]];
    expect(judge(newProject(), failing)).toMatchObject({ verdict: "FAIL", passed: 0, failureCodes: { TEST_FAILED: 1 } });
  });

  it("fails closed when the test is only present under another label and the readiness report is missing", () => {
    const wrongLabel: [string, Spec][] = [["visual", readinessSpec], ["opening-visual", staticSpec]];
    expect(judge(newProject(), wrongLabel)).toMatchObject({ verdict: "FAIL", passed: 0, failureCodes: { PLAYWRIGHT_REQUIRED_REPORT_MISSING: 1 } });
  });

  // A state check of the committed library, not failing-first evidence: it already held before this change.
  it("state check: both committed readiness records bind the spec, and a PR editing audit-role-access.spec.ts selects them", () => {
    const records = loadRecords(repoRoot).records.filter((record: { id: string }) => record.id.startsWith("audit-readiness-"));
    expect(records.map((record: { id: string }) => record.id).sort()).toEqual(["audit-readiness-retries-delayed-rows", "audit-readiness-scrolls-lazy-figures"]);
    for (const record of records) expect(record.impl.file).toBe("playwright/role-audit/readiness-control.spec.ts");
    expect(selectForPr(records, ["playwright/tests/audit-role-access.spec.ts"]).browserSelected).toHaveLength(2);
  });
});
