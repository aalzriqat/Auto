/**
 * SCRUM-1047 part B. The release guard requires exactly one successful
 * github-actions check-run `rehearsal` at main's tip. That check is produced by
 * accounting-rehearsal.yml, so the workflow must run by itself on every push to
 * main. A hand dispatch at the same commit would then add a SECOND result and
 * the guard would refuse the release, so no release instruction may tell the
 * operator to dispatch it.
 */
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { parse } from "yaml";

type Workflow = {
  name?: string;
  on: Record<string, unknown>;
  concurrency?: { group?: string; "cancel-in-progress"?: unknown };
  jobs: Record<string, { name?: string }>;
};
const workflow = parse(readFileSync(".github/workflows/accounting-rehearsal.yml", "utf8")) as Workflow;
const agents = readFileSync("AGENTS.md", "utf8");
const waivers = JSON.parse(readFileSync(".github/release-waivers.json", "utf8")) as {
  $comment: string[];
  required: { producer: string; name: string }[];
};

const sectionOf = (heading: string): string => {
  const start = agents.indexOf(heading);
  expect(start, `AGENTS.md has the heading ${heading}`).toBeGreaterThanOrEqual(0);
  const rest = agents.slice(start + heading.length);
  const next = rest.search(/\n#{1,3} /);
  return next === -1 ? rest : rest.slice(0, next);
};
// A block is a paragraph or one numbered list item (list items are not blank-line separated).
const blocksOf = (text: string): string[] =>
  text
    .split(/\n\s*\n|\n(?=\d+\. )/)
    .map((block) => block.replace(/\s+/g, " ").trim())
    .filter(Boolean);

describe("accounting-rehearsal.yml produces the required `rehearsal` check at main's tip", () => {
  test("it runs on push to main, and still on pull_request to main and workflow_dispatch", () => {
    expect(workflow.on.push).toEqual({ branches: ["main"] });
    expect(workflow.on.pull_request).toEqual({ branches: ["main"] });
    expect(workflow.on).toHaveProperty("workflow_dispatch");
    // merge_group: the merge queue needs the required `rehearsal` check on its commit (docs/adr/2026-12-16-merge-queue-readiness.md).
    expect(workflow.on.merge_group).toEqual({ types: ["checks_requested"], branches: ["main"] });
    expect(Object.keys(workflow.on).sort()).toEqual(["merge_group", "pull_request", "push", "workflow_dispatch"]);
  });

  test("the job is named exactly `rehearsal`, the name the release guard requires", () => {
    expect(Object.keys(workflow.jobs)).toEqual(["rehearsal"]);
    expect(workflow.jobs.rehearsal.name).toBeUndefined(); // the check name is the job id, never event-dependent
    expect(waivers.required).toContainEqual({ producer: "github-actions", name: "rehearsal" });
  });

  test("a later push can never cancel the run at an earlier commit, and only pull requests cancel", () => {
    expect(workflow.concurrency?.["cancel-in-progress"]).toBe("${{ github.event_name == 'pull_request' }}");
    expect(workflow.concurrency?.group).toBe("accounting-rehearsal-${{ github.event.pull_request.number || github.sha }}");
  });
});

describe("no release instruction tells the operator to dispatch accounting-rehearsal.yml", () => {
  const release = blocksOf(sectionOf("### Release order at the tip"));
  const rehearsal = blocksOf(sectionOf("### Exact-SHA rehearsal before a release"));

  test("every AGENTS.md block that names accounting-rehearsal.yml only forbids dispatching it", () => {
    const naming = blocksOf(agents).filter((block) => /(?<!trusted-)accounting-rehearsal\.yml/.test(block));
    expect(naming.length).toBeGreaterThan(0);
    for (const block of naming) expect(block).toMatch(/never dispatch `accounting-rehearsal\.yml`/i);
  });

  test("the release steps dispatch only the typed trusted rehearsal, once, with client_payload[commit_sha]", () => {
    const steps = release.filter((block) => /^\d+\. /.test(block));
    const dispatching = steps.filter((step) => /^\d+\. Dispatch /.test(step));
    const typed = dispatching.filter((step) => step.includes("autoflow-release-accounting-rehearsal"));
    expect(typed).toHaveLength(1);
    expect(typed[0]).toContain("client_payload[commit_sha]");
    const withoutWarning = (step: string) => step.replace(/\*\*never dispatch `accounting-rehearsal\.yml`[^*]*\*\*/i, "");
    expect(dispatching.some((step) => /(?<!trusted-)accounting-rehearsal\.yml/.test(withoutWarning(step)))).toBe(false);
  });

  test("it says the definition check runs by itself on the merge and a hand dispatch creates a second result the guard refuses", () => {
    const text = [...rehearsal, ...release].join("\n");
    expect(text).toMatch(/runs by itself on the push to `main`/);
    expect(text).toMatch(/second `rehearsal` result/);
    expect(text).toMatch(/refuses (that commit|the release)/);
  });
});

describe("the rehearsal note in release-waivers.json matches the push trigger", () => {
  const note = waivers.$comment.join("\n");
  const start = note.indexOf("rehearsal (SCRUM-313");
  const end = note.indexOf("trusted-accounting-release-verdict (SCRUM-762)");
  const rehearsalNote = note.slice(start, end);

  test("it no longer says the workflow has no push trigger or must be dispatched", () => {
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    expect(rehearsalNote).not.toMatch(/has NO push/);
    expect(rehearsalNote).not.toMatch(/ABSENT until/);
    expect(rehearsalNote).not.toMatch(/procedure dispatches it/);
  });

  test("it says the push to main produces the check and a hand dispatch makes a second result", () => {
    expect(rehearsalNote).toMatch(/push to main/);
    expect(rehearsalNote).toMatch(/second result/);
  });
});
