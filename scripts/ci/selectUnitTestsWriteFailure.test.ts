/**
 * SCRUM-1149 phase 2(c): a failure to write the REQUIRED plan or outputs is never swallowed, whatever the switch.
 * origin/main lets an appendFileSync error escape main (exit 1); so does this branch for unset, off, shadow and on.
 * Fixture repository in a temp dir only; fs is wrapped so an append to the outputs file writes part of the block and throws.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";

// `afterRequired`: the plan write and the first append (the required outputs) succeed, EVERY later write throws ENOSPC.
const state = vi.hoisted(() => ({ afterRequired: false, planWrites: 0, appends: 0 }));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const real = actual.appendFileSync as (...args: unknown[]) => void;
  const realWrite = actual.writeFileSync as (...args: unknown[]) => void;
  const enospc = () => new Error("ENOSPC: no space left on device");
  const appendFileSync = (file: unknown, data: unknown, ...rest: unknown[]) => {
    if (String(file).endsWith("failing-output.txt")) {
      real(file, String(data).slice(0, 12));
      throw enospc();
    }
    if (state.afterRequired && ++state.appends > 1) throw enospc();
    return real(file, data, ...rest);
  };
  const writeFileSync = (file: unknown, data: unknown, ...rest: unknown[]) => {
    if (state.afterRequired && String(file).includes("plan") && ++state.planWrites > 1) throw enospc();
    if (state.afterRequired && state.planWrites >= 1 && !String(file).includes("plan")) throw enospc();
    return realWrite(file, data, ...rest);
  };
  return { ...actual, default: { ...actual, appendFileSync, writeFileSync }, appendFileSync, writeFileSync };
});

const { main } = await import("./selectUnitTests.mjs");

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function mergeRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "write-failure-"));
  roots.push(root);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args], { cwd: root, encoding: "utf8" });
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };
  git("init", "-q", "-b", "main");
  write("vitest.config.ts", "export default {};\n");
  write("lib/a.ts", "export const a = 1;\n");
  write("lib/a.test.ts", 'import { a } from "./a";\n');
  write("regression/scenarios/money/m.scenario.json", JSON.stringify({ id: "m", domain: "money", level: "backend", status: "active", impl: { file: "lib/a.test.ts", testName: "t" } }));
  write("scripts/ci/ambientInputs.json", JSON.stringify({ version: 1, alwaysRun: [], groups: {}, tierA: [] }));
  git("add", ".");
  git("commit", "-q", "-m", "base");
  git("checkout", "-q", "-b", "pr");
  write("lib/a.ts", "export const a = 2;\n");
  git("add", ".");
  git("commit", "-q", "-m", "change");
  git("checkout", "-q", "main");
  write("other.txt", "x\n");
  git("add", ".");
  git("commit", "-q", "-m", "main moves");
  git("merge", "-q", "--no-ff", "-m", "merge", "pr");
  return root;
}

describe("a failed write of the required outputs exits non-zero for every switch value", () => {
  test.each([undefined, "", "off", "shadow", "on"])("the switch %j", async (variable) => {
    const root = mergeRepo();
    const eventFile = path.join(root, "event.json");
    fs.writeFileSync(eventFile, JSON.stringify({ pull_request: { head: { repo: { full_name: "o/r", fork: false } }, base: { repo: { full_name: "o/r" } }, labels: [] } }));
    const output = path.join(root, "failing-output.txt");
    const log = console.log;
    console.log = () => undefined;
    try {
      await expect(
        main(["--event", "pull_request", "--out", "plan.json"], { GITHUB_OUTPUT: output, GITHUB_EVENT_PATH: eventFile, GITHUB_REPOSITORY: "o/r", GH_TOKEN: "", AUTOFLOW_AFFECTED_UNIT_TESTS: variable }, root),
      ).rejects.toThrow("ENOSPC");
    } finally {
      console.log = log;
    }
    // One partial block at most: the failure is never followed by a second append.
    expect(fs.readFileSync(output, "utf8").split("mode=").length - 1).toBe(1);
  });
});

describe("everything after the required outputs is best effort", () => {
  const run = async (variable: string | undefined) => {
    state.afterRequired = true;
    state.planWrites = 0;
    state.appends = 0;
    const root = mergeRepo();
    const eventFile = path.join(root, "event.json");
    fs.writeFileSync(eventFile, JSON.stringify({ pull_request: { head: { repo: { full_name: "o/r", fork: false } }, base: { repo: { full_name: "o/r" } }, labels: [] } }));
    const output = path.join(root, "gh-output.txt");
    const summary = path.join(root, "gh-summary.md");
    const log = console.log;
    const logs: string[] = [];
    console.log = (...args: unknown[]) => void logs.push(args.join(" "));
    try {
      await main(["--event", "pull_request", "--out", "plan.json"], { GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, GITHUB_EVENT_PATH: eventFile, GITHUB_REPOSITORY: "o/r", GH_TOKEN: "", AUTOFLOW_AFFECTED_UNIT_TESTS: variable }, root);
    } finally {
      console.log = log;
      state.afterRequired = false;
    }
    return { plan: fs.readFileSync(path.join(root, "plan.json"), "utf8"), output: fs.readFileSync(output, "utf8"), logs: logs.join("\n"), affectedExists: fs.existsSync(path.join(root, "plan.affected.json")) };
  };

  test("ENOSPC on every write after the required ones: exit 0, the same plan and outputs for every switch value", async () => {
    const off = await run(undefined);
    for (const variable of ["", "off", "shadow", "on"]) {
      const result = await run(variable);
      expect(JSON.parse(result.plan)).toEqual(JSON.parse(off.plan));
      expect(result.output.replace(/affected_switch=\w+/, "affected_switch=off")).toBe(off.output);
      expect(result.plan).not.toContain("affected");
    }
    const shadow = await run("shadow");
    expect(shadow.affectedExists).toBe(false);
    expect(shadow.logs).toContain("::warning title=Affected shadow::report file not written");
  }, 60_000);
});