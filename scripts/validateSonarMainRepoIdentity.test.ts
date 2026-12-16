/**
 * SCRUM-753: the repository identity of the Sonar Main coverage validator and its workflows. Moved out of
 * validateSonarMainCoverage.test.ts (which may only shrink); the fixtures are shared through
 * validateSonarMainCoverageFixtures.ts.
 */
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { validateSonarMainCoverage, verifyProducerRun } from "./validateSonarMainCoverage.mjs";
import { VALID_PRODUCER_CONTEXT, VALID_SHA, createFixtureDir, createMockFetch, writeValidArtifact } from "./validateSonarMainCoverageFixtures";

beforeEach(() => {
  vi.stubEnv("GITHUB_REPOSITORY", "aalzriqat/Auto");
});
describe("validateSonarMainCoverage repository pin (SCRUM-753 transfer)", () => {
  function run(envRepo: string | undefined, contextRepo: string, manifestRepo: string, explicit?: string) {
    const { root, coverageDir, cleanup } = createFixtureDir();
    try {
      writeValidArtifact(coverageDir, VALID_SHA, { repository: manifestRepo });
      if (envRepo === undefined) vi.stubEnv("GITHUB_REPOSITORY", "");
      else vi.stubEnv("GITHUB_REPOSITORY", envRepo);
      return validateSonarMainCoverage({
        coverageDir,
        checkoutRoot: root,
        expectedSha: VALID_SHA,
        producerContext: { ...VALID_PRODUCER_CONTEXT, repository: contextRepo },
        ...(explicit ? { expectedRepo: explicit } : {}),
      });
    } finally {
      cleanup();
    }
  }

  it.each([
    ["aalzriqat/Auto", "aalzriqat/Auto"],
    ["AutoflowDealer/Auto", "AutoflowDealer/Auto"],
    ["autoflowdealer/auto", "AutoflowDealer/Auto"],
  ])("accepts canonical repository %s (producer and manifest %s)", (envRepo, produced) => {
    expect(run(envRepo, produced, produced).ok).toBe(true);
  });

  it("accepts an explicit expectedRepo that is canonical", () => {
    expect(run("", "AutoflowDealer/Auto", "AutoflowDealer/Auto", "AutoflowDealer/Auto").ok).toBe(true);
  });

  it.each(["other-owner/Auto", "fork-user/Auto", "aalzriqat/Other", "AutoflowDealer/Auto-fork"])(
    "refuses non-canonical repository %s even when producer and manifest agree with it",
    (repo) => {
      expect(() => run(repo, repo, repo)).toThrow(/canonical/);
    },
  );

  it("refuses a producer or manifest that names the other canonical repository than the running one", () => {
    expect(() => run("AutoflowDealer/Auto", "aalzriqat/Auto", "AutoflowDealer/Auto")).toThrow("producerContext repository");
    expect(() => run("AutoflowDealer/Auto", "AutoflowDealer/Auto", "aalzriqat/Auto")).toThrow("provenance repository");
  });

  it("refuses a fork producer under a canonical running repository", () => {
    expect(() => run("AutoflowDealer/Auto", "fork-user/Auto", "fork-user/Auto")).toThrow("producerContext repository");
  });

  it("fails closed when neither GITHUB_REPOSITORY nor expectedRepo is set", () => {
    expect(() => run(undefined, "aalzriqat/Auto", "aalzriqat/Auto")).toThrow(/no expected repository/);
  });
});

describe("workflow repository gates (SCRUM-753)", () => {
  const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
  const CANONICAL = ["AutoflowDealer/Auto", "aalzriqat/Auto"];
  const sonarCondition = () => {
    const yml = read(".github/workflows/sonar-main.yml");
    const start = yml.indexOf("if: |", yml.indexOf("name: scan"));
    return yml.slice(start + "if: |".length, yml.indexOf("runs-on:", start)).replace(/\r/g, "");
  };
  it("sonar-main gates BOTH the automatic and the dispatch path on exactly the two canonical repositories", () => {
    const condition = sonarCondition();
    const literals = [...condition.matchAll(/github\.repository\s*==\s*'([^']*)'/g)].map((m) => m[1]).sort();
    expect(literals).toEqual([...CANONICAL].sort());
    // The whole condition, whitespace aside: any added `|| ...` or dropped conjunct changes it.
    expect(condition.replace(/\s+/g, "")).toBe(
      ("(github.repository == 'aalzriqat/Auto' || github.repository == 'AutoflowDealer/Auto') && " +
        "((github.event_name == 'workflow_run' && github.event.workflow_run.head_branch == 'main' && " +
        "github.event.workflow_run.head_repository.full_name == github.repository && github.event.workflow_run.event == 'push') || " +
        "(github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'))").replace(/\s+/g, ""),
    );
  });  it("explorer benchmark admission accepts exactly the two canonical repositories, case-insensitively", () => {
    const yml = read(".github/workflows/explorer-shard-benchmark.yml");
    const names = [...yml.matchAll(/"\$\{GITHUB_REPOSITORY,,\}" == "([^"]*)"/g)].map((m) => m[1]).sort();
    expect(names).toEqual(["aalzriqat/auto", "autoflowdealer/auto"]);
    expect(yml).not.toMatch(/"\$GITHUB_REPOSITORY" == "/);
  });
});

describe("producer admission repository handling (SCRUM-753 review)", () => {
  const call = (repo: string, fetchImpl = createMockFetch()) =>
    verifyProducerRun({ token: "dummy", repo, runId: 12345, expectedSha: VALID_SHA, fetchImpl });

  it("fails closed when GITHUB_REPOSITORY is unset", async () => {
    vi.stubEnv("GITHUB_REPOSITORY", "");
    await expect(call("aalzriqat/Auto")).rejects.toThrow(/no expected repository/);
  });

  it("refuses a fork running its own main (fork named in both the environment and the arguments)", async () => {
    vi.stubEnv("GITHUB_REPOSITORY", "fork-user/Auto");
    await expect(call("fork-user/Auto", createMockFetch({ run: { head_repository: { full_name: "fork-user/Auto" } } })))
      .rejects.toThrow(/canonical/);
  });

  it("refuses an argument that differs from the running repository", async () => {
    vi.stubEnv("GITHUB_REPOSITORY", "AutoflowDealer/Auto");
    await expect(call("aalzriqat/Auto")).rejects.toThrow(/does not match the running repository/);
  });

  it("compares the producer run's head repository case-insensitively", async () => {
    vi.stubEnv("GITHUB_REPOSITORY", "AutoflowDealer/Auto");
    const res = await call("AutoflowDealer/Auto", createMockFetch({ run: { head_repository: { full_name: "autoflowdealer/auto" } } }));
    expect(res.runId).toBe(12345);
  });

  it("still refuses a producer run from another repository", async () => {
    vi.stubEnv("GITHUB_REPOSITORY", "AutoflowDealer/Auto");
    await expect(call("AutoflowDealer/Auto", createMockFetch({ run: { head_repository: { full_name: "aalzriqat/Auto" } } })))
      .rejects.toThrow(/does not match expected/);
  });
});
