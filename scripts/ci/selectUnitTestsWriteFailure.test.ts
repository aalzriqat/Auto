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

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const appendFileSync = (file: unknown, data: unknown, ...rest: unknown[]) => {
    if (String(file).endsWith("failing-output.txt")) {
      (actual.appendFileSync as (...args: unknown[]) => void)(file, String(data).slice(0, 12));
      throw new Error("ENOSPC: no space left on device");
    }
    return (actual.appendFileSync as (...args: unknown[]) => void)(file, data, ...rest);
  };
  return { ...actual, default: { ...actual, appendFileSync }, appendFileSync };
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
