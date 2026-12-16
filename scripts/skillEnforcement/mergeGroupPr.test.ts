import { describe, expect, test } from "vitest";
import { main, queuedPrNumber } from "./mergeGroupPr.mjs";

const SHA = "a".repeat(40);
const REF = `refs/heads/gh-readonly-queue/main/pr-123-${SHA}`;

describe("queuedPrNumber (the PR a merge group was built for)", () => {
  test.each([
    [REF, 123],
    [`gh-readonly-queue/main/pr-7-${SHA}`, 7],
  ])("reads %s", (ref, expected) => {
    expect(queuedPrNumber(ref, SHA)).toBe(expected);
  });

  test.each([
    ["not a queue branch", `refs/heads/feature/pr-1-${SHA}`],
    ["a queue for another base", `refs/heads/gh-readonly-queue/dev/pr-1-${SHA}`],
    ["a zero or padded number", `refs/heads/gh-readonly-queue/main/pr-0-${SHA}`],
    ["a trailing suffix", `${REF}x`],
    ["a different head sha than the event's", `refs/heads/gh-readonly-queue/main/pr-1-${"b".repeat(40)}`],
    ["an empty ref", ""],
  ])("refuses %s", (_label, ref) => {
    expect(queuedPrNumber(ref, SHA)).toBeUndefined();
  });

  test("refuses when the event head sha is not a full sha", () => {
    expect(queuedPrNumber(REF, "abc")).toBeUndefined();
  });
});

describe("main", () => {
  const run = (event: unknown, eventName = "merge_group") => {
    const out: string[] = [];
    const err: string[] = [];
    const code = main(
      { GITHUB_EVENT_NAME: eventName, GITHUB_EVENT_PATH: "e.json", GITHUB_ENV: "env" },
      () => JSON.stringify(event),
      (_file, text) => out.push(text),
      (line) => err.push(line),
    );
    return { code, out, err };
  };

  test("exports PR_NUMBER for the evaluator", () => {
    const r = run({ merge_group: { head_ref: REF, head_sha: SHA } });
    expect(r.code).toBe(0);
    expect(r.out).toEqual(["PR_NUMBER=123\n"]);
  });

  test("fails closed on a wrong event, a malformed ref or an unreadable payload", () => {
    expect(run({ merge_group: { head_ref: REF, head_sha: SHA } }, "pull_request").code).toBe(1);
    expect(run({ merge_group: { head_ref: "refs/heads/main", head_sha: SHA } }).code).toBe(1);
    expect(run({}).code).toBe(1);
    expect(main({ GITHUB_EVENT_NAME: "merge_group", GITHUB_EVENT_PATH: "x" }, () => "{", () => {}, () => {}), "bad json").toBe(1);
  });
});
