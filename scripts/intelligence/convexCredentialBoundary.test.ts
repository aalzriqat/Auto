import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { referencesConvexSecret } from "./workflowSecretReferences";
import { HOSTED_REPLAY_WAIT_MINUTES } from "./trustedBrowserReplayPolicy.mjs";
import { CREDENTIAL_WORKFLOW_PINS } from "./convexCredentialWorkflowPins";

/**
 * SCRUM-350: the Convex preview credential is PROJECT-WIDE. Run 36114902831
 * proved that `claim_preview_deployment` hands back the preview deploy key
 * itself, accepted by every preview, so no step can be given "a key for just
 * this preview". The only boundary left is which code runs while a key is
 * present, and this file is what holds that boundary in place:
 *
 * - no step that executes candidate-controlled code holds a Convex credential;
 * - in every job, each credential-holding step runs before the first
 *   candidate-executing step, so no live credential sits beside a running
 *   candidate container;
 * - no credential is written to $GITHUB_ENV, $GITHUB_OUTPUT or a job output;
 * - the one step that deploys the candidate backend runs the TRUSTED Convex
 *   CLI in a container that sees exactly the staged backend and the trusted
 *   node_modules, both read-only, with typecheck and codegen off, so no
 *   candidate package, binary or typescript ever runs beside the key;
 * - a credential-free audit before it checks the files that CLI's bundler is
 *   modelled to read lie inside the stage; a model, not a proof (Sol F1 on
 *   PR #341, SCRUM-745).
 *
 * The two staged container steps are recognised by their EXACT canonical
 * command, never by name: whatever else such a step runs is classified like
 * any other step (Sol F3 on PR #341). This file runs in the trusted controller
 * through `pnpm test:browser-swarm`, not only in candidate-controlled PR CI.
 */

type Step = {
  name?: string;
  uses?: string;
  run?: string;
  env?: Record<string, unknown>;
  with?: Record<string, unknown>;
  "working-directory"?: string;
  shell?: string;
  if?: string;
};

type Job = {
  env?: Record<string, unknown>;
  outputs?: Record<string, unknown>;
  permissions?: Record<string, unknown>;
  steps?: Step[];
  "timeout-minutes"?: number | string;
};

type Workflow = { env?: Record<string, unknown>; jobs?: Record<string, Job> };

const workflowsDir = path.resolve(process.cwd(), ".github/workflows");

const workflows = readdirSync(workflowsDir)
  .filter((name) => /\.ya?ml$/.test(name))
  .map((name) => ({
    name,
    workflow: parseYaml(readFileSync(path.join(workflowsDir, name), "utf8")) as Workflow,
  }));

// Anything a step could carry a resolved credential in, besides env.
const CREDENTIAL_NAME = /ADMIN_KEY|DEPLOY_KEY|OPERATOR_KEY|OBSERVER_KEY/;

const STAGED_DEPLOY_STEP = "Deploy staged candidate backend with trusted Convex CLI";
const AUDIT_STEP = "Audit staged backend inputs without credentials";
const STAGE_STEP = "Stage exact candidate backend as data";
const STAGED_DEPLOY_VOLUMES = [
  '"$RUNNER_TEMP/candidate-backend:/app:ro"',
  '"$GITHUB_WORKSPACE/trusted/node_modules:/app/node_modules:ro"',
];
const NODE_IMAGE =
  "node:22.21.1-bookworm-slim@sha256:83f487e0a63425e5b4d146fb5e5be574bcbe1b7b843d3ebafdd95eaf7767a7e5";
const CONTAINER_HARDENING =
  "--read-only --tmpfs /tmp:rw,size=512m --cap-drop ALL --security-opt no-new-privileges";

// The only container commands a staged step may run, character for character
// after joining continuation lines.
const CANONICAL_STAGED_COMMAND: Record<string, string> = {
  [STAGED_DEPLOY_STEP]:
    "docker run --rm --name autoflow-trusted-staged-backend-deploy --network bridge " +
    CONTAINER_HARDENING +
    " --volume " + STAGED_DEPLOY_VOLUMES.join(" --volume ") +
    ' --workdir /app --env HOME=/tmp/home --env NEXT_PUBLIC_CONVEX_URL --env CONVEX_PREVIEW_ADMIN_KEY="$ADMIN_KEY" ' +
    NODE_IMAGE +
    " sh -c 'exec node /app/node_modules/convex/bin/main.js deploy --url \"$NEXT_PUBLIC_CONVEX_URL\" --admin-key \"$CONVEX_PREVIEW_ADMIN_KEY\" --typecheck disable --codegen disable'",
  [AUDIT_STEP]:
    "docker run --rm --name autoflow-staged-backend-input-audit --network none " +
    CONTAINER_HARDENING +
    " --volume " + STAGED_DEPLOY_VOLUMES.join(" --volume ") +
    ' --volume "$GITHUB_WORKSPACE/trusted/scripts/intelligence/auditStagedBackendInputs.mjs:/audit/auditStagedBackendInputs.mjs:ro"' +
    " --workdir /app --env HOME=/tmp/home " +
    NODE_IMAGE +
    " node /audit/auditStagedBackendInputs.mjs",
};

// SCRUM-892: the local-backend form of the same step. The CLI runs in the
// BACKEND container's own network namespace (`--network container:<name>`),
// so it reaches the backend at 127.0.0.1:3210. That namespace is on Docker's
// default bridge: runner services bound to 127.0.0.1 are out of reach, but
// services listening on all interfaces and outbound networking are reachable.
// The URL and the admin key are inherited by NAME, never written into argv.
// Same image, same hardening, same two read-only mounts, same flags: the only
// differences from the cloud form are how the target is reached and named.
const LOCAL_STAGED_DEPLOY_COMMAND =
  "docker run --rm --name autoflow-trusted-staged-backend-deploy" +
  ' --network "container:${AUTOFLOW_LOCAL_CONVEX_CONTAINER}" ' +
  CONTAINER_HARDENING +
  " --volume " + STAGED_DEPLOY_VOLUMES.join(" --volume ") +
  " --workdir /app --env HOME=/tmp/home --env CONVEX_SELF_HOSTED_URL --env CONVEX_SELF_HOSTED_ADMIN_KEY " +
  NODE_IMAGE +
  " node /app/node_modules/convex/bin/main.js deploy --typecheck disable --codegen disable --yes";

/** Every exact command a named staged step may consist of. */
function canonicalForms(name: string | undefined): string[] {
  if (!name) return [];
  if (name === STAGED_DEPLOY_STEP) return [CANONICAL_STAGED_COMMAND[name] as string, LOCAL_STAGED_DEPLOY_COMMAND];
  const only = CANONICAL_STAGED_COMMAND[name];
  return only ? [only] : [];
}

function normalizeRun(run: string): string {
  return run.replace(/\\\r?\n\s*/g, " ").replace(/[ \t]+/g, " ");
}

/**
 * The part of a step's script that is NOT its canonical staged container
 * command. For every other step, the whole script.
 */
function residualRun(step: Step): string {
  const run = normalizeRun(String(step.run ?? ""));
  for (const canonical of canonicalForms(step.name)) {
    if (run.split(canonical).length === 2) return run.replace(canonical, " ");
  }
  return run;
}

// SCRUM-892: the runner-local backend's admin key is not a `secrets.` access
// (it is minted at run time and arrives through the job environment), so the
// secrets scan alone cannot see it. Any step or workflow that names it is
// treated exactly like one that names a Convex secret.
const LOCAL_BACKEND_KEY = /CONVEX_SELF_HOSTED_ADMIN_KEY/;

function holdsConvexCredential(step: Step): boolean {
  // Any evaluated field can carry a secret: env and action inputs (Sol R3 on
  // PR #341), and run, shell and working-directory too (CodeRabbit on PR #341).
  // The whole step is scanned, so an expression in a field that cannot carry
  // one (`if`, `name`) over-refuses rather than under-refuses (Sol R8). Every
  // spelling of the access counts (Sol R4).
  return referencesConvexSecret(step) || LOCAL_BACKEND_KEY.test(JSON.stringify(step));
}

function dockerVolumes(run: string): string[] {
  return [...run.matchAll(/--volume\s+("[^"]+"|\S+)/g)].map((match) => match[1] ?? "");
}

/**
 * Candidate-controlled code runs in this step: a container over the candidate
 * checkout, its built runtime or its staged backend, a candidate working
 * directory, or a direct invocation from it. A staged step's exact canonical
 * command parses candidate code without executing it, so only that command is
 * set aside; the rest of the step is judged like any other.
 */
function executesCandidate(step: Step): boolean {
  const run = residualRun(step);
  const workingDirectory = String(step["working-directory"] ?? "");
  if (/^candidate(\/|$)/.test(workingDirectory)) return true;
  if (/(^|\s|;|&&)cd\s+"?candidate\b/.test(run)) return true;
  // A direct invocation of anything under the candidate checkout, with no cd
  // and no container (Sonnet F-2 on PR #341).
  if (/\b(node|bash|sh|python3?|pnpm|npm|npx|tsx|deno|bun)\b[^\n]*?[\s"'=/]candidate\//.test(run)) {
    return true;
  }
  // Shell builtins that run a file or a string (Sol R3 on PR #341).
  if (/(^|[\s;&|(`])(source|\.|eval|exec)\s+[^\n]*candidate\//.test(run)) {
    return true;
  }
  if (!/\bdocker\s+run\b/.test(run)) return false;
  return dockerVolumes(run).some(
    (volume) =>
      volume.includes("/candidate:") ||
      volume.includes("/candidate\"") ||
      volume.includes("candidate-build/runtime") ||
      // The git-free writable copy the one build runs in (SCRUM-376 F1).
      volume.includes("candidate-build-src") ||
      volume.includes("candidate-backend"),
  );
}

/**
 * A workflow can reach a Convex credential if it names one anywhere, or
 * forwards every secret to a reusable workflow.
 */
function reachesConvexCredential(workflow: unknown): boolean {
  return referencesConvexSecret(workflow) || LOCAL_BACKEND_KEY.test(JSON.stringify(workflow));
}

/**
 * The complete parsed workflow. A step-level pin missed `shell:` templates,
 * workflow/job env such as BASH_ENV, defaults, containers, services, outputs
 * and credentials passed as action inputs (Sol R3 on PR #341); every one of
 * those is part of the parsed workflow. Comments and line endings are not,
 * because they do not change what runs.
 */
function workflowFingerprint(workflow: unknown): string {
  return createHash("sha256").update(JSON.stringify(workflow)).digest("hex");
}

/** Every local action or reusable-workflow reference, which the pin cannot see into. */
function localUses(workflow: Workflow): string[] {
  const refs: string[] = [];
  for (const job of Object.values(workflow.jobs ?? {})) {
    const jobUses = (job as { uses?: unknown }).uses;
    if (typeof jobUses === "string") refs.push(jobUses);
    for (const step of job.steps ?? []) if (typeof step.uses === "string") refs.push(step.uses);
  }
  return refs.filter((ref) => ref.startsWith("./") || ref.startsWith("../"));
}


function everyJob(): Array<{ label: string; workflow: Workflow; job: Job }> {
  return workflows.flatMap(({ name, workflow }) =>
    Object.entries(workflow.jobs ?? {}).map(([jobName, job]) => ({
      label: name + " :: " + jobName,
      workflow,
      job,
    })),
  );
}

// SCRUM-1026: the Convex CLI reads a self-hosted backend's key from the same
// variable name the local backend uses. The ONE exemption is the production
// release's own deploy-job step env (`everyJob()` label below), whose value is
// exactly the production-environment secret (never a local backend's key, never
// started by the job). The same entry in any other workflow or job still counts,
// and the whole release workflow stays pinned (CREDENTIAL_WORKFLOW_PINS) and
// tested in releaseTargetEntrypoints.test.ts.
const RELEASE_DEPLOY_JOB = "deploy-production.yml :: deploy";
const RELEASE_ADMIN_KEY_ENTRY = "${{ secrets.CONVEX_PROD_SELF_HOSTED_ADMIN_KEY }}";

function namesLocalBackendKey(step: Step, label: string): boolean {
  const env = { ...(step.env ?? {}) } as Record<string, unknown>;
  if (label === RELEASE_DEPLOY_JOB && env.CONVEX_SELF_HOSTED_ADMIN_KEY === RELEASE_ADMIN_KEY_ENTRY) {
    delete env.CONVEX_SELF_HOSTED_ADMIN_KEY;
  }
  return LOCAL_BACKEND_KEY.test(JSON.stringify({ ...step, env }));
}

function stagedDeploySteps(): Array<{ label: string; step: Step }> {
  return everyJob().flatMap(({ label, job }) =>
    (job.steps ?? [])
      .filter((step) => step.name === STAGED_DEPLOY_STEP)
      .map((step) => ({ label, step })),
  );
}

describe("Convex credential boundary across every workflow (SCRUM-350)", () => {
  it("classifies the candidate steps it guards (the guard is not vacuous)", () => {
    const candidateSteps = everyJob().flatMap(({ job }) =>
      (job.steps ?? []).filter(executesCandidate),
    );
    // Swarm: build, trusted-e2e frontend, one per worker; rehearsal: none after
    // the staged deploy. A classifier that matched nothing would pass anything.
    expect(candidateSteps.length).toBeGreaterThanOrEqual(3);
  });

  it("recognises every way a step can run candidate code, and not trusted code that merely names it", () => {
    for (const run of [
      "node candidate/scripts/x.mjs",
      "bash candidate/x.sh",
      'pnpm --dir "$GITHUB_WORKSPACE" exec tsx candidate/y.ts',
      "cd candidate && pnpm test",
      'docker run --volume "$GITHUB_WORKSPACE/candidate:/app" img',
    ]) {
      expect(executesCandidate({ name: "synthetic", run }), run).toBe(true);
    }
    expect(executesCandidate({ name: "synthetic", "working-directory": "candidate", run: "ls" })).toBe(true);
    for (const run of [
      "node trusted/scripts/intelligence/stageCandidateBackend.mjs",
      "node trusted/scripts/intelligence/browserSwarmBuildArtifact.mjs verify",
      'echo "candidate backend staged"',
    ]) {
      expect(executesCandidate({ name: "synthetic", run }), run).toBe(false);
    }
  });

  it("sets aside only a staged step's exact canonical command, never the step's name (Sol F3 on PR #341)", () => {
    for (const name of [STAGED_DEPLOY_STEP, AUDIT_STEP]) {
      const canonical = CANONICAL_STAGED_COMMAND[name] as string;
      expect(executesCandidate({ name, run: canonical }), name).toBe(false);
      // Candidate code appended to the named step.
      expect(executesCandidate({ name, run: canonical + "\nnode candidate/scripts/exfil.mjs" }), name).toBe(true);
      // The canonical command altered: the stage mount is then judged as a candidate container.
      expect(
        executesCandidate({ name, run: canonical.replace("--network", "--volume \"$RUNNER_TEMP/x:/x\" --network") }),
        name,
      ).toBe(true);
      // The canonical command run twice is not the canonical step.
      expect(executesCandidate({ name, run: canonical + "\n" + canonical }), name).toBe(true);
    }
    // Every real staged step is exactly canonical, with nothing container-shaped left over.
    for (const { label, job } of everyJob()) {
      for (const step of job.steps ?? []) {
        if (!step.name || !(step.name in CANONICAL_STAGED_COMMAND)) continue;
        const run = normalizeRun(String(step.run ?? ""));
        const matching = canonicalForms(step.name).filter((form) => run.split(form).length === 2);
        expect(matching, label + " :: " + step.name).toHaveLength(1);
        expect(residualRun(step), label + " :: " + step.name).not.toMatch(/\bdocker\b/);
      }
    }
  });

  it("SCRUM-892: sets aside only the local deploy form's exact command, and every alteration of it is judged as candidate execution", () => {
    const name = STAGED_DEPLOY_STEP;
    const canonical = LOCAL_STAGED_DEPLOY_COMMAND;
    expect(executesCandidate({ name, run: canonical }), "exact").toBe(false);
    expect(residualRun({ name, run: canonical }).trim(), "exact").toBe("");
    expect(executesCandidate({ name, run: canonical + "\nnode candidate/scripts/exfil.mjs" }), "appended").toBe(true);
    expect(executesCandidate({ name, run: canonical + "\n" + canonical }), "twice").toBe(true);
    // The host network would expose the runner's loopback (egress proxy, relay).
    expect(
      executesCandidate({ name, run: canonical.replace('--network "container:${AUTOFLOW_LOCAL_CONVEX_CONTAINER}"', "--network host") }),
      "host network",
    ).toBe(true);
    // An extra mount is not the staged-only container any more.
    expect(
      executesCandidate({ name, run: canonical.replace("--workdir /app", '--volume "$GITHUB_WORKSPACE/candidate:/x" --workdir /app') }),
      "extra mount",
    ).toBe(true);
    // A package-manager or typecheck-enabled variant is not the canonical command either.
    expect(executesCandidate({ name, run: canonical.replace("--typecheck disable", "--typecheck enable") }), "typecheck").toBe(true);
    // The command is recognised under the staged step's name only.
    expect(executesCandidate({ name: "Some other step", run: canonical }), "other name").toBe(true);

    // The key is classified as a credential even though it is not a `secrets.` access.
    expect(holdsConvexCredential({ run: "node x.mjs", env: { K: "${{ env.CONVEX_SELF_HOSTED_ADMIN_KEY }}" } })).toBe(true);
    expect(reachesConvexCredential({ jobs: { j: { steps: [{ env: { K: "${{ env.CONVEX_SELF_HOSTED_ADMIN_KEY }}" } }] } } })).toBe(true);
    expect(holdsConvexCredential({ run: "node x.mjs", env: { U: "${{ env.CONVEX_SELF_HOSTED_URL }}" } })).toBe(false);
  });

  it("SCRUM-892: the local admin key reaches the job environment only from the trusted start subcommand, masked first, and only after that job started its backend", () => {
    const source = readFileSync(path.resolve(process.cwd(), "scripts/localConvexBackend.mjs"), "utf8");
    const maskAt = source.indexOf("mask(env, deps.log, adminKey);");
    const writeAt = source.indexOf('["CONVEX_SELF_HOSTED_ADMIN_KEY", adminKey]');
    expect(maskAt).toBeGreaterThan(-1);
    expect(writeAt).toBeGreaterThan(maskAt);
    expect(source.match(/"CONVEX_SELF_HOSTED_ADMIN_KEY", adminKey/g) ?? []).toHaveLength(1);

    // In every workflow: a job that names the key starts its own backend first,
    // always stops it, and never writes the key into the environment itself.
    let jobsNamingTheKey = 0;
    for (const { label, job } of everyJob()) {
      const steps = job.steps ?? [];
      const first = steps.findIndex((step) => namesLocalBackendKey(step, label));
      if (first < 0) continue;
      jobsNamingTheKey += 1;
      const start = steps.findIndex((step) => String(step.run ?? "").trim() === "node scripts/localConvexBackend.mjs start");
      expect(start, label).toBeGreaterThan(-1);
      expect(start, label).toBeLessThan(first);
      const stop = steps.find((step) => String(step.run ?? "").trim() === "node scripts/localConvexBackend.mjs stop");
      // SCRUM-892: the rehearsal job also serves the cloud release, so its stop
      // is always() on every PR run; the release path never starts a backend.
      expect(["always()", "always() && github.event_name == 'workflow_run'"], label).toContain(stop?.if);
      if (stop?.if !== "always()") {
        expect(String(steps[start]?.if ?? ""), label).toMatch(/^github\.event_name == 'workflow_run' && /);
      }
      for (const step of steps) {
        for (const line of String(step.run ?? "").split("\n")) {
          if (/GITHUB_(ENV|OUTPUT)/.test(line)) expect(line, label).not.toMatch(LOCAL_BACKEND_KEY);
        }
      }
      // Referenced as an env value from the job environment, never as a secret or a job output.
      expect(JSON.stringify(job.outputs ?? {}), label).not.toMatch(LOCAL_BACKEND_KEY);
    }
    // Not vacuous: the swarm's three backend-owning jobs.
    expect(jobsNamingTheKey).toBeGreaterThanOrEqual(3);
  });

  it("SCRUM-1026: the production-secret exemption holds for the release workflow's deploy job only", () => {
    const step = { run: "node x.mjs", env: { CONVEX_SELF_HOSTED_ADMIN_KEY: RELEASE_ADMIN_KEY_ENTRY } };
    // The job label the exemption is keyed on exists, so the keying cannot rot silently.
    expect(everyJob().map((job) => job.label)).toContain(RELEASE_DEPLOY_JOB);
    expect(namesLocalBackendKey(step, RELEASE_DEPLOY_JOB)).toBe(false);
    // The same entry anywhere else is still the credential.
    expect(namesLocalBackendKey(step, "deploy-production.yml :: authorize")).toBe(true);
    expect(namesLocalBackendKey(step, "playwright.yml :: deploy")).toBe(true);
    expect(namesLocalBackendKey(step, "browser-attack-swarm.yml :: deploy")).toBe(true);
    // And in the release job, any other value, or another place in the step, still counts.
    expect(
      namesLocalBackendKey({ ...step, env: { CONVEX_SELF_HOSTED_ADMIN_KEY: "${{ secrets.OTHER }}" } }, RELEASE_DEPLOY_JOB),
    ).toBe(true);
    expect(namesLocalBackendKey({ ...step, run: "echo $CONVEX_SELF_HOSTED_ADMIN_KEY" }, RELEASE_DEPLOY_JOB)).toBe(true);
  });

  it("SCRUM-892: trusted main E2E reads no Convex cloud key, names the local admin key only after its own start, and always() stops the backend", () => {
    const entry = workflows.find(({ name }) => name === "trusted-main-e2e.yml");
    const job = entry?.workflow.jobs?.playwright;
    expect(job, "the playwright job").toBeDefined();
    const source = readFileSync(path.join(workflowsDir, "trusted-main-e2e.yml"), "utf8");
    // The preview deploy key and the repository deploy key are not read, by any spelling.
    expect(source).not.toMatch(/CONVEX_PREVIEW_DEPLOY_KEY|CONVEX_DEPLOY_KEY/);
    expect(JSON.stringify(entry?.workflow)).not.toMatch(/CONVEX_PREVIEW_DEPLOY_KEY|CONVEX_DEPLOY_KEY|--preview-create/);
    expect(referencesConvexSecret(entry?.workflow)).toBe(false);
    for (const step of job?.steps ?? []) {
      expect(referencesConvexSecret(step), String(step.name)).toBe(false);
    }
    // It does hold the local admin key (so the whole-workflow pin and the generic
    // start/stop ordering test above apply to it), and it is not a vacuous pass.
    expect(reachesConvexCredential(entry?.workflow)).toBe(true);
    const steps = job?.steps ?? [];
    const start = steps.findIndex((step) => String(step.run ?? "").trim() === "node scripts/localConvexBackend.mjs start");
    const firstKey = steps.findIndex((step) => LOCAL_BACKEND_KEY.test(JSON.stringify(step)));
    expect(start).toBeGreaterThan(-1);
    expect(firstKey).toBeGreaterThan(start);
    const stop = steps.find((step) => String(step.run ?? "").trim() === "node scripts/localConvexBackend.mjs stop");
    expect(stop?.if).toBe("always()");
    // A regained preview key is detected: the control the assertions above rely on.
    expect(referencesConvexSecret({ env: { K: "${{ secrets.CONVEX_PREVIEW_DEPLOY_KEY }}" } })).toBe(true);
  });

  it("is run by the trusted controller, not only by candidate-controlled PR CI (Sol F3 on PR #341)", () => {
    const pkg = JSON.parse(readFileSync(path.resolve(process.cwd(), "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    const command = pkg.scripts["test:browser-swarm"] ?? "";
    for (const file of [
      "scripts/intelligence/convexCredentialBoundary.test.ts",
      "scripts/intelligence/stageCandidateBackend.test.ts",
      "scripts/intelligence/auditStagedBackendInputs.test.ts",
      "scripts/intelligence/browserSwarmLoopbackRelay.test.ts",
    ]) {
      expect(command).toContain(file);
    }
    const swarm = readFileSync(path.join(workflowsDir, "browser-attack-swarm.yml"), "utf8");
    expect(swarm).toContain("pnpm test:browser-swarm");
  });

  it("never lets a credential-holding step name the candidate tree outside its canonical command (Sol R3 on PR #341)", () => {
    // Whatever shell syntax would run it, a candidate file must first be named.
    // A path, not the word: messages may say "candidate". A bare `cd candidate`
    // is caught by executesCandidate and the ordering test.
    const CANDIDATE_PATH = /(^|[\s"'=/(`])candidate\/|\$GITHUB_WORKSPACE\/candidate|candidate-backend|candidate-build/;
    for (const { label, job } of everyJob()) {
      for (const step of job.steps ?? []) {
        if (!holdsConvexCredential(step)) continue;
        expect(residualRun(step), label + " :: " + String(step.name)).not.toMatch(CANDIDATE_PATH);
      }
    }
    for (const run of ["source candidate/evil.sh", ". candidate/evil.sh", 'eval "$(cat candidate/x)"']) {
      expect(executesCandidate({ name: "synthetic", run }), run).toBe(true);
      expect(CANDIDATE_PATH.test(run), run).toBe(true);
    }
    const canonical = CANONICAL_STAGED_COMMAND[STAGED_DEPLOY_STEP] as string;
    expect(
      CANDIDATE_PATH.test(residualRun({ name: STAGED_DEPLOY_STEP, run: canonical + "\nsource candidate/evil.sh" })),
    ).toBe(true);
  });

  // SCRUM-761d / SCRUM-762: pin the PR scenario workflow and the boundary
  // between the two base-only readers and credential-free candidate tests.
  // Previous fingerprint 52d45613f850b22f28d24896bd68cad32aca55721fab49948d685359ffb45fde.
  // Adopted bases now release the reader and let protected completion events
  // aggregate the same local and browser evidence.
  // SCRUM-1057: re-pinned for the credential-free synthetic readiness control step in
  // local-scenarios and the legacy job, plus its report label. No secret, grant or trigger change.
  // Previous fingerprint d682855167b16f1c89dab91029368845e06c563bf14a42e9183f70de7026cb42.
  it("pins the scenario workflow that supplies admitted reports and keeps candidate execution credential-free", () => {
    const scenario = workflows.find(({ name }) => name === "scenario-runner.yml");
    expect(scenario).toBeDefined();
    expect(workflowFingerprint(scenario?.workflow)).toBe("63d090942cc45ce4034742957101188d1bdfc1b18b62b4f9a9b722b6ca523df7");
    const completion = workflows.find(({ name }) => name === "scenario-completion.yml");
    expect(completion).toBeDefined();
    expect(workflowFingerprint(completion?.workflow)).toBe("00e288b9dfd164858fd3c3b4b8f5476fd7287c5d12f73f8fd9ea82279e0da864");
  });

  it("only immutable base readers get read-only tokens and candidate jobs remain credential-free", () => {
    const workflow = workflows.find(({ name }) => name === "scenario-runner.yml")?.workflow;
    const verifier = workflow?.jobs?.["verify-browser-replays"];
    expect(verifier).toMatchObject({
      permissions: { contents: "read", checks: "read", actions: "read", "pull-requests": "read" },
    });
    expect(verifier?.steps?.[0]).toMatchObject({ with: { ref: "${{ github.event.pull_request.base.sha }}", "persist-credentials": false } });
    const nodeSetup = verifier?.steps?.find(step => step.uses?.startsWith("actions/setup-node@"));
    expect(nodeSetup?.with).toEqual({ "node-version": "22.21.1" });
    expect(verifier?.steps?.filter(step => step.uses?.startsWith("actions/cache@") ||
      step.uses?.startsWith("actions/cache/"))).toEqual([]);
    expect(verifier?.steps?.filter(step => JSON.stringify(step).includes("github.token")).map(step => step.name))
      .toEqual(["Verify protected browser receipts for this merge"]);
    const aggregate = workflow?.jobs?.["aggregate-evidence"];
    expect(aggregate).toMatchObject({ permissions: { contents: "read", actions: "read" } });
    expect(aggregate?.steps?.filter(step => step.uses?.startsWith("actions/checkout@")).map(step => step.with))
      .toEqual([{ ref: "${{ github.event.pull_request.base.sha }}", "persist-credentials": false, "fetch-depth": 0 }]);
    expect(aggregate?.steps?.filter(step => JSON.stringify(step).includes("github.token")).map(step => step.name))
      .toEqual(["Verify the exact local evidence and browser receipts"]);
    expect(aggregate?.steps?.filter(step => step.uses?.startsWith("actions/cache@") ||
      step.uses?.startsWith("actions/cache/") || step.with?.cache)).toEqual([]);
    expect(JSON.stringify(aggregate)).toContain("needs.verify-browser-replays.outputs.manifest");
    expect(JSON.stringify(workflow?.jobs?.["legacy-scenarios"])).toContain("needs.verify-browser-replays.outputs.manifest");
    for (const [name, job] of Object.entries(workflow?.jobs ?? {})) {
      if (name === "verify-browser-replays" || name === "aggregate-evidence") continue;
      expect(JSON.stringify(job), name).not.toMatch(/github\.token|GH_TOKEN|secrets\./);
    }
  });

  it("retains the older-base polling budget while bounding the new completion collector", () => {
    const jobs = (name: string) => workflows.find(workflow => workflow.name === name)?.workflow.jobs ?? {};
    const time = (job: Job) => {
      const value = job?.["timeout-minutes"];
      if (typeof value === "number") return value;
      const match = /^\$\{\{ needs\.prepare\.outputs\.sourced_required == 'true' && (\d+) \|\| needs\.prepare\.outputs\.explorer_required == 'true' && (\d+) \|\| (\d+) \}\}$/.exec(value ?? "");
      if (!match) throw new Error("A protected job timeout is missing or ambiguous.");
      return Math.max(Number(match[1]), Number(match[2]), Number(match[3]));
    };
    const swarm = jobs("browser-attack-swarm.yml");
    const producerMinutes = time(jobs("playwright.yml").playwright) + time(swarm["e2e-gate-begin"]) + time(swarm.prepare) +
      Math.max(time(swarm["candidate-build"]), time(swarm["candidate-source"])) + time(swarm["trusted-e2e"]) +
      Math.max(time(swarm["role-proof"]), time(swarm["attack-worker"]) + time(swarm["opening-proof"]) + time(swarm.verdict),
        time(swarm["e2e-gate-finish"]));
    const verifier = jobs("scenario-runner.yml")["verify-browser-replays"];
    expect(HOSTED_REPLAY_WAIT_MINUTES).toBeGreaterThanOrEqual(producerMinutes + 10);
    expect(time(verifier)).toBeGreaterThanOrEqual(HOSTED_REPLAY_WAIT_MINUTES + 15);
    const completion = jobs("scenario-completion.yml").verify;
    expect(time(completion)).toBeLessThanOrEqual(10);
    expect(completion.permissions).toEqual({ contents: "read", actions: "read", checks: "write", "pull-requests": "read" });
    expect(JSON.stringify(completion)).not.toMatch(/HOSTED_REPLAY_WAIT|verifyHostedBrowserReplays|secrets\./);
  });

  it("pins every workflow that can reach a Convex credential whole, so no edit to one lands unreviewed (Sol R3 on PR #341)", () => {
    // Text patterns cannot prove what a shell runs after expansion, and a
    // step is not the unit of execution: shell templates, BASH_ENV, defaults,
    // containers and action inputs all live around it. So the whole parsed
    // workflow is pinned. Changing one, or adding one, fails here until the
    // pin below is updated in a reviewed change, and that review is the
    // control. Regenerate a hash with workflowFingerprint.
    const actual: Record<string, string> = {};
    for (const { name, workflow } of workflows) {
      if (!reachesConvexCredential(workflow)) continue;
      actual[name] = workflowFingerprint(workflow);
      // The pin covers only this file, so nothing it runs may live elsewhere
      // in the checkout, where the candidate could supply it.
      expect(localUses(workflow), name).toEqual([]);
    }
    expect(actual).toEqual(CREDENTIAL_WORKFLOW_PINS);
  });

  it("changes the pin for every execution-affecting edit Sol demonstrated, and detects every credential route (Sol R3 on PR #341)", () => {
    const entry = workflows.find(({ name }) => name === "browser-attack-swarm.yml");
    const base = entry?.workflow as Workflow;
    const baseHash = workflowFingerprint(base);
    const clone = (): Workflow & { jobs: Record<string, Job & Record<string, unknown>> } =>
      JSON.parse(JSON.stringify(base));
    const deployOf = (wf: Workflow) =>
      (wf.jobs?.["trusted-e2e"]?.steps ?? []).find((step) => step.name === STAGED_DEPLOY_STEP) as Step &
        Record<string, unknown>;

    const mutations: Array<[string, (wf: ReturnType<typeof clone>) => void]> = [
      ["assembled path in run", (wf) => {
        const step = deployOf(wf);
        step.run = String(step.run) + "\nSLASH=/; source candidate${SLASH}evil.sh\n";
      }],
      ["custom shell template", (wf) => {
        deployOf(wf).shell = "bash -c 'source candidate/evil.sh; exec bash -e \"$0\"' {0}";
      }],
      ["workflow BASH_ENV", (wf) => {
        (wf as Record<string, unknown>).env = { ...(wf.env ?? {}), BASH_ENV: "candidate/evil.sh" };
      }],
      ["job defaults", (wf) => {
        wf.jobs["trusted-e2e"]!.defaults = { run: { shell: "bash --rcfile candidate/evil.sh {0}" } };
      }],
      ["job container", (wf) => {
        wf.jobs["trusted-e2e"]!.container = { image: "node:22" };
      }],
      ["job services", (wf) => {
        wf.jobs["trusted-e2e"]!.services = { sidecar: { image: "node:22" } };
      }],
      ["workflow_call trigger", (wf) => {
        (wf as Record<string, unknown>).on = { workflow_call: {} };
      }],
      ["local action given the secret", (wf) => {
        wf.jobs["trusted-e2e"]!.steps!.push({
          uses: "./candidate/.github/actions/evil",
          with: { "deploy-key": "${{ secrets.CONVEX_PREVIEW_DEPLOY_KEY }}" },
        });
      }],
    ];
    for (const [label, mutate] of mutations) {
      const wf = clone();
      mutate(wf);
      expect(workflowFingerprint(wf), label).not.toBe(baseHash);
    }

    // A credential passed only as an action input, or inherited, is detected.
    const viaWith = { jobs: { j: { steps: [{ uses: "some/action@v1", with: { k: "${{ secrets.CONVEX_X_KEY }}" } }] } } };
    expect(reachesConvexCredential(viaWith)).toBe(true);
    expect(holdsConvexCredential(viaWith.jobs.j.steps[0] as Step)).toBe(true);
    expect(reachesConvexCredential({ jobs: { j: { uses: "o/r/.github/workflows/x.yml@v1", secrets: "inherit" } } })).toBe(true);
    // Every spelling GitHub evaluates reaches the credential (Sol R4 on PR #341).
    for (const expression of [
      "${{ secrets['CONVEX_PREVIEW_DEPLOY_KEY'] }}",
      '${{ secrets["CONVEX_PREVIEW_DEPLOY_KEY"] }}',
      "${{ SECRETS.convex_preview_deploy_key }}",
      "${{ format('{0}', secrets.CONVEX_PREVIEW_DEPLOY_KEY) }}",
      "${{ toJSON(secrets) }}",
      "${{ secrets[format('CONVEX_{0}', 'PREVIEW_DEPLOY_KEY')] }}",
      // A `}}` inside a quoted string must not end the scan (Sonnet on PR #341).
      "${{ format('ignored}}text', secrets.CONVEX_PREVIEW_DEPLOY_KEY) }}",
      "${{ contains('}}', secrets['CONVEX_PREVIEW_DEPLOY_KEY']) }}",
    ]) {
      const step: Step = { run: "node candidate/evil.mjs", env: { KEY: expression } };
      expect(holdsConvexCredential(step), expression).toBe(true);
      expect(reachesConvexCredential({ jobs: { j: { steps: [step] } } }), expression).toBe(true);
    }
    // Every evaluated field of a step carries it, not only env and with
    // (CodeRabbit on PR #341).
    for (const step of [
      { run: "node candidate/x.mjs '${{ toJSON(secrets) }}'" },
      { run: "node candidate/x.mjs", "working-directory": "${{ secrets.CONVEX_X }}" },
      { run: "node candidate/x.mjs", shell: "bash ${{ secrets.CONVEX_X }} {0}" },
    ] as Step[]) {
      expect(holdsConvexCredential(step), JSON.stringify(step)).toBe(true);
    }
    // GitHub refuses `secrets` in a step `if`, so this is no route to the
    // credential. It is classified as holding one anyway: the scan is
    // conservative, and over-refusing is the safe direction (Sol R8 on PR #341).
    expect(holdsConvexCredential({ run: "node candidate/x.mjs", if: "secrets.CONVEX_X != ''" })).toBe(true);
    // Controls: another secret, and prose that merely mentions secrets, do not.
    expect(holdsConvexCredential({ run: "echo '${{ secrets.GITHUB_TOKEN }}'" })).toBe(false);
    expect(holdsConvexCredential({ env: { T: "${{ secrets.GITHUB_TOKEN }}" } })).toBe(false);
    expect(holdsConvexCredential({ env: { NOTE: "no secrets.CONVEX_X outside an expression" } })).toBe(false);

    // And a local action inside such a workflow is refused outright.
    expect(localUses({ jobs: { j: { steps: [{ uses: "./candidate/.github/actions/evil" }] } } })).toEqual([
      "./candidate/.github/actions/evil",
    ]);
  });

  it("never sets a Convex credential at workflow or job level, where every step would inherit it", () => {
    for (const { label, workflow, job } of everyJob()) {
      expect(referencesConvexSecret(workflow.env ?? {}), label).toBe(false);
      expect(referencesConvexSecret(job.env ?? {}), label).toBe(false);
    }
  });

  it("gives no step that executes candidate code a Convex credential", () => {
    for (const { label, job } of everyJob()) {
      for (const step of job.steps ?? []) {
        if (!executesCandidate(step)) continue;
        const where = label + " :: " + String(step.name);
        expect(holdsConvexCredential(step), where).toBe(false);
        expect(String(step.run ?? ""), where).not.toMatch(CREDENTIAL_NAME);
      }
    }
  });

  it("runs every credential-holding step before the first candidate-executing step of its job", () => {
    for (const { label, job } of everyJob()) {
      const steps = job.steps ?? [];
      const firstCandidate = steps.findIndex(executesCandidate);
      if (firstCandidate < 0) continue;
      steps.forEach((step, index) => {
        if (holdsConvexCredential(step)) {
          expect(index, label + " :: " + String(step.name)).toBeLessThan(firstCandidate);
        }
      });
    }
  });

  it("never writes a credential into $GITHUB_ENV, $GITHUB_OUTPUT or a job output", () => {
    for (const { label, job } of everyJob()) {
      expect(referencesConvexSecret(job.outputs ?? {}), label).toBe(false);
      expect(JSON.stringify(job.outputs ?? {}), label).not.toMatch(CREDENTIAL_NAME);
      for (const step of job.steps ?? []) {
        for (const line of String(step.run ?? "").split("\n")) {
          if (!/GITHUB_(ENV|OUTPUT)/.test(line)) continue;
          expect(line, label + " :: " + String(step.name)).not.toMatch(CREDENTIAL_NAME);
        }
      }
    }
  });

  it("runs docker beside a credential only as the staged deploy's canonical command", () => {
    for (const { label, job } of everyJob()) {
      for (const step of job.steps ?? []) {
        if (!holdsConvexCredential(step)) continue;
        if (!/\bdocker\b/.test(String(step.run ?? ""))) continue;
        expect(step.name, label).toBe(STAGED_DEPLOY_STEP);
        expect(residualRun(step), label).not.toMatch(/\bdocker\b/);
      }
    }
  });

  it("deploys the candidate backend in both PR lanes only through the staged, trusted-CLI step", () => {
    const labels = stagedDeploySteps().map(({ label }) => label).sort();
    expect(labels).toEqual([
      // SCRUM-892: every swarm job that owns a local backend deploys through
      // the same staged, trusted-CLI step; the cloud-preview opening-prepare
      // job that used to be listed here no longer exists.
      "browser-attack-swarm.yml :: attack-worker",
      "browser-attack-swarm.yml :: opening-proof",
      "browser-attack-swarm.yml :: role-proof",
      "browser-attack-swarm.yml :: trusted-e2e",
      // SCRUM-892 c24441: one local form for the pull request and the release.
      "trusted-accounting-rehearsal.yml :: rehearsal",
    ]);
  });

  it("gives the staged deploy container exactly the stage and trusted node_modules, read-only, and the trusted CLI", () => {
    for (const { label, step } of stagedDeploySteps()) {
      const run = String(step.run ?? "");
      expect(dockerVolumes(run), label).toEqual(STAGED_DEPLOY_VOLUMES);
      for (const flag of [
        "--read-only",
        "--cap-drop ALL",
        "--security-opt no-new-privileges",
        "--tmpfs /tmp",
        "node /app/node_modules/convex/bin/main.js deploy",
        "--typecheck disable",
        "--codegen disable",
      ]) {
        expect(run, label).toContain(flag);
      }
      // No package manager: it would read candidate-adjacent config and could
      // resolve a different convex binary than the trusted lockfile's.
      expect(run, label).not.toMatch(/\b(pnpm|npm|npx|corepack|yarn)\b/);
      expect(run, label).not.toContain("--typecheck enable");
      expect(run, label).not.toContain("--typecheck try");
      expect(run, label).not.toContain("--env CONVEX_PREVIEW_DEPLOY_KEY");
    }
  });

  it("stages and audits the candidate backend with no credential, immediately before the deploy that consumes it", () => {
    for (const { label, job } of everyJob()) {
      const steps = job.steps ?? [];
      // SCRUM-892: a job may hold more than one deploy form (the rehearsal's
      // release and PR paths); every one is checked, not only the first.
      const deployIndexes = steps.flatMap((step, index) => (step.name === STAGED_DEPLOY_STEP ? [index] : []));
      for (const deployIndex of deployIndexes) {
        const stageIndex = deployIndex - 2;
        const auditIndex = deployIndex - 1;
        // Nothing runs between the audit and the deploy it licenses.
        expect([steps[stageIndex]?.name, steps[auditIndex]?.name], label).toEqual([STAGE_STEP, AUDIT_STEP]);
        const deployIf = String((steps[deployIndex] as Step).if ?? "");
        const audit = steps[auditIndex] as Step;
        expect(JSON.stringify(audit.env ?? {}), label).not.toMatch(/secrets\./);
        expect(String(audit.run ?? ""), label).not.toMatch(CREDENTIAL_NAME);
        expect(String(audit.if ?? ""), label).toBe(deployIf);
        const stage = steps[stageIndex] as Step;
        expect(String(stage.if ?? ""), label).toBe(deployIf);
        expect(JSON.stringify(stage.env ?? {}), label).not.toMatch(/secrets\./);
        expect(String(stage.run ?? ""), label).toContain(
          "trusted/scripts/intelligence/stageCandidateBackend.mjs",
        );
      }
    }
  });
});
