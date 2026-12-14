import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

interface Step {
  name?: string;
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
    for (const expected of ["candidate-build", "trusted-e2e", "attack-worker", "opening-proof"]) {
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
});
