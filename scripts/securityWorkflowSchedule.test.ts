import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

interface Job {
  if?: string;
}
interface Workflow {
  on: Record<string, unknown>;
  jobs: Record<string, Job>;
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const security = parseYaml(
  readFileSync(path.join(root, ".github/workflows/security.yml"), "utf8"),
) as Workflow;
const vercel = JSON.parse(readFileSync(path.join(root, "vercel.json"), "utf8")) as {
  git?: { deploymentEnabled?: Record<string, boolean> };
};

// docs/adr/2026-12-16-ci-check-cleanup.md
describe("security workflow keeps slow report-only scanners off pull requests", () => {
  it.each(["semgrep", "zap-baseline", "nuclei"])("%s skips pull_request", (name) => {
    expect(security.jobs[name]?.if).toBe("github.event_name != 'pull_request'");
  });

  it.each(["osv-scanner", "checkov"])("%s still runs on pull requests", (name) => {
    expect(security.jobs[name]).toBeDefined();
    expect(security.jobs[name]?.if).toBeUndefined();
  });

  it("still runs on main, nightly and on demand", () => {
    expect(security.on).toHaveProperty("pull_request");
    expect(security.on.schedule).toEqual([{ cron: "23 2 * * *" }]);
    expect(security.on).toHaveProperty("workflow_dispatch");
    expect(security.on).toHaveProperty("push");
    expect(security.on.push).toMatchObject({ branches: ["main"] });
  });

  it("deploys Vercel previews for main only", () => {
    expect(vercel.git?.deploymentEnabled).toEqual({ "*": false, "**": false, main: true });
  });
});
