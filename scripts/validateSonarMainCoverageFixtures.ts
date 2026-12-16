/**
 * Shared fixtures for the Sonar Main coverage validator tests (moved out of validateSonarMainCoverage.test.ts unchanged).
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";

export const VALID_SHA = "0d6eafbb1b8d722f947bebdcba2dd7da28ef0ac1";
export const OTHER_SHA = "1111111111111111111111111111111111111111";

export const VALID_PRODUCER_CONTEXT = {
  runId: 12345,
  runAttempt: 1,
  headSha: VALID_SHA,
  workflowId: 998877,
  workflowPath: ".github/workflows/test.yml",
  workflowName: "Tests",
  repository: "aalzriqat/Auto",
  event: "push",
  ref: "refs/heads/main",
  artifactId: 554433,
  artifactSizeBytes: 12345,
};

export function createFixtureDir(): { root: string; coverageDir: string; cleanup: () => void } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sonar-cov-test-"));
  const coverageDir = path.join(root, "coverage");
  fs.mkdirSync(coverageDir, { recursive: true });

  // Create an allowed candidate file in checkout root: convex/schema.ts
  const convexDir = path.join(root, "convex");
  fs.mkdirSync(convexDir, { recursive: true });
  fs.writeFileSync(path.join(convexDir, "schema.ts"), "export default {};\n");

  const cleanup = () => {
    fs.rmSync(root, { recursive: true, force: true });
  };

  return { root, coverageDir, cleanup };
}

export function writeValidArtifact(
  coverageDir: string,
  sha: string = VALID_SHA,
  overrides: Record<string, unknown> = {},
): { bytes: number; sha256: string } {
  fs.writeFileSync(path.join(coverageDir, "tested-merge-sha.txt"), `${sha}\n`);
  const lcovContent = `TN:
SF:convex/schema.ts
DA:1,1
LF:1
LH:1
end_of_record
`;
  const bytes = Buffer.byteLength(lcovContent);
  const sha256 = crypto.createHash("sha256").update(lcovContent).digest("hex");

  const manifest = {
    sha,
    ref: "refs/heads/main",
    workflow: "Tests",
    event_name: "push",
    run_id: 12345,
    run_attempt: 1,
    repository: "aalzriqat/Auto",
    lcovBytes: bytes,
    lcovSha256: sha256,
    sfRecords: 1,
    daRecords: 1,
    timestamp: new Date().toISOString(),
    ...overrides,
  };

  fs.writeFileSync(
    path.join(coverageDir, "coverage-provenance.json"),
    JSON.stringify(manifest),
  );
  fs.writeFileSync(path.join(coverageDir, "lcov.info"), lcovContent);

  return { bytes, sha256 };
}

/** The window of the one successful `unit-and-integration` job that uploads `coverage-report`. */
export const JOB_STARTED = "2026-10-31T10:00:00Z";
export const JOB_COMPLETED = "2026-10-31T10:10:00Z";
export const IN_WINDOW = "2026-10-31T10:09:00Z";

export type MockArtifact = {
  id: number;
  name: string;
  size_in_bytes: number;
  expired: boolean;
  created_at?: string | null;
};

export type MockJob = {
  id: number;
  name: string;
  run_attempt: number;
  status: string;
  conclusion: string | null;
  started_at: string | null;
  completed_at: string | null;
};

/** One record of the coverage job, as the jobs API (`filter=all`) lists it for an attempt. */
export function producerJob(attempt: number, overrides: Partial<MockJob> = {}): MockJob {
  return {
    id: 9000 + attempt,
    name: "unit-and-integration",
    run_attempt: attempt,
    status: "completed",
    conclusion: "success",
    started_at: JOB_STARTED,
    completed_at: JOB_COMPLETED,
    ...overrides,
  };
}

export function createMockFetch(overrides: {
  workflow?: Partial<{ id: number; name: string; path: string; state: string }>;
  run?: Partial<{
    id: number;
    name: string;
    path: string;
    workflow_id: number;
    head_branch: string;
    event: string;
    status: string;
    conclusion: string;
    head_sha: string;
    run_attempt: number;
    head_repository: { full_name: string };
  }>;
  artifacts?: MockArtifact[];
  artifactsTotalCount?: number;
  jobs?: MockJob[];
  jobsTotalCount?: number;
} = {}) {
  const workflowData = {
    id: 998877,
    name: "Tests",
    path: ".github/workflows/test.yml",
    state: "active",
    ...overrides.workflow,
  };
  const runData = {
    id: 12345,
    name: "Tests",
    path: ".github/workflows/test.yml",
    workflow_id: 998877,
    head_branch: "main",
    event: "push",
    status: "completed",
    conclusion: "success",
    head_sha: VALID_SHA,
    run_attempt: 1,
    head_repository: { full_name: "aalzriqat/Auto" },
    ...overrides.run,
  };
  // An artifact that states no created_at is uploaded inside the default producer job window.
  const artifacts = (
    overrides.artifacts ?? [{ id: 554433, name: "coverage-report", size_in_bytes: 12345, expired: false }]
  ).map((artifact) => ("created_at" in artifact ? artifact : { ...artifact, created_at: IN_WINDOW }));
  const totalCount = overrides.artifactsTotalCount ?? artifacts.length;
  const jobs = overrides.jobs ?? [producerJob(1)];
  const jobsTotalCount = overrides.jobsTotalCount ?? jobs.length;

  return (async (url: string | URL) => {
    const urlStr = String(url);
    if (urlStr.includes("/actions/workflows/test.yml")) {
      return {
        ok: true,
        status: 200,
        json: async () => workflowData,
      };
    }
    if (/\/actions\/runs\/\d+\/jobs/.test(urlStr)) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ total_count: jobsTotalCount, jobs }),
      };
    }
    if (urlStr.includes("/artifacts")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          total_count: totalCount,
          artifacts,
        }),
      };
    }
    if (urlStr.includes("/actions/runs/")) {
      return {
        ok: true,
        status: 200,
        json: async () => runData,
      };
    }
    return {
      ok: false,
      status: 404,
      json: async () => ({ message: "Not found" }),
    };
  }) as unknown as typeof fetch;
}
