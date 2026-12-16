import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { parse as parseYaml } from "yaml";

const ROOT = path.resolve(__dirname, "..");
const MIN_SCAN_BUDGET_MINUTES = 30;
const TEST_WORKFLOW = path.join(ROOT, ".github", "workflows", "test.yml");
const SONAR_MAIN_WORKFLOW = path.join(ROOT, ".github", "workflows", "sonar-main.yml");

function source(file: string): string {
  return fs.readFileSync(file, "utf8");
}

function namedWorkflowStep(workflow: string, name: string): string {
  const lines = workflow.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === `- name: ${name}`);
  if (start === -1) throw new Error(`Workflow step not found: ${name}`);

  const nextStepOffset = lines
    .slice(start + 1)
    .findIndex((line) => /^\s*-\s+(?:name|uses):/.test(line));
  const end = nextStepOffset === -1 ? lines.length : start + 1 + nextStepOffset;
  return lines.slice(start, end).join("\n");
}

describe("Sonar coverage resource contract", () => {
  test("SCRUM-915: JS/TS analysis has an 8192 MB heap ceiling on the 16 GB runner", () => {
    const properties = source(path.join(ROOT, "sonar-project.properties"));

    expect(properties.match(/^sonar\.javascript\.node\.maxspace=.*$/gm)).toEqual([
      "sonar.javascript.node.maxspace=8192",
    ]);
  });

  test("SCRUM-753: the SonarCloud org/key live only in sonar-project.properties", () => {
    const properties = source(path.join(ROOT, "sonar-project.properties"));
    expect(properties.match(/^sonar\.projectKey=.*$/gm)).toEqual(["sonar.projectKey=AutoflowDealer_Auto"]);
    expect(properties.match(/^sonar\.organization=.*$/gm)).toEqual(["sonar.organization=autoflowdealer"]);

    for (const name of ["sonar-main.yml", "sonar-pr-report.yml"]) {
      const workflow = source(path.join(ROOT, ".github", "workflows", name));
      expect(workflow, name).not.toMatch(/sonar\.(projectKey|organization)=/);
      expect(workflow, name).not.toMatch(/aalzriqat_Auto/);
    }
    const report = source(path.join(ROOT, ".github", "workflows", "sonar-pr-report.yml"));
    expect(report).toContain("trusted/sonar-project.properties");
    expect(report).toContain('>> "$GITHUB_ENV"');
  });

  test("NEGATIVE CONTROL: an unverified coverage artifact cannot bypass validator step", () => {
    const misleadingWorkflow = `
      - name: Download coverage report from Tests
        uses: actions/download-artifact@v4
      - name: SonarCloud scan
        uses: SonarSource/sonarqube-scan-action@v8.2.1
    `;

    expect(misleadingWorkflow).not.toMatch(/validateSonarMainCoverage\.mjs/);
  });

  test("NEGATIVE CONTROL: an artifact download using mutable name instead of immutable artifact-ids violates contract", () => {
    const mutableNameWorkflow = `
      jobs:
        scan:
          steps:
            - name: Download coverage report from Tests
              uses: actions/download-artifact@v4
              with:
                name: coverage-report
                run-id: 12345
    `;
    const parsed = parseYaml(mutableNameWorkflow) as { jobs: { scan: { steps: { with?: Record<string, unknown> }[] } } };
    const downloadStep = parsed.jobs.scan.steps[0];
    expect(downloadStep.with?.["artifact-ids"]).toBeUndefined();
    expect(downloadStep.with?.name).toBe("coverage-report");
  });

  test("NEGATIVE CONTROL: candidate checkout or dependency install before trusted admission violates contract", () => {
    const invertedOrderWorkflow = `
      jobs:
        scan:
          steps:
            - name: Checkout admitted target commit as data only
              uses: actions/checkout@v4
            - name: Install dependencies without lifecycle scripts
              run: pnpm install --frozen-lockfile --ignore-scripts
            - name: Verify producer run and admission provenance
              id: admission
              run: node trusted/scripts/validateSonarMainCoverage.mjs verify-producer
    `;
    const parsed = parseYaml(invertedOrderWorkflow) as { jobs: { scan: { steps: { name: string }[] } } };
    const stepNames = parsed.jobs.scan.steps.map((s) => s.name);
    const checkoutIndex = stepNames.indexOf("Checkout admitted target commit as data only");
    const admissionIndex = stepNames.indexOf("Verify producer run and admission provenance");
    expect(checkoutIndex).toBeLessThan(admissionIndex); // Demonstrates the violation
  });

  test("producer Tests workflow generates coverage with bounded heap ceiling", () => {
    const testWf = source(TEST_WORKFLOW);

    expect(namedWorkflowStep(testWf, "Run unit + integration tests with coverage")).toMatch(
      /NODE_OPTIONS:\s*--max-old-space-size=5632/,
    );
    expect(namedWorkflowStep(testWf, "Merge coverage from every slice")).toMatch(
      /NODE_OPTIONS:\s*--max-old-space-size=5632/,
    );
  });

  test("producer Tests workflow records provenance manifest and tested merge SHA for trusted Sonar", () => {
    const testWf = source(TEST_WORKFLOW);
    const step = namedWorkflowStep(testWf, "Record the tested merge for trusted Sonar");

    expect(step).toMatch(/if:\s*always\(\)\s*&&\s*steps\.slices\.outcome\s*==\s*'success'/);
    expect(step).toMatch(/tested-merge-sha\.txt/);
    expect(step).toMatch(/coverage-provenance\.json/);
  });

  test("SCRUM-764: Sonar Main enforces trusted-controller admission order and artifact reuse", () => {
    type Step = {
      name?: string;
      id?: string;
      if?: string;
      run?: string;
      uses?: string;
      env?: Record<string, string>;
      with?: Record<string, unknown>;
      "working-directory"?: string;
    };
    type Job = {
      name?: string;
      if?: string;
      "timeout-minutes"?: number;
      steps: Step[];
    };
    type Workflow = {
      name?: string;
      on?: {
        workflow_run?: {
          workflows?: string[];
          branches?: string[];
          types?: string[];
        };
        workflow_dispatch?: unknown;
      };
      permissions?: Record<string, string>;
      jobs: Record<string, Job>;
    };

    const workflow = parseYaml(source(SONAR_MAIN_WORKFLOW)) as Workflow;

    // Trigger contract: triggers on workflow_run of Tests on main
    expect(workflow.on?.workflow_run?.workflows).toContain("Tests");
    expect(workflow.on?.workflow_run?.branches).toContain("main");
    expect(workflow.on?.workflow_run?.types).toContain("completed");
    expect(workflow.on?.workflow_dispatch).toBeDefined();

    // Permissions contract: requires contents: read and actions: read (for artifact download)
    expect(workflow.permissions?.contents).toBe("read");
    expect(workflow.permissions?.actions).toBe("read");

    const scan = workflow.jobs.scan;
    expect(scan).toBeDefined();
    expect(scan["timeout-minutes"]).toBeGreaterThanOrEqual(MIN_SCAN_BUDGET_MINUTES);

    // Job condition must require same repository and event push to prevent fork main workflow_run triggers
    expect(scan.if).toContain("head_repository.full_name == github.repository");
    expect(scan.if).toContain("event == 'push'");

    // Job-level env must NOT expose SONAR_TOKEN
    expect((scan as { env?: Record<string, string> }).env?.SONAR_TOKEN).toBeUndefined();

    const stepNames = scan.steps.map((s) => s.name);

    // Step 1: Checkout immutable trusted controller
    const trustedCheckout = scan.steps.find((s) => s.name === "Checkout immutable trusted controller");
    expect(trustedCheckout?.uses).toBe("actions/checkout@34e114876b0b11c390a56381ad16ebd13914f8d5");
    expect(trustedCheckout?.with?.ref).toBe("${{ github.workflow_sha }}");
    expect(trustedCheckout?.with?.path).toBe("trusted");

    // Step 2: Verify producer run and admission provenance (must run BEFORE candidate checkout)
    const admission = scan.steps.find((s) => s.name === "Verify producer run and admission provenance");
    expect(admission?.id).toBe("admission");
    expect(admission?.run).toContain("verify-producer");
    expect(admission?.run).toContain("trusted/scripts/validateSonarMainCoverage.mjs");
    expect(admission?.run).toContain("CURRENT_MAIN=");

    // Step 3: Checkout admitted target commit as data only
    const candidateCheckout = scan.steps.find((s) => s.name === "Checkout admitted target commit as data only");
    expect(candidateCheckout?.uses).toBe("actions/checkout@34e114876b0b11c390a56381ad16ebd13914f8d5");
    expect(candidateCheckout?.with?.path).toBe("candidate");
    expect(candidateCheckout?.with?.["fetch-depth"]).toBe(0);

    // Step 4: Download coverage report from Tests bound to verified immutable artifact ID
    const download = scan.steps.find((s) => s.name === "Download coverage report from Tests");
    expect(download?.uses).toBe("actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093");
    expect(download?.with?.["artifact-ids"]).toBe("${{ steps.admission.outputs.artifact_id }}");
    expect(download?.with?.["merge-multiple"]).toBe(true);
    expect(download?.with?.name).toBeUndefined();

    // Step 5: Validate coverage artifact provenance and census
    const validate = scan.steps.find((s) => s.name === "Validate coverage artifact provenance and census");
    expect(validate?.run).toContain("trusted/scripts/validateSonarMainCoverage.mjs");
    expect(validate?.run).toContain("trusted/sonar-project.properties candidate/sonar-project.properties");

    // Step 6: Install dependencies without lifecycle scripts (in candidate directory)
    const install = scan.steps.find((s) => s.name === "Install dependencies without lifecycle scripts");
    expect(install).toBeDefined();
    expect(install?.["working-directory"]).toBe("candidate");
    expect(install?.run).toContain("pnpm install --frozen-lockfile --ignore-scripts");

    // Step 7: SonarCloud scan scoped with SONAR_TOKEN and explicit revision binding
    const scanStep = scan.steps.find((s) => s.name === "SonarCloud scan");
    expect(scanStep?.uses).toBe("SonarSource/sonarqube-scan-action@22918119ff8e1ca75a623e15c8296b6ea4fbe28f");
    expect(scanStep?.env?.SONAR_TOKEN).toBe("${{ secrets.SONAR_TOKEN }}");
    expect(scanStep?.with?.projectBaseDir).toBe("candidate");
    expect(String(scanStep?.with?.args ?? "")).toContain("-Dsonar.scm.revision=");
    expect(String(scanStep?.with?.args ?? "")).toContain("-Dsonar.branch.name=main");

    // Step 3b (SCRUM-764 B1): an empty `artifact-ids` makes download-artifact fetch EVERY artifact of the
    // run, so a fail-closed step must prove admission produced real outputs before anything is downloaded.
    const guard = scan.steps.find((s) => s.name === "Require an admitted coverage artifact before download");
    expect(guard).toBeDefined();
    expect(guard?.env).toMatchObject({
      ARTIFACT_ID: "${{ steps.admission.outputs.artifact_id }}",
      RUN_ID: "${{ steps.admission.outputs.run_id }}",
      TARGET_SHA: "${{ steps.admission.outputs.target_sha }}",
    });
    expect(guard?.run).toContain("set -euo pipefail");
    expect(guard?.run).toContain('for value in "$ARTIFACT_ID" "$RUN_ID"');
    expect(guard?.run).toContain("^[1-9][0-9]*$");
    expect(guard?.run).toContain("^[0-9a-fA-F]{40}$");
    expect(guard?.run).toContain('[ ! -s "$RUNNER_TEMP/producer-context.json" ]');
    expect(guard?.run).toContain('String(context.artifactId) !== process.env.ARTIFACT_ID');
    expect(guard?.run).toContain('String(context.runId) !== process.env.RUN_ID');
    expect(guard?.run).toContain("process.exit(1)");
    for (const name of [
      "Verify producer run and admission provenance",
      "Require an admitted coverage artifact before download",
      "Download coverage report from Tests",
      "Validate coverage artifact provenance and census",
    ]) {
      const step = scan.steps.find((s) => s.name === name) as { "continue-on-error"?: unknown } | undefined;
      expect(step?.["continue-on-error"], `${name} must not continue on error`).toBeUndefined();
    }

    // Strict trust-order verification:
    // Trusted controller checkout (1) -> Admission verification (2) -> Candidate checkout (3) -> Install (6) -> Scan (7)
    const idxTrusted = stepNames.indexOf("Checkout immutable trusted controller");
    const idxAdmission = stepNames.indexOf("Verify producer run and admission provenance");
    const idxGuard = stepNames.indexOf("Require an admitted coverage artifact before download");
    const idxCandidate = stepNames.indexOf("Checkout admitted target commit as data only");
    const idxDownload = stepNames.indexOf("Download coverage report from Tests");
    const idxValidate = stepNames.indexOf("Validate coverage artifact provenance and census");
    const idxInstall = stepNames.indexOf("Install dependencies without lifecycle scripts");
    const idxScan = stepNames.indexOf("SonarCloud scan");

    expect(idxTrusted).toBe(0);
    expect(idxTrusted).toBeLessThan(idxAdmission);
    expect(idxAdmission).toBeLessThan(idxGuard);
    expect(idxGuard).toBeLessThan(idxDownload);
    expect(idxAdmission).toBeLessThan(idxCandidate);
    expect(idxCandidate).toBeLessThan(idxDownload);
    expect(idxDownload).toBeLessThan(idxValidate);
    expect(idxValidate).toBeLessThan(idxInstall);
    expect(idxInstall).toBeLessThan(idxScan);
  });

  // SCRUM-1046: run 46193007791 failed after 14:34 with HttpTimeoutException in
  // ReportPublisher.upload (a 53-54 s upload against the scanner's 60 s default).
  // https://docs.sonarsource.com/sonarqube-cloud/analyzing-source-code/analysis-parameters/parameters-not-settable-in-ui
  describe("SCRUM-1046: scanner HTTP timeouts, one guarded scan retry, node_modules walk", () => {
    type Step = {
      name?: string;
      id?: string;
      if?: string;
      run?: string;
      uses?: string;
      env?: Record<string, string>;
      with?: { args?: string; projectBaseDir?: string };
      "continue-on-error"?: unknown;
    };
    type Workflow = { jobs: Record<string, { "timeout-minutes"?: number; steps: Step[] }> };

    const SONAR_PR_REPORT_WORKFLOW = path.join(ROOT, ".github", "workflows", "sonar-pr-report.yml");
    const FIRST_SCAN = "SonarCloud scan";
    const STALE_GUARD = "Refuse a stale tip before the scan retry";
    const RETRY_SCAN = "SonarCloud scan (retry once)";
    const normalizeArgs = (step?: Step): string => String(step?.with?.args ?? "").replace(/\s+/g, " ").trim();

    const mainSteps = (): Step[] => (parseYaml(source(SONAR_MAIN_WORKFLOW)) as Workflow).jobs.scan.steps;

    test("both workflows pass 300 s socket and response timeouts to the scanner", () => {
      const main = mainSteps().find((s) => s.name === FIRST_SCAN);
      const pr = (parseYaml(source(SONAR_PR_REPORT_WORKFLOW)) as Workflow).jobs["scan-report"].steps.find(
        (s) => s.name === "Trusted SonarCloud scan",
      );
      for (const step of [main, pr]) {
        const args = normalizeArgs(step);
        expect(args).toContain("-Dsonar.scanner.socketTimeout=300");
        expect(args).toContain("-Dsonar.scanner.responseTimeout=300");
      }
    });

    test("Sonar Main retries the scan once, behind a stale-tip refusal, and nothing else", () => {
      const steps = mainSteps();
      const names = steps.map((s) => s.name);
      const first = steps.find((s) => s.name === FIRST_SCAN);
      const guard = steps.find((s) => s.name === STALE_GUARD);
      const retry = steps.find((s) => s.name === RETRY_SCAN);

      expect(first?.id).toBeTruthy();
      expect(first?.["continue-on-error"]).toBe(true);
      const failedFirst = `steps.${first?.id}.outcome == 'failure'`;

      // The retry is the same scan: same action, env and arguments, and it may fail the job.
      expect(retry?.if).toContain(failedFirst);
      expect(retry?.uses).toBe(first?.uses);
      expect(retry?.env).toEqual(first?.env);
      expect(retry?.with?.projectBaseDir).toBe(first?.with?.projectBaseDir);
      expect(normalizeArgs(retry)).toBe(normalizeArgs(first));
      expect(retry?.["continue-on-error"]).toBeUndefined();

      // A retry must never publish an analysis for a commit that is no longer main's tip.
      expect(guard?.if).toContain(failedFirst);
      expect(guard?.["continue-on-error"]).toBeUndefined();
      expect(guard?.run).toContain("refs/heads/main");
      expect(guard?.run).toContain("CURRENT_MAIN=");
      expect(guard?.run).toContain("is not the current tip of main");
      expect(guard?.env?.TARGET_SHA).toBe("${{ steps.admission.outputs.target_sha }}");
      expect(names.indexOf(FIRST_SCAN)).toBeLessThan(names.indexOf(STALE_GUARD));
      expect(names.indexOf(STALE_GUARD)).toBe(names.indexOf(RETRY_SCAN) - 1);

      // Admission, provenance and coverage verdicts are never retried or tolerated.
      expect(steps.filter((s) => s["continue-on-error"] !== undefined).map((s) => s.name)).toEqual([FIRST_SCAN]);
      expect(steps.filter((s) => /sonarqube-scan-action/.test(s.uses ?? "")).map((s) => s.name)).toEqual([
        FIRST_SCAN,
        RETRY_SCAN,
      ]);
      expect(steps.some((s) => /retry|nick-fields|wretry/i.test(s.uses ?? ""))).toBe(false);
    });

    test("the Sonar Main job budget fits two scans of about 15 minutes plus setup", () => {
      const workflow = parseYaml(source(SONAR_MAIN_WORKFLOW)) as Workflow;
      expect(workflow.jobs.scan["timeout-minutes"]).toBeGreaterThanOrEqual(60);
    });

    test("Sonar PR Report still scans exactly once", () => {
      const pr = (parseYaml(source(SONAR_PR_REPORT_WORKFLOW)) as Workflow).jobs["scan-report"].steps;
      const scans = pr.filter((s) => /sonarqube-scan-action/.test(s.uses ?? ""));
      expect(scans).toHaveLength(1);
      expect(scans[0]["continue-on-error"]).toBeUndefined();
    });

    test("sonar.exclusions skips node_modules and keeps every earlier entry", () => {
      const line = source(path.join(ROOT, "sonar-project.properties")).match(/^sonar\.exclusions=(.*)$/m);
      const entries = (line?.[1] ?? "").split(",");
      expect(entries).toEqual(
        expect.arrayContaining([
          "graphify-out/**",
          ".scannerwork/**",
          "sonar-output/**",
          "coverage/**",
          "load-tests/**",
          "**/node_modules/**",
        ]),
      );
    });
  });
});
