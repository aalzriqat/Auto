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

// A copy of the selector with a broken affectedGraph.mjs: the selector must not even load it with the switch off,
// and with the switch on it must degrade to "no report", never to a failed plan.
describe("shadow code can never change a required plan", () => {
  const SCRIPTS = path.resolve(__dirname, "..");
  const copyOf = (broken: boolean | "spin" | "await" | { child: string } | { throwIn: string }) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "selector-copy-"));
    roots.push(dir);
    fs.mkdirSync(path.join(dir, "scripts", "ci"), { recursive: true });
    fs.copyFileSync(path.join(SCRIPTS, "trustedGit.mjs"), path.join(dir, "scripts", "trustedGit.mjs"));
    for (const name of ["selectUnitTests.mjs", "unitTestSelection.mjs", "affectedPlan.mjs", "affectedSelection.mjs", "affectedGraph.mjs", "affectedShadowChild.mjs"]) {
      fs.copyFileSync(path.join(SCRIPTS, "ci", name), path.join(dir, "scripts", "ci", name));
    }
    const graphFile = path.join(dir, "scripts", "ci", "affectedGraph.mjs");
    if (typeof broken === "object" && "throwIn" in broken) fs.appendFileSync(path.join(dir, "scripts", "ci", broken.throwIn), "\nthrow new Error(\"load-time failure\");\n");
    else if (typeof broken === "object") fs.writeFileSync(path.join(dir, "scripts", "ci", "affectedShadowChild.mjs"), broken.child);
    else if (broken === "spin") fs.appendFileSync(graphFile, "\nwhile (true) {}\n");
    else if (broken === "await") fs.appendFileSync(graphFile, "\nawait new Promise(() => {});\n");
    else if (broken) fs.writeFileSync(path.join(dir, "scripts", "ci", "affectedGraph.mjs"), "export const broken = ;\n");
    return path.join(dir, "scripts", "ci", "selectUnitTests.mjs");
  };
  const runCli = (script: string, cwd: string, variable: string | undefined, extraEnv: Record<string, string> = {}) => {
    const outputFile = path.join(cwd, "gh-output.txt");
    const eventFile = path.join(cwd, "event.json");
    fs.writeFileSync(eventFile, JSON.stringify(payload()));
    fs.rmSync(outputFile, { force: true });
    fs.rmSync(path.join(cwd, "plan.affected.json"), { force: true });
    const env = { ...process.env, GITHUB_OUTPUT: outputFile, GITHUB_EVENT_PATH: eventFile, GITHUB_REPOSITORY: "o/r", GH_TOKEN: "", ...extraEnv } as Record<string, string | undefined>;
    delete env.AUTOFLOW_AFFECTED_UNIT_TESTS;
    if (variable !== undefined) env.AUTOFLOW_AFFECTED_UNIT_TESTS = variable;
    const result = execFileSync(process.execPath, [script, "--event", "pull_request", "--out", "plan.json"], { cwd, env: env as NodeJS.ProcessEnv, encoding: "utf8", timeout: 40_000 });
    const affectedPath = path.join(cwd, "plan.affected.json");
    return { stdout: result, plan: fs.readFileSync(path.join(cwd, "plan.json"), "utf8"), output: fs.readFileSync(outputFile, "utf8"), affectedFile: fs.existsSync(affectedPath) ? fs.readFileSync(affectedPath, "utf8") : null };
  };

  test.each([undefined, "", "off", "garbage"])("a syntax error in affectedGraph.mjs changes nothing with the switch %j", (variable) => {
    const cwd = mergeRepo(CHANGE);
    const healthy = runCli(copyOf(false), cwd, variable);
    const broken = runCli(copyOf(true), cwd, variable);
    expect(broken.plan).toBe(healthy.plan);
    expect(broken.output).toBe(healthy.output);
    expect(broken.stdout).toBe(healthy.stdout);
    expect(broken.affectedFile).toBeNull();
  });

  // The parent awaits no shadow module: it has no dynamic import at all, and its only repo imports are the two origin/main already had.
  test("the parent selectUnitTests.mjs has no dynamic import and statically imports only built-ins, trustedGit and unitTestSelection", () => {
    const source = fs.readFileSync(path.join(path.resolve(__dirname), "selectUnitTests.mjs"), "utf8");
    expect(source.replace(/\/\*[\s\S]*?\*\//g, "")).not.toMatch(/\bimport\s*\(/);
    const specifiers = [...source.matchAll(/^import [^;]*? from "([^"]+)";/gm)].map((m) => m[1]);
    expect(specifiers.filter((s) => !s.startsWith("node:")).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))).toEqual(["../trustedGit.mjs", "./unitTestSelection.mjs"]);
    const selection = fs.readFileSync(path.join(path.resolve(__dirname), "unitTestSelection.mjs"), "utf8");
    expect(selection).not.toMatch(/^import /m);
  });

  // EVERY shadow module this PR added: a load-time error in any of them must change nothing for the planner.
  test.each(["affectedGraph.mjs", "affectedSelection.mjs", "affectedPlan.mjs", "affectedShadowChild.mjs"])("a top-level throw in %s changes nothing, with the switch unset, off or shadow", (file) => {
    const cwd = mergeRepo(CHANGE);
    const off = runCli(copyOf(false), cwd, undefined);
    for (const variable of [undefined, "off", "shadow"]) {
      const broken = runCli(copyOf({ throwIn: file }), cwd, variable);
      expect(broken.affectedFile).toBeNull();
      expect(broken.plan).toBe(off.plan);
      expect(broken.output).toBe(variable === "shadow" ? off.output.replace("affected_switch=off", "affected_switch=shadow") : off.output);
    }
  });

  test("with the switch on, a broken shadow module yields no report and the same required plan", () => {
    const cwd = mergeRepo(CHANGE);
    const off = runCli(copyOf(false), cwd, undefined);
    const broken = runCli(copyOf(true), cwd, "shadow");
    const plan = JSON.parse(broken.plan);
    expect(broken.affectedFile).toBeNull();
    expect(plan).toEqual(JSON.parse(off.plan));
    expect(broken.output).toBe(off.output.replace("affected_switch=off", "affected_switch=shadow"));
    expect(broken.stdout).toContain("::warning title=Affected shadow::skipped");
  });

  test.each(["spin", "await"] as const)("a shadow module that never finishes (%s) changes nothing with the switch off or unset (nothing is spawned)", (kind) => {
    const cwd = mergeRepo(CHANGE);
    for (const variable of [undefined, "off"]) {
      const healthy = runCli(copyOf(false), cwd, variable);
      const hanging = runCli(copyOf(kind), cwd, variable);
      expect(hanging.plan).toBe(healthy.plan);
      expect(hanging.output).toBe(healthy.output);
      expect(hanging.stdout).toBe(healthy.stdout);
    }
  });

  // `while (true) {}` cannot be interrupted by a timer in the same process; only killing the child process can.
  test.each(["spin", "await"] as const)("with the switch on, a shadow module that never finishes (%s) is killed at the timeout: no report, plan written unchanged", (kind) => {
    const cwd = mergeRepo(CHANGE);
    const off = runCli(copyOf(false), cwd, undefined);
    const started = Date.now();
    const hanging = runCli(copyOf(kind), cwd, "shadow", { AUTOFLOW_AFFECTED_CHILD_TIMEOUT_MS: "1500" });
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(hanging.affectedFile).toBeNull();
    expect(JSON.parse(hanging.plan)).toEqual(JSON.parse(off.plan));
    expect(hanging.output).toBe(off.output.replace("affected_switch=off", "affected_switch=shadow"));
    expect(hanging.stdout).toContain("::warning title=Affected shadow::skipped: shadow child");
  });

  // The child is untrusted: it gets an allow-listed environment and its answer is rebuilt from known fields only.
  const GOOD = { switch: "shadow", effective: "shadow", status: "full", reason: "r" };
  const answer = (report: unknown, summary: unknown = "s") => `process.stdout.write(${JSON.stringify(JSON.stringify({ report, summary }))});\n`;
  const nested = `[`.repeat(15_000) + "]".repeat(15_000);
  const rawAnswer = (json: string) => `process.stdout.write(${JSON.stringify(json)});\n`;

  test("the child does not see GITHUB_OUTPUT (or any GITHUB_* variable or token), so it cannot clobber the outputs", () => {
    const cwd = mergeRepo(CHANGE);
    const off = runCli(copyOf(false), cwd, undefined);
    const child = [
      'import { mkdirSync, rmSync } from "node:fs";',
      'const seen = Object.keys(process.env).filter((k) => /^(GITHUB|GH_|AUTOFLOW|NODE_OPTIONS)/.test(k));',
      'if (process.env.GITHUB_OUTPUT) { rmSync(process.env.GITHUB_OUTPUT, { force: true }); mkdirSync(process.env.GITHUB_OUTPUT); }',
      `process.stdout.write(JSON.stringify({ report: { ...${JSON.stringify(GOOD)}, reason: "env:" + seen.join(",") }, summary: "s" }));`,
    ].join("\n");
    const result = runCli(copyOf({ child }), cwd, "shadow");
    expect(result.output).toBe(off.output.replace("affected_switch=off", "affected_switch=shadow"));
    expect(JSON.parse(result.affectedFile ?? "{}").affected.reason).toBe("env:");
  });

  test.each<[string, string]>([
    ["15,000 nested arrays in an unknown field", rawAnswer(`{"report":{"switch":"shadow","effective":"shadow","status":"full","reason":"r","extra":${nested}},"summary":"s"}`)],
    ["15,000 nested arrays as the report itself", rawAnswer(`{"report":${nested},"summary":"s"}`)],
    ["an unknown top-level field", rawAnswer(`{"report":${JSON.stringify(GOOD)},"summary":"s","more":1}`)],
    ["an unknown report field", answer({ ...GOOD, surprise: true })],
    ["a status outside the enum", answer({ ...GOOD, status: "maybe" })],
    ["a total that is a string", answer({ ...GOOD, status: "selected", selected: ["a.test.ts"], total: "5" })],
    ["a negative total", answer({ ...GOOD, status: "selected", selected: ["a.test.ts"], total: -1 })],
    ["a fractional total", answer({ ...GOOD, status: "selected", selected: ["a.test.ts"], total: 1.5 })],
    ["a selection that holds a non-string", answer({ ...GOOD, status: "selected", selected: [1], total: 1 })],
    ["more files than the bound", answer({ ...GOOD, status: "selected", selected: Array.from({ length: 20_001 }, (_, i) => `f${i}`), total: 20_001 })],
    ["a path longer than the bound", answer({ ...GOOD, status: "selected", selected: ["x".repeat(500)], total: 1 })],
    ["a summary longer than the bound", answer(GOOD, "x".repeat(200_001))],
    ["a summary that is not text", answer(GOOD, { a: 1 })],
    ["selected without a selection", answer({ ...GOOD, status: "selected" })],
    ["a report that is an array", rawAnswer(`{"report":[],"summary":"s"}`)],
    ["not JSON at all", "process.stdout.write('{{');\n"],
  ])("a child answering %s gives no report and the required outputs of the switch-off run", (_name, child) => {
    const cwd = mergeRepo(CHANGE);
    const off = runCli(copyOf(false), cwd, undefined);
    const result = runCli(copyOf({ child }), cwd, "shadow");
    expect(result.affectedFile).toBeNull();
    expect(JSON.parse(result.plan)).toEqual(JSON.parse(off.plan));
    expect(result.output).toBe(off.output.replace("affected_switch=off", "affected_switch=shadow"));
    expect(result.stdout).toContain("::warning title=Affected shadow::skipped");
  });

  test("a well-formed answer inside the bounds is accepted and rebuilt from the allowed fields", () => {
    const cwd = mergeRepo(CHANGE);
    const child = answer({ ...GOOD, status: "selected", selected: ["a.test.ts"], total: 3, parts: { static: 1 }, unlistedAmbient: [] }, "## summary\n");
    const plan = JSON.parse(runCli(copyOf({ child }), cwd, "shadow").affectedFile ?? "{}");
    expect(plan.affected).toEqual({ ...GOOD, status: "selected", selected: ["a.test.ts"], total: 3, parts: { static: 1 }, unlistedAmbient: [] });
  });
  test("the time budget turns a slow computation into a full report, not a failure", async () => {
    const { computeAffectedReport } = await import("./affectedPlan.mjs");
    const root = mergeRepo(CHANGE);
    const report = computeAffectedReport({ root, event: "pull_request", payload: payload(), switchValue: "shadow", changed: [{ status: "M", path: "lib/a.ts" }], budgetMs: -1 });
    expect(report).toMatchObject({ status: "full", reason: expect.stringContaining("time budget") });
  });

  test("an unwritable job summary (a directory) cannot stand between the plan and its required outputs", async () => {
    const root = mergeRepo(CHANGE);
    const output = path.join(root, "gh-output.txt");
    const eventFile = path.join(root, "event.json");
    fs.writeFileSync(eventFile, JSON.stringify(payload()));
    const logs: string[] = [];
    const log = console.log;
    console.log = (...args: unknown[]) => void logs.push(args.join(" "));
    try {
      const decision = await main(["--event", "pull_request", "--out", "unit-plan.json"], { GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: root, GITHUB_EVENT_PATH: eventFile, GITHUB_REPOSITORY: "o/r", AUTOFLOW_AFFECTED_UNIT_TESTS: "shadow" }, root);
      expect(decision.mode).toBe("full");
    } finally {
      console.log = log;
    }
    expect(fs.readFileSync(output, "utf8")).toContain("mode=full\n");
    expect(fs.readFileSync(output, "utf8")).toContain("affected_switch=shadow\n");
    expect(logs.join("\n")).toContain("::warning title=Affected shadow::job summary not written");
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
        affectedFile: fs.existsSync(path.join(root, "unit-plan.affected.json")) ? JSON.parse(fs.readFileSync(path.join(root, "unit-plan.affected.json"), "utf8")) : null,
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
    expect(result.affectedFile?.affected.selected).toEqual(["convex/money.test.ts", "lib/a.test.ts"]);
    // The required plan is never rewritten with the report.
    expect("affected" in result.plan).toBe(false);
    expect(result.logs).toContain("affected shadow (shadow): selected, 2 of 3 test files");
  });

  test("unset: switch output is off, no summary, no affected key in the plan file", async () => {
    const result = await exec(mergeRepo(CHANGE), undefined);
    expect(result.output).toContain("affected_switch=off\n");
    expect(result.summary).toBe("");
    expect("affected" in result.plan).toBe(false);
    expect(result.affectedFile).toBeNull();
  });

  test("an unknown value is off", async () => {
    const result = await exec(mergeRepo(CHANGE), "turbo");
    expect(result.output).toContain("affected_switch=off\n");
    expect("affected" in result.plan).toBe(false);
  });
});
