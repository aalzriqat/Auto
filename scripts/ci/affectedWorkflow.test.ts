/**
 * SCRUM-1149 phase 2(c): how test.yml wires the AUTOFLOW_AFFECTED_UNIT_TESTS
 * switch. Shadow only: nothing here lets the unit jobs consume a reduced plan,
 * and the shadow check is not something any other job waits for.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { parse as parseYaml } from "yaml";

type Step = { name?: string; if?: string; uses?: string; run?: string; env?: Record<string, string>; with?: Record<string, unknown> };
type Job = { needs?: string | string[]; if?: string; permissions?: Record<string, string>; steps: Step[]; outputs?: Record<string, string>; ["timeout-minutes"]?: number };

const WORKFLOWS = path.resolve(__dirname, "..", "..", ".github", "workflows");
const workflow = parseYaml(fs.readFileSync(path.join(WORKFLOWS, "test.yml"), "utf8")) as { jobs: Record<string, Job> };
const plan = workflow.jobs["unit-plan"];
const check = workflow.jobs["affected-shadow-check"];
const step = (job: Job, name: string) => {
  const found = job.steps.find((s) => s.name === name);
  if (!found) throw new Error(`no step named ${name}`);
  return found;
};

describe("unit-plan reads the switch", () => {
  const select = step(plan, "Select the unit tests to run");

  test("the repository variable reaches the selector through env, never through the shell command", () => {
    expect(select.env?.AUTOFLOW_AFFECTED_UNIT_TESTS).toBe("${{ vars.AUTOFLOW_AFFECTED_UNIT_TESTS }}");
    expect(select.run).not.toContain("vars.");
    expect(select.run).not.toContain("${{");
  });

  test("it exposes the parsed switch as a job output and uploads the plan file as an artifact named unit-plan", () => {
    expect(plan.outputs?.affected_switch).toBe("${{ steps.select.outputs.affected_switch }}");
    const upload = step(plan, "Upload the unit plan");
    // Shadow and on only, and best effort: with the variable unset the step is skipped, and an artifact-service
    // failure can never fail unit-plan (every slice and the required unit-and-integration check wait for it).
    expect(upload.if).toBe("always() && (steps.select.outputs.affected_switch == 'shadow' || steps.select.outputs.affected_switch == 'on')");
    expect((upload as Step & { "continue-on-error"?: boolean })["continue-on-error"]).toBe(true);
    // A stall is cut at 2 minutes (GitHub: steps[*].timeout-minutes kills the step; continue-on-error absorbs it),
    // so it can never reach the job's own timeout, which would cancel unit-plan.
    const minutes = (upload as Step & { "timeout-minutes"?: number })["timeout-minutes"];
    expect(minutes).toBe(2);
    expect(minutes).toBeLessThan(plan["timeout-minutes"] ?? 0);
    expect(upload.uses).toMatch(/^actions\/upload-artifact@[0-9a-f]{40}$/);
    expect(upload.with).toMatchObject({ name: "unit-plan", path: "unit-plan.json\nunit-plan.affected.json\n" });
  });

  test("the shadow work in the selector step is bounded far below the job timeout", async () => {
    const { SHADOW_BUDGET_MS } = await import("./affectedPlan.mjs");
    const { SHADOW_CHILD_TIMEOUT_MS } = await import("./selectUnitTests.mjs");
    const jobMs = (plan["timeout-minutes"] ?? 0) * 60_000;
    // The child process is killed at SHADOW_CHILD_TIMEOUT_MS whatever it is doing, even in a synchronous loop.
    expect(SHADOW_CHILD_TIMEOUT_MS).toBeLessThanOrEqual(60_000);
    expect(SHADOW_BUDGET_MS).toBeGreaterThan(0);
    expect(SHADOW_CHILD_TIMEOUT_MS).toBeLessThan(jobMs / 10);
  });

  test("the job still has no install and no write permission", () => {
    expect(plan.steps.some((s) => /pnpm/.test(`${s.uses ?? ""}${s.run ?? ""}`))).toBe(false);
    expect(plan.permissions).toEqual({ contents: "read", actions: "read" });
  });

  test("the variable is read nowhere else in the repository's workflows", () => {
    const readers = fs.readdirSync(WORKFLOWS).filter((f) => /\.ya?ml$/.test(f) && fs.readFileSync(path.join(WORKFLOWS, f), "utf8").includes("AUTOFLOW_AFFECTED_UNIT_TESTS"));
    expect(readers).toEqual(["test.yml"]);
  });
});

describe("shadow only: the unit jobs cannot consume a reduced plan yet", () => {
  test("slices and the aggregator accept no mode but full and docs-only", () => {
    for (const name of ["unit-and-integration-slice", "unit-and-integration"]) {
      const text = JSON.stringify(workflow.jobs[name].steps);
      expect(text, name).toContain("full|docs-only) ;;");
      expect(text, name).not.toMatch(/affected\)/);
    }
  });
});

describe("affected-shadow-check", () => {
  test("runs only for a same-repository pull request with the switch at shadow or on", () => {
    expect(check.if).toContain("always()");
    expect(check.if).toContain("github.event_name == 'pull_request'");
    expect(check.if).toContain("github.event.pull_request.head.repo.full_name == github.repository");
    expect(check.if).toContain("needs.unit-plan.outputs.affected_switch == 'shadow'");
    expect(check.if).toContain("needs.unit-plan.outputs.affected_switch == 'on'");
    expect(check.if).not.toContain("'off'");
  });

  test("waits for the slices and the plan, reads only", () => {
    expect(check.needs).toEqual(["unit-plan", "unit-and-integration-slice"]);
    expect(check.permissions).toEqual({ contents: "read", actions: "read" });
    expect(check["timeout-minutes"]).toBeLessThanOrEqual(10);
  });

  test("downloads the unit-plan artifact and runs the check script on it", () => {
    expect(step(check, "Download the unit plan").with).toMatchObject({ name: "unit-plan" });
    expect(step(check, "Compare the failing test files with the affected selection").run).toBe("node scripts/ci/shadowMissCheck.mjs --plan unit-plan.affected.json");
  });

  test("is NOT something another job needs, so it can never gate a required check by accident", () => {
    for (const [name, job] of Object.entries(workflow.jobs)) {
      const needs = ([] as string[]).concat(job.needs ?? []);
      expect(needs, name).not.toContain("affected-shadow-check");
    }
  });

  test("has job-level continue-on-error: a failed shadow check must not fail the Tests workflow", () => {
    // GitHub: jobs.<job_id>.continue-on-error "Prevents a workflow run from failing when a job fails". The workflow
    // conclusion gates sonar-pr-report.yml, so without this a miss would stop the required Sonar check from posting.
    expect((check as unknown as Record<string, unknown>)["continue-on-error"]).toBe(true);
    const sonar = fs.readFileSync(path.join(WORKFLOWS, "sonar-pr-report.yml"), "utf8");
    expect(sonar).toContain("github.event.workflow_run.conclusion == 'success'");
  });

  test("the job is only checkout, Node, the plan download and the check", () => {
    expect(check.steps.map((s) => s.name ?? s.uses)).toEqual([
      expect.stringMatching(/^actions\/checkout@/),
      "Use Node.js",
      "Download the unit plan",
      "Compare the failing test files with the affected selection",
      "Check the selection against the real tree",
    ]);
  });
});
