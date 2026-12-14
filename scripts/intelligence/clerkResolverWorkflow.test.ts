import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { OFFLINE_SWARM_CLERK_PLACEHOLDER_SECRET } from "../../lib/offlineSwarmClerk";

interface Step {
  name?: string;
  uses?: string;
  with?: Record<string, unknown>;
  run?: string;
  env?: Record<string, unknown>;
  "working-directory"?: string;
}
interface Job {
  env?: Record<string, unknown>;
  steps?: Step[];
}
interface Workflow {
  env?: Record<string, unknown>;
  jobs?: Record<string, Job>;
}

const workflow = parseYaml(
  readFileSync(path.resolve(process.cwd(), ".github/workflows/browser-attack-swarm.yml"), "utf8"),
) as Workflow;

const RESOLVER = /^Resolve (test-only|public) Clerk /;

function resolverSteps(): { job: string; step: Step }[] {
  return Object.entries(workflow.jobs ?? {}).flatMap(([job, body]) =>
    (body.steps ?? []).filter((s) => RESOLVER.test(s.name ?? "")).map((step) => ({ job, step })),
  );
}

describe("Clerk key resolver steps hold the test secret only in their own env (SCRUM-1131)", () => {
  it("finds the resolver in the four jobs that build or run the offline swarm", () => {
    const jobs = new Set(resolverSteps().map(({ job }) => job));
    for (const expected of ["candidate-build", "trusted-e2e", "attack-worker", "role-proof", "opening-proof"]) {
      expect(jobs.has(expected), expected).toBe(true);
    }
  });

  it("runs the trusted copy and never lets the secret reach job env, workflow env or GITHUB_ENV", () => {
    expect(workflow.env ?? {}).not.toHaveProperty("CLERK_SECRET_KEY");
    for (const { job, step } of resolverSteps()) {
      const run = String(step.run ?? "");
      expect(step["working-directory"], job).toBe("trusted");
      expect(run, job).toContain("node scripts/intelligence/clerkPublicJwtKey.mjs");
      expect(step.env, job).toMatchObject({
        CLERK_SECRET_KEY: "${{ secrets.CLERK_SECRET_KEY }}",
        E2E_LOGIN_USER: "${{ secrets.E2E_LOGIN_USER }}",
      });
      // The step script only echoes the PEM file into GITHUB_ENV.
      expect(run, job).not.toContain("CLERK_SECRET_KEY");
      expect(run, job).not.toContain("E2E_LOGIN_USER");
      expect(workflow.jobs?.[job]?.env ?? {}, job).not.toHaveProperty("CLERK_SECRET_KEY");
    }
  });

  it("checks out the immutable workflow revision as `trusted` in every job that resolves a key", () => {
    for (const { job } of resolverSteps()) {
      const checkouts = (workflow.jobs?.[job]?.steps ?? []).filter(
        (s) => String(s.uses ?? "").startsWith("actions/checkout@") && s.with?.path === "trusted",
      );
      expect(checkouts.length, job).toBeGreaterThan(0);
      for (const checkout of checkouts) {
        expect(checkout.with?.ref, job).toBe("${{ github.workflow_sha }}");
      }
    }
  });

  it("invokes only trusted/scripts, never a path outside the trusted checkout", () => {
    for (const { job, step } of resolverSteps()) {
      const run = String(step.run ?? "");
      const invocations = run.match(/node\s+\S*clerkPublicJwtKey\.mjs/g) ?? [];
      expect(invocations, job).toEqual(["node scripts/intelligence/clerkPublicJwtKey.mjs"]);
      expect(run, job).not.toContain("../");
      expect(run, job).not.toMatch(/\bcandidate\/|GITHUB_WORKSPACE|RUNNER_TEMP\/[^"\s]*\.m?js/);
    }
  });

  it("never dumps the environment into GITHUB_ENV or GITHUB_OUTPUT", () => {
    const dump = /\bprintenv\b|(^|[\s;&|(])env\s*(>>|>|\|)|export\s+-p|\bdeclare\s+-p|\bset\s*>>/m;
    for (const [job, body] of Object.entries(workflow.jobs ?? {})) {
      for (const step of body.steps ?? []) {
        const run = String(step.run ?? "");
        if (!/GITHUB_ENV|GITHUB_OUTPUT/.test(run)) continue;
        expect(run, job + " / " + String(step.name)).not.toMatch(dump);
      }
    }
  });

  it("passes the test secret and login user to no docker run (only the fixed offline placeholder is allowed)", () => {
    let inspected = 0;
    for (const [job, body] of Object.entries(workflow.jobs ?? {})) {
      for (const step of body.steps ?? []) {
        const run = String(step.run ?? "");
        if (!run.includes("docker run")) continue;
        inspected += 1;
        const where = job + " / " + String(step.name);
        for (const match of run.matchAll(/(?:--env|-e)[ =]+["']?(CLERK_SECRET_KEY|E2E_LOGIN_USER)\b(=\S*)?/g)) {
          expect(match[1], where).toBe("CLERK_SECRET_KEY");
          expect(match[2], where).toBe("=" + OFFLINE_SWARM_CLERK_PLACEHOLDER_SECRET);
        }
        expect(run, where).not.toContain("secrets.CLERK_SECRET_KEY");
        expect(run, where).not.toContain("secrets.E2E_LOGIN_USER");
        expect(run, where).not.toMatch(/--env-file|-e\s+\S*(CLERK|E2E_LOGIN)\S*\s/);
      }
    }
    expect(inspected).toBeGreaterThan(0);
  });

  it("runs nothing from candidate content, and sets no loader or PATH variable, before any resolver step", () => {
    const install = /\b(npm|pnpm|yarn|bun)\s+(ci|install|i|add)\b|\b(npx|corepack)\b|\bpnpm\s+(exec|dlx|run)\b/;
    const runsCandidate = /\b(node|npm|pnpm|npx|yarn|bun|corepack|sh|bash|python3?)\b[^\n]*\bcandidate\b/;
    const loaderVars = /\b(NODE_OPTIONS|NODE_PATH|PATH|LD_PRELOAD|LD_LIBRARY_PATH|BASH_ENV|ENV|npm_config_\w+|NPM_CONFIG_\w+|PNPM_\w+)\b/i;
    const jobs = [...new Set(resolverSteps().map(({ job }) => job))];
    expect(jobs.length).toBeGreaterThanOrEqual(5);
    for (const job of jobs) {
      const steps = workflow.jobs?.[job]?.steps ?? [];
      const resolverIndex = steps.findIndex((s) => RESOLVER.test(s.name ?? ""));
      expect(resolverIndex, job).toBeGreaterThan(0);
      for (const key of Object.keys({ ...(workflow.env ?? {}), ...(workflow.jobs?.[job]?.env ?? {}) })) {
        expect(key, job + " env").not.toMatch(loaderVars);
      }
      for (const step of steps.slice(0, resolverIndex)) {
        const where = job + " / " + String(step.name);
        const run = String(step.run ?? "");
        expect(String(step["working-directory"] ?? ""), where).not.toMatch(/^\.?\/?(\.\.\/)*candidate/);
        expect(run, where).not.toMatch(runsCandidate);
        if (install.test(run)) {
          expect(step["working-directory"], where).toBe("trusted");
          expect(run, where).not.toContain("candidate");
        }
        if (/GITHUB_ENV|GITHUB_PATH/.test(run)) {
          expect(run, where).not.toMatch(loaderVars);
          expect(run, where).not.toContain("candidate");
          expect(run, where).not.toContain("GITHUB_PATH");
        }
        for (const key of Object.keys(step.env ?? {})) {
          if (/^(NODE_OPTIONS|LD_PRELOAD|BASH_ENV)$/.test(key)) expect.unreachable(where + " sets " + key);
        }
      }
    }
  });
});