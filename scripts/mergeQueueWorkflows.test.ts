/**
 * Merge queue readiness (docs/adr/2026-12-16-merge-queue-readiness.md). GitHub starts no workflow for a queued PR unless
 * it lists the merge_group event, and the queue then waits on every required check ("Managing a merge queue"). These
 * tests pin that every required check has a producer on the queue's commit that the candidate tree cannot replace,
 * and that the ruleset to apply names exactly those checks and pins every producer.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { decide } from "./ci/selectUnitTests.mjs";
import { resolveBaseRef } from "../quality/guardrails/check.mjs";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8").replace(/\r\n/g, "\n");
const workflow = (name: string) => read(`.github/workflows/${name}`);
const triggers = (text: string) => text.slice(text.indexOf("\non:"), text.indexOf("\njobs:"));
const MERGE_GROUP = /\n {2}merge_group:\n {4}types: \[checks_requested\]\n {4}branches: \[ ?"main" ?\]/;

const ruleset = JSON.parse(read("docs/adr/2026-12-16-merge-queue-ruleset.json"));
const statusRule = ruleset.rules.find((rule: { type: string }) => rule.type === "required_status_checks");
const checks: { context: string; integration_id?: number }[] = statusRule.parameters.required_status_checks;
const contexts = checks.map((c) => c.context);

describe("workflows that produce required checks run on merge_group", () => {
  test.each(["test.yml", "accounting-rehearsal.yml", "codeql.yml"])("%s", (file) => {
    expect(triggers(workflow(file))).toMatch(MERGE_GROUP);
  });

  test("the required checks are exactly the thirteen of branch protection", () => {
    expect([...contexts].sort()).toEqual([
      "Analyze (javascript-typescript)", "SonarCloud Code Analysis", "convex-backend", "dealer-worker", "dependency-audit",
      "lint", "mobile-and-shared", "production-build", "rehearsal", "secret-scan", "skill-evidence", "type-check",
      "unit-and-integration",
    ]);
  });

  test("CodeQL: an advanced workflow reports the real check on the queue commit (default setup has no merge_group)", () => {
    const text = workflow("codeql.yml");
    expect(text).toContain("name: Analyze (${{ matrix.language }})");
    expect(text).toMatch(/language: \[[^\]]*javascript-typescript[^\]]*\]/);
    expect(text).toMatch(/security-events: write/);
    // the live default setup runs the security-extended suite; the replacement must not downgrade it
    expect(text).toMatch(/uses: github\/codeql-action\/init@[0-9a-f]{40} # v3\n\s+with:\n\s+languages: \$\{\{ matrix\.language \}\}\n\s+build-mode: none\n\s+queries: security-extended\n/);
    expect(triggers(text)).toMatch(/\n {2}push:\n/);
    expect(triggers(text)).toMatch(/\n {2}pull_request:\n/);
  });
});

describe("the queue producers cannot be supplied by the candidate tree", () => {
  test("skill-evidence.yml stays pull_request_target only: a merge_group run would execute the PR's own YAML", () => {
    expect(triggers(workflow("skill-evidence.yml"))).not.toContain("merge_group");
  });

  test("the queue's skill-evidence is a workflow_run of main's YAML, posted via the Checks API from main's scripts", () => {
    const text = workflow("skill-evidence-queue.yml");
    expect(triggers(text)).toMatch(/workflow_run:\n {4}workflows: \["Tests"\]\n {4}types: \[requested\]/);
    expect(triggers(text)).not.toMatch(/pull_request|merge_group|push:/);
    expect(text).toContain("github.event.workflow_run.event == 'merge_group'");
    expect(text).toContain("github.event.workflow_run.head_repository.full_name == github.repository");
    expect(text).toContain("ref: ${{ github.workflow_sha }}");
    expect(text).toMatch(/checks: write/);
    expect(text).toContain("github.event.workflow_run.path == '.github/workflows/test.yml'");
    // success needs the revision proof as well as the judge: a PR head that moved after enqueue posts failure
    expect(text).toContain("node scripts/skillEnforcement/queueRevision.mjs");
    expect(text).toMatch(/id: revision\n\s+continue-on-error: true/);
    // merge-base needs history: a full checkout (actions/checkout: fetch-depth 0 fetches all history), and a fetch that must succeed
    expect(text).toMatch(/fetch-depth: 0\n/);
    // the judge reads the same head that was proven
    expect(text).toContain("EXPECTED_HEAD_SHA: ${{ env.PROVEN_PR_HEAD }}");
    expect(text).toContain("steps.objects.outcome == 'success' && steps.queued.outcome == 'success' && steps.revision.outcome == 'success' && steps.judge.outcome == 'success'");
    expect(text).toContain("node scripts/skillEnforcement/mergeGroupPr.mjs");
    expect(text).toContain("node scripts/skillEnforcement/checkPrSkillEvidence.mjs");
    expect(text).toMatch(/CHECK_NAME: skill-evidence\n/);
    expect(text).toContain("HEAD_SHA: ${{ github.event.workflow_run.head_sha }}");
    expect(text).toContain("continue-on-error: true");
    // the job itself must not be called skill-evidence: it would add a second check of that name
    expect(text).not.toMatch(/\n {4}name: skill-evidence\n/);
  });

  test("Sonar: a trusted workflow_run scans the exact queue commit as a pull request analysis and Sonar posts its own check", () => {
    const text = workflow("sonar-merge-queue.yml");
    expect(triggers(text)).toMatch(/workflow_run:\n {4}workflows: \["Tests"\]\n {4}types: \[completed\]/);
    expect(triggers(text)).not.toMatch(/pull_request|merge_group|push:/);
    expect(text).toContain("github.event.workflow_run.event == 'merge_group'");
    expect(text).toContain("github.event.workflow_run.conclusion == 'success'");
    expect(text).toContain("github.event.workflow_run.path == '.github/workflows/test.yml'");
    expect(text).toContain("github.event.workflow_run.head_repository.full_name == github.repository");
    expect(text).toContain("ref: ${{ github.workflow_sha }}");
    expect(text).toContain("-Dsonar.pullrequest.key=${{ env.PR_NUMBER }}");
    expect(text).toContain("-Dsonar.pullrequest.branch=${{ github.event.workflow_run.head_branch }}");
    expect(text).toContain("-Dsonar.pullrequest.base=main");
    expect(text).toContain("-Dsonar.scm.revision=${{ github.event.workflow_run.head_sha }}");
    expect(text).toContain("node trusted/scripts/validateLcovSources.cjs");
    expect(text).toContain("node trusted/scripts/skillEnforcement/mergeGroupPr.mjs");
    // the candidate is data only: never installed or executed
    expect(text).not.toMatch(/pnpm install|npm (ci|install)|run: .*candidate\/scripts/);
    // no status or check is forged for Sonar
    expect(text).not.toMatch(/statuses\/|check-runs/);
  });

  test("no Actions job stands in for an external check, and the compare-based verifier is gone", () => {
    expect(existsSync(resolve(process.cwd(), ".github/workflows/merge-queue-gates.yml"))).toBe(false);
    expect(existsSync(resolve(process.cwd(), "scripts/ci/queueExternalCheck.mjs"))).toBe(false);
  });

  test("scenario-runner is untouched: its evidence is bound to the pull_request merge ref", () => {
    expect(triggers(workflow("scenario-runner.yml"))).not.toContain("merge_group");
  });
});

describe("ruleset to apply later", () => {
  test("pins every producer: GitHub Actions 15368 for twelve checks, SonarQube Cloud 12526 for Sonar", () => {
    for (const c of checks) {
      expect(c.integration_id, c.context).toBe(c.context === "SonarCloud Code Analysis" ? 12526 : 15368);
    }
  });

  test("keeps single-PR squash groups, no strict policy, no bypass actors", () => {
    expect(statusRule.parameters.strict_required_status_checks_policy).toBe(false);
    const queue = ruleset.rules.find((rule: { type: string }) => rule.type === "merge_queue").parameters;
    expect(queue).toMatchObject({ max_entries_to_merge: 1, max_entries_to_build: 1, merge_method: "SQUASH", grouping_strategy: "ALLGREEN" });
    expect(ruleset.bypass_actors).toEqual([]);
    expect(ruleset.conditions.ref_name.include).toEqual(["refs/heads/main"]);
  });
});

describe("full verification on a merge group", () => {
  test("the unit selector runs the full suite for merge_group", async () => {
    expect((await decide({ root: process.cwd(), event: "merge_group", repo: "o/r" })).mode).toBe("full");
  });

  test("the guardrails take their allowance from origin/main on a merge group, never the candidate tree", () => {
    expect(resolveBaseRef({ GITHUB_EVENT_NAME: "merge_group" }, undefined)).toBe("origin/main");
  });
});

describe("the Sonar project comes from the trusted properties file", () => {
  test("the queue scan passes no projectKey or organization override", () => {
    const text = read(".github/workflows/sonar-merge-queue.yml");
    expect(text).toContain("cp trusted/sonar-project.properties candidate/sonar-project.properties");
    expect(text).not.toMatch(/-Dsonar\.(projectKey|organization)\b/);
  });
  test("no Sonar workflow overrides them", () => {
    const dir = resolve(process.cwd(), ".github/workflows");
    const offenders = readdirSync(dir).filter((f) => /^sonar-.*\.yml$/.test(f) &&
      /-Dsonar\.(projectKey|organization)\b/.test(readFileSync(resolve(dir, f), "utf8")));
    expect(offenders).toEqual([]);
  });
});
describe("the Sonar queue poll refuses a status it does not know", () => {
  test("the case over the task status keeps polling on in-flight states and fails loudly on anything else", () => {
    const text = read(".github/workflows/sonar-merge-queue.yml").replace(/\r\n/g, "\n");
    expect(text).toContain('PENDING | IN_PROGRESS) ;;');
    expect(text).not.toContain('| "") ;;');
    expect(text).toMatch(/\*\) echo "::error::Sonar analysis task \$ce_task_id reported an unexpected status\."; exit 1 ;;/);
  });
});
