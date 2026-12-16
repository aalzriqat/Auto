/**
 * Merge queue readiness (docs/adr/2026-12-16-merge-queue-readiness.md). GitHub starts no workflow for a queued PR unless
 * it lists the merge_group event, and the queue then waits on every required check ("Managing a merge queue"). These
 * tests pin that every required check has a merge_group producer and that the ruleset to apply names exactly those checks.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { decide } from "./ci/selectUnitTests.mjs";
import { resolveBaseRef } from "../quality/guardrails/check.mjs";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8").replace(/\r\n/g, "\n");
const workflow = (name: string) => read(`.github/workflows/${name}`);
const triggers = (text: string) => text.split("\njobs:")[0];

const ruleset = JSON.parse(read("docs/adr/2026-12-16-merge-queue-ruleset.json"));
const statusRule = ruleset.rules.find((rule: { type: string }) => rule.type === "required_status_checks");
const contexts: string[] = statusRule.parameters.required_status_checks.map((c: { context: string }) => c.context);

describe("every workflow that produces a required check also runs on merge_group", () => {
  test.each(["test.yml", "accounting-rehearsal.yml", "skill-evidence.yml", "merge-queue-gates.yml"])("%s", (file) => {
    expect(triggers(workflow(file))).toMatch(/\n {2}merge_group:\n {4}types: \[checks_requested\]\n {4}branches: \[ ?"main" ?\]/);
  });

  test("the required checks are exactly the thirteen of branch protection", () => {
    expect([...contexts].sort()).toEqual([
      "Analyze (javascript-typescript)", "SonarCloud Code Analysis", "convex-backend", "dealer-worker", "dependency-audit",
      "lint", "mobile-and-shared", "production-build", "rehearsal", "secret-scan", "skill-evidence", "type-check",
      "unit-and-integration",
    ]);
  });

  test("each required context is a job name in a merge_group workflow", () => {
    const test_ = workflow("test.yml");
    const names: Record<string, string> = {
      "Analyze (javascript-typescript)": workflow("merge-queue-gates.yml"),
      "SonarCloud Code Analysis": workflow("merge-queue-gates.yml"),
      rehearsal: workflow("accounting-rehearsal.yml"),
      "skill-evidence": workflow("skill-evidence.yml"),
    };
    for (const context of contexts) {
      const source = names[context] ?? test_;
      const named = source.includes(`name: ${context}\n`) || new RegExp(`\\n  ${context}:\\n`).test(source);
      expect(named, context).toBe(true);
    }
  });
});

describe("the queue stand-ins and the judge cannot come from the candidate tree", () => {
  test("skill-evidence checks out main and takes the PR number from the queue branch only on merge_group", () => {
    const text = workflow("skill-evidence.yml");
    expect(text).toMatch(/ref: main\n/);
    expect(text).toMatch(/if: github\.event_name == 'merge_group'\n\s+run: node scripts\/skillEnforcement\/mergeGroupPr\.mjs/);
    expect(text).toContain("PR_NUMBER: ${{ github.event.pull_request.number || env.PR_NUMBER }}");
  });

  test("both stand-in jobs check out main, run the same verifier, and bind the app slug the live check reports", () => {
    const text = workflow("merge-queue-gates.yml");
    expect(text.match(/ref: main\n/g)).toHaveLength(2);
    expect(text.match(/run: node scripts\/ci\/queueExternalCheck\.mjs/g)).toHaveLength(2);
    expect(text).toMatch(/CHECK_NAME: SonarCloud Code Analysis\n\s+CHECK_APP: sonarqubecloud/);
    expect(text).toMatch(/CHECK_NAME: Analyze \(javascript-typescript\)\n\s+CHECK_APP: github-actions/);
    expect(text).not.toMatch(/\n {2}pull_request/);
  });

  test("scenario-runner is untouched: its evidence is bound to the pull_request merge ref", () => {
    expect(triggers(workflow("scenario-runner.yml"))).not.toContain("merge_group");
  });
});

describe("ruleset to apply later", () => {
  test("pins GitHub Actions for every check but the external SonarCloud one, and keeps single-PR squash groups", () => {
    const byContext = new Map(statusRule.parameters.required_status_checks.map((c: { context: string; integration_id?: number }) => [c.context, c.integration_id]));
    for (const context of contexts) {
      expect(byContext.get(context), context).toBe(context === "SonarCloud Code Analysis" ? undefined : 15368);
    }
    expect(statusRule.parameters.strict_required_status_checks_policy).toBe(false);
    const queue = ruleset.rules.find((rule: { type: string }) => rule.type === "merge_queue").parameters;
    expect(queue).toMatchObject({ max_entries_to_merge: 1, max_entries_to_build: 1, merge_method: "SQUASH", grouping_strategy: "ALLGREEN" });
    expect(ruleset.bypass_actors).toEqual([]);
    expect(ruleset.conditions.ref_name.include).toEqual(["refs/heads/main"]);
  });
});

describe("full verification on a merge group", () => {
  test("the unit selector runs the full suite for merge_group", async () => {
    const decision = await decide({ root: process.cwd(), event: "merge_group", repo: "o/r" });
    expect(decision.mode).toBe("full");
  });

  test("the guardrails take their allowance from origin/main on a merge group, never the candidate tree", () => {
    expect(resolveBaseRef({ GITHUB_EVENT_NAME: "merge_group" }, undefined)).toBe("origin/main");
  });
});
