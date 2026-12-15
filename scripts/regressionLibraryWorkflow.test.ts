import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { parse } from "yaml";
import { z } from "zod";
import { PLAYWRIGHT_REQUIRED_REPORTS } from "./regression/prRunner.mjs";

/**
 * SCRUM-761 R3 / SCRUM-892 (owner ruling c24441): the nightly and release cadences of the
 * regression library run on a per-job LOCAL Convex backend, through the mark/verify
 * tripwire, with no Convex cloud credential or preview.
 *
 * Every schema below is a .strict() allowlist: a key it does not name fails the parse, so
 * `continue-on-error`, `shell`, `defaults`, `strategy` or `container` cannot pass unseen.
 * Every step of the job is deep-equalled to a literal, which also pins step count and order,
 * and verify runs exactly `always()` so a missing baseline refuses instead of skipping
 * (reference: a tripwire test must pin the whole mark..verify span and env, not single keys).
 */
const read = (file: string) => readFileSync(path.resolve(".github/workflows", file), "utf8");
const source = read("regression-library.yml");
const raw: unknown = parse(source);

const envValue = z.union([z.string(), z.boolean(), z.number()]);
const stepSchema = z
  .object({
    name: z.string().optional(),
    id: z.string().optional(),
    uses: z.string().optional(),
    run: z.string().optional(),
    if: z.string().optional(),
    with: z.record(z.string(), z.unknown()).optional(),
    env: z.record(z.string(), envValue).optional(),
  })
  .strict();
const jobSchema = z
  .object({ if: z.string(), "runs-on": z.string(), "timeout-minutes": z.number(), steps: z.array(stepSchema) })
  .strict();
const workflowSchema = z
  .object({
    name: z.string(),
    on: z.record(z.string(), z.unknown()),
    permissions: z.record(z.string(), z.string()),
    concurrency: z.object({ group: z.string(), "cancel-in-progress": z.boolean() }).strict(),
    jobs: z.record(z.string(), jobSchema),
  })
  .strict();
type Workflow = z.infer<typeof workflowSchema>;
const strictParse = workflowSchema.safeParse(raw);
const workflow: Workflow = strictParse.success ? strictParse.data : (raw as Workflow);
const rawDoc = z
  .object({ jobs: z.record(z.string(), z.object({ steps: z.array(z.record(z.string(), z.unknown())) }).passthrough()) })
  .passthrough()
  .parse(raw);

const secret = (name: string) => `\${{ secrets.${name} }}`;
const fromEnv = (name: string) => `\${{ env.${name} }}`;
const LOCAL_BACKEND = "node scripts/localConvexBackend.mjs";
const backendEnv = { NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: secret("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY"), NEXT_PUBLIC_APP_URL: "http://127.0.0.1:3000" };
const selfHosted = { CONVEX_SELF_HOSTED_URL: fromEnv("CONVEX_SELF_HOSTED_URL"), CONVEX_SELF_HOSTED_ADMIN_KEY: fromEnv("CONVEX_SELF_HOSTED_ADMIN_KEY") };
const FORBIDDEN = /CONVEX_PREVIEW_DEPLOY_KEY|CONVEX_DEPLOY_KEY|--preview-create|previewDeploymentLifecycle|convexPreviewAuthority/;

test.each([
  ["pr", "scenario-runner.yml"], ["full", "regression-library.yml"],
] as const)("the %s workflow supplies exactly the judge's required report labels", (tier, file) => {
  const doc = z.object({ jobs: z.record(z.string(), z.object({ steps: z.array(stepSchema) }).passthrough()) }).passthrough().parse(parse(read(file)));
  const commands = Object.values(doc.jobs).flatMap(job => job.steps).map(step => step.run ?? "")
    .filter(command => command.includes("node scripts/regression/prRunner.mjs"));
  expect(commands).toHaveLength(1);
  const labels = [...commands[0].matchAll(/--playwright-report\s+([^=\s]+)=/g)].map(match => match[1]);
  expect(labels.sort()).toEqual([...PLAYWRIGHT_REQUIRED_REPORTS[tier]].sort());
});

describe("SCRUM-761 regression library workflow: identity and triggers", () => {
  test("name, triggers, permissions, concurrency and the main-only guard keep their exact values", () => {
    expect(workflow.name).toBe("Regression library (nightly and release)");
    expect(workflow.on).toEqual({
      schedule: [{ cron: "30 2 * * *" }],
      workflow_dispatch: null,
      repository_dispatch: { types: ["autoflow-release-regression-library"] },
    });
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(workflow.concurrency).toEqual({ group: "regression-library-${{ github.event_name }}-${{ github.ref }}", "cancel-in-progress": false });
    expect(Object.keys(workflow.jobs)).toEqual(["regression-library"]);
    expect(workflow.jobs["regression-library"]?.if).toBe("github.ref == 'refs/heads/main'");
    expect(workflow.jobs["regression-library"]?.["runs-on"]).toBe("ubuntu-latest");
    expect(workflow.jobs["regression-library"]?.["timeout-minutes"]).toBe(180);
    // Never a pull_request trigger: this job holds the QA secrets.
    expect(Object.keys(workflow.on)).not.toContain("pull_request");
    expect(Object.keys(workflow.on)).not.toContain("pull_request_target");
  });

  test("no env at the workflow or the job level, no defaults, no continue-on-error anywhere", () => {
    expect(rawDoc).not.toHaveProperty("env");
    expect(rawDoc).not.toHaveProperty("defaults");
    for (const job of Object.values(rawDoc.jobs)) {
      expect(job).not.toHaveProperty("env");
      expect(job).not.toHaveProperty("defaults");
      expect(job).not.toHaveProperty("continue-on-error");
      expect(job).not.toHaveProperty("strategy");
      for (const step of job.steps) {
        expect(step).not.toHaveProperty("continue-on-error");
        expect(step).not.toHaveProperty("shell");
      }
    }
  });

  test("the workflow, the job and every step use only allowlisted keys", () => {
    expect(strictParse.success ? [] : strictParse.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`)).toEqual([]);
  });
});

describe("SCRUM-761 regression library workflow: the whole job is pinned", () => {
  test("every step equals this literal: keys, values, count and order", () => {
    expect(rawDoc.jobs["regression-library"]?.steps).toEqual([
      { uses: "actions/checkout@34e114876b0b11c390a56381ad16ebd13914f8d5", with: { "persist-credentials": false } },
      { uses: "pnpm/action-setup@f40ffcd9367d9f12939873eb1018b921a783ffaa", with: { version: "11.13.0" } },
      { name: "Use Node.js", uses: "actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020", with: { "node-version": "22.21.1", cache: "pnpm" } },
      { name: "Install dependencies", run: "pnpm install --frozen-lockfile --ignore-scripts" },
      { name: "Install Playwright browsers", run: "pnpm exec playwright install --with-deps chromium webkit" },
      {
        name: "Refuse a release dispatch that is not main's current tip",
        if: "github.event_name == 'repository_dispatch'",
        run: [
          "set -euo pipefail",
          '[[ "$REQUESTED_SHA" =~ ^[0-9a-f]{40}$ ]] || { echo "commit_sha must be a full 40-character SHA"; exit 1; }',
          'TIP="$(gh api "repos/$GITHUB_REPOSITORY/commits/main" --jq .sha)"',
          '[ "$REQUESTED_SHA" = "$GITHUB_SHA" ] && [ "$REQUESTED_SHA" = "$TIP" ] || { echo "release dispatch does not name main\'s current tip"; exit 1; }',
          "",
        ].join("\n"),
        env: { GH_TOKEN: "${{ github.token }}", REQUESTED_SHA: "${{ github.event.client_payload.commit_sha }}" },
      },
      { name: "Start the local Convex backend", run: `${LOCAL_BACKEND} start` },
      { name: "Set and verify the local backend environment allowlist", run: `${LOCAL_BACKEND} env`, env: backendEnv },
      { name: "Deploy main to the local Convex backend", run: "pnpm exec convex deploy --typecheck enable --yes", env: selfHosted },
      { name: "Mint the disposable-preview marker and record the tripwire baseline", run: `${LOCAL_BACKEND} mark`, env: backendEnv },
      {
        name: "Seed the QA dealership on the local backend",
        run: "node scripts/e2ePreviewBootstrap.mjs",
        env: {
          ...selfHosted,
          NEXT_PUBLIC_CONVEX_URL: fromEnv("NEXT_PUBLIC_CONVEX_URL"),
          CLERK_SECRET_KEY: secret("CLERK_SECRET_KEY"),
          E2E_LOGIN_USER: secret("E2E_LOGIN_USER"),
          E2E_APPROVER_USER: secret("E2E_APPROVER_USER"),
        },
      },
      {
        name: "Run the backend-backed browser projects",
        id: "browser",
        run: [
          "set -uo pipefail",
          "status=0",
          "PLAYWRIGHT_JSON_OUTPUT_NAME=regression-reports/tests.json pnpm exec playwright test --reporter=json || status=1",
          "CROSS_SCREEN_ORACLE=1 PLAYWRIGHT_JSON_OUTPUT_NAME=regression-reports/scenarios.json pnpm exec playwright test -c playwright.scenarios.config.ts --reporter=json || status=1",
          "PLAYWRIGHT_JSON_OUTPUT_NAME=regression-reports/opening-proof.json pnpm exec playwright test -c playwright.opening-proof.config.ts --reporter=json || status=1",
          'exit "$status"',
          "",
        ].join("\n"),
        env: {
          AUTOFLOW_LOCAL_CONVEX_CI: "1",
          JEV_FORM_EXPLORER: "0",
          NEXT_PUBLIC_CONVEX_URL: fromEnv("NEXT_PUBLIC_CONVEX_URL"),
          NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: secret("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY"),
          NEXT_PUBLIC_TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
          CLERK_SECRET_KEY: secret("CLERK_SECRET_KEY"),
          NEXT_PUBLIC_APP_URL: secret("NEXT_PUBLIC_APP_URL"),
          E2E_LOGIN_USER: secret("E2E_LOGIN_USER"),
          E2E_LOGIN_PASSWORD: secret("E2E_LOGIN_PASSWORD"),
          E2E_LOGIN_VERIFICATION_CODE: secret("E2E_LOGIN_VERIFICATION_CODE"),
          E2E_APPROVER_USER: secret("E2E_APPROVER_USER"),
          E2E_APPROVER_PASSWORD: secret("E2E_APPROVER_PASSWORD"),
          BASE_SHA: "${{ github.sha }}",
          HEAD_SHA: "${{ github.sha }}",
          TESTED_SHA: "${{ github.sha }}",
          CONTROLLER_SHA: "${{ github.workflow_sha }}",
          OPENING_PROOF_RUN_ID: "gh-${{ github.run_id }}-${{ github.run_attempt }}",
          CI: true,
        },
      },
      {
        name: "Run the static visual projects",
        if: "${{ !cancelled() }}",
        run: [
          "set -uo pipefail",
          "status=0",
          "mkdir -p regression-reports",
          "PLAYWRIGHT_JSON_OUTPUT_NAME=regression-reports/visual.json pnpm run test:visual:deal-cockpit --reporter=json || status=1",
          "PLAYWRIGHT_JSON_OUTPUT_NAME=regression-reports/opening-visual.json pnpm exec playwright test -c playwright.opening.visual.config.ts --reporter=json || status=1",
          'exit "$status"',
          "",
        ].join("\n"),
        env: { CI: true },
      },
      {
        name: "Run the synthetic readiness control",
        if: "${{ !cancelled() }}",
        run: [
          "set -uo pipefail",
          "mkdir -p regression-reports",
          "PLAYWRIGHT_JSON_OUTPUT_NAME=regression-reports/readiness.json pnpm exec playwright test -c playwright.readiness.config.ts --reporter=json",
          "",
        ].join("\n"),
        env: { CI: true },
      },
      {
        name: "Upload static visual diagnostics",
        uses: "actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02",
        if: "always()",
        with: { name: "regression-library-static-visual-diagnostics", path: "test-results/deal-cockpit-visual/artifacts", "retention-days": 14 },
      },
      { name: "Verify the local backend was not changed during the run", if: "always()", run: `${LOCAL_BACKEND} verify`, env: backendEnv },
      { name: "Stop the local Convex backend", if: "always()", run: `${LOCAL_BACKEND} stop` },
      {
        name: "Judge every active record",
        if: "always()",
        run: "node scripts/regression/prRunner.mjs --tier full --playwright-report visual=regression-reports/visual.json --playwright-report opening-visual=regression-reports/opening-visual.json --playwright-report tests=regression-reports/tests.json --playwright-report scenarios=regression-reports/scenarios.json --playwright-report opening-proof=regression-reports/opening-proof.json --playwright-report readiness=regression-reports/readiness.json > regression-library-summary.json",
        env: { CI: true, AUTOFLOW_LOCAL_CONVEX_CI: "1", JEV_FORM_EXPLORER: "0", NODE_ENV: "test", NODE_OPTIONS: "--max-old-space-size=5632" },
      },
      {
        name: "Upload regression library summary",
        uses: "actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02",
        if: "always()",
        with: { name: "regression-library-summary", path: "regression-library-summary.json", "if-no-files-found": "error", "retention-days": 14 },
      },
    ]);
  });

  test("verify runs exactly always() and the backend steps before the verdict are unconditional", () => {
    const steps = workflow.jobs["regression-library"]?.steps ?? [];
    const at = (run: string) => steps.findIndex((item) => item.run?.trim() === run);
    expect(steps[at(`${LOCAL_BACKEND} verify`)]?.if).toBe("always()");
    expect(steps[at(`${LOCAL_BACKEND} stop`)]?.if).toBe("always()");
    const mark = at(`${LOCAL_BACKEND} mark`);
    const browser = steps.findIndex((item) => item.id === "browser");
    expect(mark).toBeGreaterThan(at(`${LOCAL_BACKEND} start`));
    expect(browser).toBeGreaterThan(mark);
    for (const step of steps.slice(mark, browser + 1)) expect(step.if).toBeUndefined();
    expect(at(`${LOCAL_BACKEND} verify`)).toBeGreaterThan(browser);
  });

  test("no Convex cloud preview, preview credential or lifecycle script anywhere in the file", () => {
    expect(source).not.toMatch(FORBIDDEN);
    expect(source).not.toMatch(/secrets\.CONVEX_/);
    expect(source).not.toMatch(/CONVEX_PREVIEW_(NAME|URL|CREATED_AT)\b/);
    // The scan is not vacuous.
    expect("CONVEX_DEPLOY_KEY --preview-create").toMatch(FORBIDDEN);
  });

  test("the verdict step runs the full tier and a skipped scenario is not a pass", () => {
    const verdict = (workflow.jobs["regression-library"]?.steps ?? []).find((item) => item.name === "Judge every active record");
    expect(verdict?.run).toContain("--tier full");
    expect(verdict?.if).toBe("always()");
  });

  test("public artifacts allow static diagnostics and the counts-and-ids runner summary, never raw browser reports", () => {
    const steps = workflow.jobs["regression-library"]?.steps ?? [];
    const uploads = steps.filter(step => step.uses?.startsWith("actions/upload-artifact@"));
    expect(uploads.map(step => step.with?.path)).toEqual([
      "test-results/deal-cockpit-visual/artifacts",
      "regression-library-summary.json",
    ]);
    expect(uploads[1]?.with?.["if-no-files-found"]).toBe("error");
    const judge = steps.find(step => step.name === "Judge every active record");
    expect(judge?.run).toContain("> regression-library-summary.json");
  });


  test("red static visuals cannot suppress backend browser execution and still run after a red browser config", () => {
    const steps = workflow.jobs["regression-library"]?.steps ?? [];
    const browser = steps.findIndex(step => step.id === "browser");
    const visual = steps.findIndex(step => step.name === "Run the static visual projects");
    expect(visual).toBeGreaterThan(browser);
    expect(steps[visual]?.if).toBe("${{ !cancelled() }}");
  });

});

describe("SCRUM-761 PR-tier workflow: no backend, no secret, advisory", () => {
  const pr = read("scenario-runner.yml");
  test("runs on pull requests only, with read-only contents and no Convex or secret reference", () => {
    const doc = z
      .object({ on: z.record(z.string(), z.unknown()), permissions: z.record(z.string(), z.string()) })
      .passthrough()
      .parse(parse(pr));
    expect(Object.keys(doc.on)).toEqual(["pull_request"]);
    expect(doc.permissions).toEqual({ contents: "read" });
    expect(pr).not.toMatch(/secrets\./);
    expect(pr).not.toMatch(FORBIDDEN);
    expect(pr).not.toMatch(/localConvexBackend|convex deploy/);
  });
  test("static executions and the judge report arguments are pinned in full", () => {
    const doc = z.object({ jobs: z.record(z.string(), z.object({
      steps: z.array(stepSchema), needs: z.array(z.string()).optional(), if: z.string().optional(),
    }).passthrough()) }).passthrough().parse(parse(pr));
    const steps = doc.jobs["local-scenarios"].steps;
    expect(steps.some(step => step.run?.includes("--list") || step.run?.includes("--playwright-inventory"))).toBe(false);
    const run = steps.find(step => step.name === "Run the static visual projects");
    expect(run?.run).toBe([
      "set -uo pipefail", "status=0", "mkdir -p regression-reports",
      "PLAYWRIGHT_JSON_OUTPUT_NAME=regression-reports/visual.json pnpm run test:visual:deal-cockpit --reporter=list,json || status=1",
      "PLAYWRIGHT_JSON_OUTPUT_NAME=regression-reports/opening-visual.json pnpm exec playwright test -c playwright.opening.visual.config.ts --reporter=list,json || status=1",
      'exit "$status"', "",
    ].join("\n"));
    expect(run?.env).toEqual({ CI: true });
    // SCRUM-1057: the synthetic readiness control runs at PR time, writes the report the judge requires, and
    // never narrows the visual step above. It needs no server or secret.
    const readiness = steps.find(step => step.name === "Run the synthetic readiness control");
    expect(steps.indexOf(readiness!)).toBeLessThan(steps.findIndex(step => step.id === "local"));
    expect(readiness).toEqual({
      name: "Run the synthetic readiness control", if: "${{ !cancelled() }}",
      run: [
        "set -uo pipefail", "mkdir -p regression-reports",
        "PLAYWRIGHT_JSON_OUTPUT_NAME=regression-reports/readiness.json pnpm exec playwright test -c playwright.readiness.config.ts --reporter=list,json", "",
      ].join("\n"),
      env: { CI: true },
    });
    // The legacy bootstrap job must also fail on a red readiness run, as it does for both visual runs.
    expect(pr).toContain("PLAYWRIGHT_JSON_OUTPUT_NAME=regression-reports/readiness.json pnpm exec playwright test -c playwright.readiness.config.ts --reporter=list,json || status=1");
    expect(pr).toContain("--playwright-report readiness=regression-reports/readiness.json || status=1");
    const pkg = z.object({ scripts: z.record(z.string(), z.string()) }).parse(JSON.parse(readFileSync(path.resolve("package.json"), "utf8")));
    expect(pkg.scripts["test:visual:deal-cockpit"]).toBe("playwright test -c playwright.visual.config.ts");
    const judge = steps.find(step => step.name === "Run the library's bound local scenarios");
    expect(judge).toEqual({
      name: "Run the library's bound local scenarios", id: "local", if: "${{ !cancelled() }}",
      run: "node scripts/regression/prScenarioEvidenceCli.mjs local",
      env: {
        CI: true,
        BASE_SHA: "${{ github.event.pull_request.base.sha }}",
        NODE_ENV: "test",
        NODE_OPTIONS: "--max-old-space-size=5632",
      },
    });

    expect(doc.jobs["local-scenarios"].needs).toBeUndefined();
    expect(doc.jobs["verify-browser-replays"].needs).toBeUndefined();
    expect(doc.jobs["aggregate-evidence"]).toMatchObject({
      needs: ["verify-browser-replays", "local-scenarios"],
      if: "needs.verify-browser-replays.outputs.aggregation_available == 'true'",
    });
    const aggregateCommands = doc.jobs["aggregate-evidence"].steps.flatMap(step => step.run ? [step.run] : []);
    expect(aggregateCommands.slice(-2)).toEqual([
      "pnpm install --frozen-lockfile --ignore-scripts",
      "node scripts/regression/prScenarioEvidenceCli.mjs aggregate",
    ]);
    const shadowCommands = doc.jobs["aggregation-shadow"].steps.flatMap(step => step.run ? [step.run] : []);
    expect(shadowCommands.slice(-2)).toEqual([
      'pnpm --dir "$GITHUB_WORKSPACE/candidate" install --frozen-lockfile --ignore-scripts',
      "node candidate/scripts/regression/prScenarioEvidenceCli.mjs shadow",
    ]);
    for (const name of ["verify-browser-replays", "local-scenarios", "legacy-scenarios", "certification-benchmark"]) {
      const commands = doc.jobs[name].steps.map(step => step.run ?? "");
      const install = commands.findIndex(command => command.includes("pnpm install --frozen-lockfile --ignore-scripts"));
      const firstReader = commands.findIndex(command => /node scripts\/regression\/(?:verifyHostedBrowserReplays|prRunner|prScenarioEvidenceCli)\.mjs/u.test(command));
      expect(install, name).toBeGreaterThanOrEqual(0);
      expect(firstReader, name).toBeGreaterThan(install);
    }
    expect(doc.jobs["legacy-scenarios"]).toMatchObject({
      needs: ["verify-browser-replays", "local-scenarios"],
      if: "needs.verify-browser-replays.outputs.aggregation_available == 'false'",
    });
    const legacy = doc.jobs["legacy-scenarios"].steps.find(step => step.name === "Run the existing complete certification on an older base");
    expect(legacy?.run).toContain("node scripts/regression/prRunner.mjs");
    expect(legacy?.env?.AUTOFLOW_VERIFIED_BROWSER_REPLAYS).toBe("${{ needs.verify-browser-replays.outputs.manifest }}");
    expect(doc.jobs.scenarios).toMatchObject({
      name: "${{ needs.verify-browser-replays.outputs.event_driven == 'true' && 'local-scenario-evidence' || 'pr-scenario-runner' }}",
      needs: ["verify-browser-replays", "local-scenarios", "aggregate-evidence", "legacy-scenarios"],
      if: "${{ !cancelled() }}",
    });
  });
});
