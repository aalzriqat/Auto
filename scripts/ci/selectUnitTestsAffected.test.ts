/**
 * SCRUM-1149 phase 2(c): the AUTOFLOW_AFFECTED_UNIT_TESTS switch in the selector
 * CLI. Off, unset and unknown behave exactly as before; shadow and on attach what
 * the affected run would be but NEVER change the mode (still `full`).
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { decide, main } from "./selectUnitTests.mjs";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const MANIFEST = { version: 1, alwaysRun: [], groups: { lib: { reason: "r", triggers: ["lib/**"], tests: [] } }, tierA: [] };
const SCENARIO = { id: "m", domain: "money", level: "backend", status: "active", impl: { file: "convex/money.test.ts", testName: "t" } };

function mergeRepo(changes: Record<string, string>, { manifest = true }: { manifest?: boolean } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "affected-"));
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
  write("lib/b.ts", "export const b = 1;\n");
  write("lib/b.test.ts", 'import { b } from "./b";\n');
  write("convex/money.test.ts", "export {};\n");
  write("docs/zz-sample-note.md", "plan\n");
  write("regression/scenarios/money/m.scenario.json", JSON.stringify(SCENARIO));
  if (manifest) write("scripts/ci/ambientInputs.json", JSON.stringify(MANIFEST));
  git("add", ".");
  git("commit", "-q", "-m", "base");
  git("checkout", "-q", "-b", "pr");
  for (const [file, text] of Object.entries(changes)) write(file, text);
  git("add", ".");
  git("commit", "-q", "-m", "change");
  git("checkout", "-q", "main");
  write("unrelated-main-change.txt", "x\n");
  git("add", ".");
  git("commit", "-q", "-m", "main moves");
  git("merge", "-q", "--no-ff", "-m", "merge", "pr");
  return root;
}

const payload = (over: Record<string, unknown> = {}) => ({
  pull_request: { head: { repo: { full_name: "o/r", fork: false } }, base: { repo: { full_name: "o/r" } }, labels: [], ...over },
});
const baseCoverage = () => ({ workflow_runs: [], artifacts: [] });
const run = (root: string, over: { event?: string; affectedSwitch?: string; eventPayload?: unknown } = {}) =>
  decide({ root, event: over.event ?? "pull_request", repo: "o/r", gh: baseCoverage, affectedSwitch: over.affectedSwitch, eventPayload: over.eventPayload === undefined ? payload() : over.eventPayload });
const CHANGE = { "lib/a.ts": "export const a = 2;\n" };

describe("off, unset and unknown values are exactly today's behaviour", () => {
  test.each([undefined, "", "off", "OFF", "true", "1", "shadow ,on", "enabled"])("%j adds nothing to the decision", async (value) => {
    const root = mergeRepo(CHANGE);
    const decision = await run(root, { affectedSwitch: value });
    expect(decision).toEqual({ mode: "full", reason: expect.stringContaining("lib/a.ts") });
    expect("affected" in decision).toBe(false);
  });
});

describe("shadow computes the affected set and still returns full", () => {
  test("a library change selects its test and the always-run scenario file", async () => {
    const decision = await run(mergeRepo(CHANGE), { affectedSwitch: "shadow" });
    expect(decision.mode).toBe("full");
    expect(decision.affected).toMatchObject({ switch: "shadow", effective: "shadow", status: "selected", selected: ["convex/money.test.ts", "lib/a.test.ts"], total: 3 });
  });

  test("on behaves as shadow: the mode is still full and effective stays shadow", async () => {
    const decision = await run(mergeRepo(CHANGE), { affectedSwitch: "on" });
    expect(decision.mode).toBe("full");
    expect(decision.affected).toMatchObject({ switch: "on", effective: "shadow", status: "selected" });
  });

  test.each(["push", "merge_group", "schedule", "workflow_dispatch"])("event %s is the full suite and never affected", async (event) => {
    const decision = await run(mergeRepo(CHANGE), { event, affectedSwitch: "shadow" });
    expect(decision.mode).toBe("full");
    expect(decision.affected).toMatchObject({ status: "ineligible" });
    expect(decision.affected?.selected).toBeUndefined();
  });

  test("a fork pull request and the full-ci label are never affected", async () => {
    const fork = await run(mergeRepo(CHANGE), { affectedSwitch: "shadow", eventPayload: payload({ head: { repo: { full_name: "x/r", fork: true } } }) });
    expect(fork.affected).toMatchObject({ status: "ineligible", reason: "pull request from a fork" });
    const labelled = await run(mergeRepo(CHANGE), { affectedSwitch: "shadow", eventPayload: payload({ labels: [{ name: "full-ci" }] }) });
    expect(labelled.affected).toMatchObject({ status: "ineligible", reason: "label full-ci" });
  });

  test("a missing event payload is never affected", async () => {
    const decision = await run(mergeRepo(CHANGE), { affectedSwitch: "shadow", eventPayload: null });
    expect(decision.affected).toMatchObject({ status: "ineligible" });
  });

  test("a path that forces full is reported as full, with the reason", async () => {
    const decision = await run(mergeRepo({ "package.json": "{}\n" }), { affectedSwitch: "shadow" });
    expect(decision.affected).toMatchObject({ status: "full", reason: "package.json is a path that always runs the full suite" });
  });

  test("a missing manifest is reported as full, never a crash", async () => {
    const decision = await run(mergeRepo(CHANGE, { manifest: false }), { affectedSwitch: "shadow" });
    expect(decision.mode).toBe("full");
    expect(decision.affected).toMatchObject({ status: "full", reason: expect.stringContaining("affected selection failed") });
  });

  test("a docs-only change keeps its docs-only mode and gets no affected section", async () => {
    const decision = await decide({
      root: mergeRepo({ "docs/zz-sample-note.md": "changed\n" }),
      event: "pull_request",
      repo: "o/r",
      affectedSwitch: "shadow",
      eventPayload: payload(),
      gh: ([url]: string[]) =>
        url.includes("/artifacts")
          ? { artifacts: [{ name: "coverage-report", expired: false }] }
          : { workflow_runs: [{ id: 5, head_sha: /head_sha=([0-9a-f]{40})/.exec(url)?.[1] ?? "", head_branch: "main", conclusion: "success" }] },
    });
    expect(decision.mode).toBe("docs-only");
    expect("affected" in decision).toBe(false);
  });
});

describe("main writes the outputs the workflow reads", () => {
  const exec = async (root: string, variable: string | undefined) => {
    const out = path.join(root, "gh-output.txt");
    const summary = path.join(root, "gh-summary.md");
    const eventFile = path.join(root, "event.json");
    fs.writeFileSync(eventFile, JSON.stringify(payload()));
    const logs: string[] = [];
    const log = console.log;
    console.log = (...args: unknown[]) => void logs.push(args.join(" "));
    try {
      const decision = await main(["--event", "pull_request", "--out", "unit-plan.json"], { GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: summary, GITHUB_EVENT_PATH: eventFile, GITHUB_REPOSITORY: "o/r", AUTOFLOW_AFFECTED_UNIT_TESTS: variable }, root);
      return {
        decision,
        output: fs.existsSync(out) ? fs.readFileSync(out, "utf8") : "",
        summary: fs.existsSync(summary) ? fs.readFileSync(summary, "utf8") : "",
        plan: JSON.parse(fs.readFileSync(path.join(root, "unit-plan.json"), "utf8")),
        logs: logs.join("\n"),
      };
    } finally {
      console.log = log;
    }
  };

  test("shadow: output switch, job summary and the unit-plan file carry the affected set", async () => {
    const result = await exec(mergeRepo(CHANGE), "shadow");
    expect(result.output).toContain("mode=full\n");
    expect(result.output).toContain("affected_switch=shadow\n");
    expect(result.summary).toContain("Would run **2 of 3** test files");
    expect(result.plan.affected.selected).toEqual(["convex/money.test.ts", "lib/a.test.ts"]);
    expect(result.logs).toContain("affected shadow (shadow): selected, 2 of 3 test files");
  });

  test("unset: switch output is off, no summary, no affected key in the plan file", async () => {
    const result = await exec(mergeRepo(CHANGE), undefined);
    expect(result.output).toContain("affected_switch=off\n");
    expect(result.summary).toBe("");
    expect("affected" in result.plan).toBe(false);
  });

  test("an unknown value is off", async () => {
    const result = await exec(mergeRepo(CHANGE), "turbo");
    expect(result.output).toContain("affected_switch=off\n");
    expect("affected" in result.plan).toBe(false);
  });
});
