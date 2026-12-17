import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { secretReferences } from "./workflowSecretReferences";

type Workflow = {
  on?: Record<string, unknown> | string | string[];
};

const workflowsDir = path.resolve(process.cwd(), ".github/workflows");

function directPullRequestWorkflows(): Array<{ path: string; source: string }> {
  return readdirSync(workflowsDir)
    .filter((name) => /\.ya?ml$/.test(name))
    .map((name) => {
      const workflowPath = path.join(workflowsDir, name);
      return {
        path: ".github/workflows/" + name,
        source: readFileSync(workflowPath, "utf8"),
      };
    })
    .filter(({ source }) => {
      const parsed = parseYaml(source) as Workflow;
      return (
        parsed.on !== null &&
        typeof parsed.on === "object" &&
        !Array.isArray(parsed.on) &&
        Object.prototype.hasOwnProperty.call(parsed.on, "pull_request")
      );
    });
}

describe("pull-request workflow secret boundary", () => {
  it("forbids repository secret references from every direct pull_request workflow", () => {
    const direct = directPullRequestWorkflows();
    expect(direct.length).toBeGreaterThan(0);

    for (const workflow of direct) {
      // Every spelling of a secret access, not just `${{ secrets.` (Sol R4 on PR #341).
      const found = secretReferences(parseYaml(workflow.source));
      expect(
        found,
        workflow.path + " must be secretless because same-repository PR code controls this workflow revision.",
      ).toEqual({ names: [], dynamic: false, inherits: false });
    }
  });

  it("recognises every spelling of a secret access that the old text check missed (Sol R4 on PR #341)", () => {
    for (const expression of [
      "${{ secrets.X }}",
      "${{ secrets['X'] }}",
      "${{ format('{0}', secrets.X) }}",
      "${{ toJSON(secrets) }}",
      "${{ Secrets.x }}",
      "${{ format('a}}b', secrets.X) }}",
      "${{ contains('}}', secrets['X']) }}",
    ]) {
      const found = secretReferences({ jobs: { j: { steps: [{ env: { K: expression } }] } } });
      expect(found.names.length > 0 || found.dynamic, expression).toBe(true);
    }
    expect(secretReferences({ jobs: { j: { uses: "o/r/.github/workflows/x.yml@v1", secrets: "inherit" } } }).inherits).toBe(true);
    // Control: github.token is not the secrets context.
    expect(secretReferences({ env: { T: "${{ github.token }}" } })).toEqual({ names: [], dynamic: false, inherits: false });
  });

  it("does not retain obsolete PR-specific privileged bootstrap workflows", () => {
    expect(readdirSync(workflowsDir)).not.toContain("sonar-bootstrap-325.yml");
  });

  it("keeps privileged PR follow-up workflows on workflow_run rather than pull_request", () => {
    for (const name of [
      "browser-attack-swarm.yml",
      "sonar-pr-report.yml",
      "trusted-accounting-rehearsal.yml",
    ]) {
      const source = readFileSync(path.join(workflowsDir, name), "utf8");
      const parsed = parseYaml(source) as Workflow;
      expect(parsed.on).toMatchObject({ workflow_run: expect.any(Object) });
      expect(parsed.on).not.toHaveProperty("pull_request");
    }
  });

  it("keeps expensive Tests runs single-flight per PR or ref", () => {
    const tests = readFileSync(path.join(workflowsDir, "test.yml"), "utf8");
    // SCRUM-1149: only a pull request is superseded; a push to main and a merge
    // group run in their own run_id group, so none is cancelled or replaced.
    expect(tests).toContain(
      "group: tests-${{ github.event.pull_request.number || github.run_id }}",
    );
    expect(tests).toContain("cancel-in-progress: ${{ github.event_name == 'pull_request' }}");
  });

  it("cancels superseded runs for pull requests only, never for push or dispatch", () => {
    // A shared group still replaces a pending run even with cancel-in-progress
    // false, so every non-PR run must fall back to its own run_id group.
    const prOnly =
      "${{ github.event_name == 'pull_request' || github.event_name == 'pull_request_target' }}";
    const concurrencyOf = (name: string) =>
      (parseYaml(readFileSync(path.join(workflowsDir, name), "utf8")) as { concurrency?: unknown })
        .concurrency;
    for (const prefix of ["invariant-governance", "security"]) {
      expect(concurrencyOf(prefix + ".yml"), prefix).toEqual({
        group: prefix + "-${{ github.event.pull_request.number || github.run_id }}",
        "cancel-in-progress": prOnly,
      });
    }

    // skill-evidence is required, so a run for an older head (a re-run or a
    // late event) must never share a group with the newest head's run.
    expect(concurrencyOf("skill-evidence.yml")).toEqual({
      group:
        "skill-evidence-${{ github.event.pull_request.number && format('{0}-{1}', github.event.pull_request.number, github.event.pull_request.head.sha) || github.run_id }}",
      "cancel-in-progress": prOnly,
    });

    // workflow_run always carries github.ref = main, so a ref key would merge
    // PRs. Only a run that passes the job `if` may join a PR group (a skipped
    // run there could cancel a live one), and the head SHA keeps an older
    // head's event from cancelling the newer head's analysis.
    expect(concurrencyOf("jev-shadow-impact.yml")).toEqual({
      group: [
        "jev-shadow-impact-${{",
        "  github.event.workflow_run.event == 'pull_request' &&",
        "  github.event.workflow_run.conclusion == 'success' &&",
        "  github.event.workflow_run.head_repository.full_name == github.repository &&",
        "  github.event.workflow_run.pull_requests[0].number &&",
        "  format('pr-{0}-{1}', github.event.workflow_run.pull_requests[0].number, github.event.workflow_run.head_sha) ||",
        "  format('run-{0}', github.run_id)",
        "}}",
      ].join("\n"),
      "cancel-in-progress": true,
    });
  });

  it("keeps direct PR security and accounting lanes free of privileged runtime credentials", () => {
    const security = readFileSync(path.join(workflowsDir, "security.yml"), "utf8");
    expect(security).toContain("ci-security-placeholder.convex.cloud");
    expect(security).not.toContain("CLERK_SECRET_KEY");
    expect(security).not.toContain("NEXT_PUBLIC_CONVEX_URL: ${{ secrets.");
    expect(
      security.match(
        /curl --silent --fail http:\/\/localhost:3000\/api\/health/g,
      )?.length,
    ).toBe(2);
    expect(security).not.toMatch(
      /curl --silent --fail http:\/\/localhost:3000\s/,
    );

    const accounting = readFileSync(
      path.join(workflowsDir, "accounting-rehearsal.yml"),
      "utf8",
    );
    expect(accounting).toContain("Validate accounting rehearsal harness without credentials");
    expect(accounting).not.toContain("CONVEX_PREVIEW_DEPLOY_KEY");
    expect(accounting).not.toContain("CLERK_SECRET_KEY");

    const tests = readFileSync(path.join(workflowsDir, "test.yml"), "utf8");
    expect(tests).not.toContain("SONAR_TOKEN");
  });

  it("runs Sonar PR analysis from immutable trusted code and treats candidate inputs as data only", () => {
    const source = readFileSync(path.join(workflowsDir, "sonar-pr-report.yml"), "utf8");
    expect(source).toContain("ref: ${{ github.workflow_sha }}");
    expect(source).toContain("ref: ${{ steps.provenance.outputs.tested_sha }}");
    expect(source).toContain("path: ${{ runner.temp }}/sonar-coverage");
    expect(source).toContain("projectBaseDir: candidate");
    expect(source).toContain("autoflow/trusted-sonar-pr");
    expect(source).toContain("refs/pull/${PR_NUMBER}/head:refs/autoflow/sonar-pr-head");
    expect(source).toContain("refs/pull/${PR_NUMBER}/merge:refs/autoflow/sonar-pr-merge");
    expect(source).toContain("FIRST_PARENT");
    expect(source).toContain("mismatched coverage provenance");
    expect(source).toContain("refs/pull/${PR_NUMBER}/merge:refs/autoflow/sonar-final-merge");
    expect(source).toContain("still-current exact merge");
    expect(source).toContain("+refs/pull/${PR_NUMBER}/merge:refs/autoflow/sonar-report-merge");
    // Every merge comparison (coverage, stale report, verdict) goes through the
    // content-identity helper and needs its positive SAME affirmation; no bare
    // SHA comparison may decide identity (a regenerated merge has a new SHA).
    const defs = source.match(/same_merge\(\) \{[^\n]*\}/g) ?? [];
    expect(defs).toHaveLength(3);
    for (const def of defs) expect(def).toContain('&& [ "$out" = "SAME" ]');
    expect(defs.filter((d) => d.includes("node trusted/scripts/mergeContentIdentity.mjs --repo trusted same"))).toHaveLength(2);
    expect(defs.filter((d) => d.includes("node scripts/mergeContentIdentity.mjs same"))).toHaveLength(1);
    expect(source.match(/mergeContentIdentity\.mjs/g)?.length).toBe(3);
    expect(source).not.toContain("candidate/scripts/mergeContentIdentity");
    expect(source).toContain('same_merge "$coverage_merge" "$TESTED_SHA"');
    expect(source).toContain('! same_merge "$current_merge" "$TESTED_SHA"');
    expect(source.match(/same_merge "\$current_merge" "\$TESTED_SHA"/g)?.length).toBe(2);
    // A bare SHA inequality may only guard the equal-SHA fetch shortcut / notice,
    // never refuse or accept: the refusal/skip branches are decided by the helper.
    expect(source).not.toMatch(/if \[ "\$(?:current_merge|coverage_merge)" != "\$TESTED_SHA" \]; then\s*\n\s*echo "::(?:error|warning)::/);
    expect(source).not.toMatch(/\[ "\$TESTED_SHA" (?:!=|=) "\$(?:current_merge|coverage_merge)" \]/);
    const parsed = parseYaml(source) as {
      jobs: Record<string, { outputs?: Record<string, string>; steps: Array<Record<string, unknown>> }>;
    };
    const verdictStep = parsed.jobs.verdict.steps.find((step) => String(step.run ?? "").includes("mergeContentIdentity.mjs same"));
    expect(verdictStep?.["working-directory"]).toBe("trusted-verdict");
    const verdictRun = String(verdictStep?.run);
    expect(verdictRun).toMatch(/\[ "\$SCAN_RESULT" = "success" \] && \[ "\$GATE_OK" = "true" \] && \[ "\$merge_is_current" = "true" \]/);
    expect((verdictStep?.env as Record<string, string>).GATE_OK).toBe("${{ needs.scan-report.outputs.gate_ok }}");
    expect(parsed.jobs["scan-report"].outputs?.gate_ok).toBe("${{ steps.report.outputs.gate_ok }}");
    const reportStep = parsed.jobs["scan-report"].steps.find((step) => step.id === "report");
    const reportRun = String(reportStep?.run);
    expect(reportRun.match(/gate_ok=true/g)?.length).toBe(1);
    // gate_ok is emitted only at the very end: after the OK check and after every stale-skip exit.
    expect(reportRun.indexOf('echo "gate_ok=true"')).toBeGreaterThan(reportRun.indexOf('if [ "$gate_status" != "OK" ]; then'));
    expect(reportRun.indexOf('echo "gate_ok=true"')).toBeGreaterThan(reportRun.lastIndexOf("exit 0"));
    // SCRUM-494-3: the gate is bound to this scan's CE task, whose id comes from a
    // scanner working directory forced outside the candidate tree. Behaviour is
    // proven in sonarPrReportBehavior.test.ts; these pins only guard the wiring.
    expect(source).toContain("-Dsonar.working.directory=${{ runner.temp }}/sonar-scannerwork");
    expect(reportRun).toContain('task_file="$RUNNER_TEMP/sonar-scannerwork/report-task.txt"');
    expect(reportRun).toContain('--data-urlencode "analysisId=$analysis_id"');
    expect(source.indexOf("sonar-report-merge")).toBeGreaterThan(source.indexOf("sonar-pr-report-payload.json"));
    expect(source.indexOf("sonar-report-merge")).toBeLessThan(source.indexOf("-X PATCH"));
    expect(source).toContain("tested-merge-sha.txt");
    expect(source).toContain('=~ ^[0-9a-fA-F]{40}$ ]]');
    expect(source).toContain('git merge-base --is-ancestor "$FIRST_PARENT" refs/autoflow/sonar-main');
    expect(source).toContain('if [ "$live_base_ref" != "main" ]; then');
    const tests = readFileSync(path.join(workflowsDir, "test.yml"), "utf8");
    expect(tests).toContain('printf \'%s\\n\' "$GITHUB_SHA" > coverage/tested-merge-sha.txt');
    expect(source).not.toContain("github.event.workflow_run.pull_requests[0].base.sha");
    expect(source.match(/statuses\/\$TESTED_SHA/g)?.length).toBe(1);
    expect(source).toContain('post_status "$TESTED_SHA"');
    expect(source).toContain('post_status "$current_merge"');
    expect(source).toContain("statuses/$1");
    expect(source).not.toContain("working-directory: candidate");
    expect(source).not.toMatch(/candidate[^\n]*pnpm\s+(?:install|run|exec)/);
  });

  it("deploys the candidate accounting backend only as staged data through the trusted CLI (SCRUM-350)", () => {
    const source = readFileSync(
      path.join(workflowsDir, "trusted-accounting-rehearsal.yml"),
      "utf8",
    );
    expect(source).toContain("ref: ${{ github.workflow_sha }}");
    expect(source).toContain("ref: ${{ steps.provenance.outputs.tested_sha }}");
    expect(source).toContain("trusted/scripts/intelligence/stageCandidateBackend.mjs");
    expect(source).toContain('"$RUNNER_TEMP/candidate-backend:/app:ro"');
    expect(source).not.toContain("--env CONVEX_PREVIEW_DEPLOY_KEY");
    expect(source).not.toContain("--env CLERK_SECRET_KEY");
    // No container ever mounts the candidate checkout in this lane now.
    expect(source).not.toContain("$GITHUB_WORKSPACE/candidate:/app");
    expect(source).not.toContain("$GITHUB_WORKSPACE/trusted:/");
    // SCRUM-892 c24441: the local backend's allowlist step replaced the cloud scrub.
    expect(source).toContain("run: node scripts/localConvexBackend.mjs env");
    expect(source).toContain("autoflow/trusted-accounting-rehearsal");
    expect(source).toContain("refs/pull/${PR_NUMBER}/head:refs/autoflow/accounting-pr-head");
    expect(source).toContain("refs/pull/${PR_NUMBER}/merge:refs/autoflow/accounting-pr-merge");
    expect(source).toContain('git merge-base --is-ancestor "$FIRST_PARENT" refs/autoflow/accounting-main');
    expect(source).toContain('if [ "$live_base_ref" != "main" ]; then');
    expect(source).toContain("FIRST_PARENT");
    expect(source).not.toContain("github.event.workflow_run.pull_requests[0].base.sha");
    expect(source.match(/statuses\/\$TESTED_SHA/g)?.length).toBe(2);
  });

  it("keeps Jev workflow_run analysis on immutable trusted code and the live PR base", () => {
    const source = readFileSync(path.join(workflowsDir, "jev-shadow-impact.yml"), "utf8");
    expect(source).toContain("ref: ${{ github.workflow_sha }}");
    expect(source).toContain("refs/pull/${PR_NUMBER}/head:refs/autoflow/jev-pr-head");
    expect(source).toContain("refs/pull/${PR_NUMBER}/merge:refs/autoflow/jev-pr-merge");
    expect(source).toContain('git merge-base --is-ancestor "$FIRST_PARENT" refs/autoflow/jev-main');
    expect(source).toContain('if [ "$live_base_ref" != "main" ]; then');
    expect(source).toContain("steps.pr-context.outputs.base_sha");
    expect(source).not.toContain("github.event.workflow_run.pull_requests[0].base.sha");
  });
});
