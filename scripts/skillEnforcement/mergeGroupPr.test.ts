import { describe, expect, test } from "vitest";
import { apiParent, main, parseQueueBranch, runCli } from "./mergeGroupPr.mjs";

// A real merge-queue pair, recorded 2026-12 from github/docs (workflow runs with event merge_group, and the group
// head commit's first parent): the sha at the end of the branch name is the group's BASE sha (the parent of the
// group's head commit), not its head sha.
const REAL_BRANCH = "gh-readonly-queue/main/pr-43247-156b3293312520709c31a95089c2da3d5a5e02d4";
const REAL_HEAD = "50057a857b984500dd258c26150819b7c30600d0";
const REAL_BASE = "156b3293312520709c31a95089c2da3d5a5e02d4";

describe("parseQueueBranch (the PR and base a merge group was built for)", () => {
  test("reads the recorded real branch name: number and BASE sha", () => {
    expect(parseQueueBranch(REAL_BRANCH)).toEqual({ number: 43247, baseSha: REAL_BASE });
    expect(parseQueueBranch(`refs/heads/${REAL_BRANCH}`)).toEqual({ number: 43247, baseSha: REAL_BASE });
  });

  test.each([
    ["not a queue branch", `feature/pr-1-${REAL_BASE}`],
    ["a queue for another base", `gh-readonly-queue/dev/pr-1-${REAL_BASE}`],
    ["a zero number", `gh-readonly-queue/main/pr-0-${REAL_BASE}`],
    ["a short sha", "gh-readonly-queue/main/pr-1-abc"],
    ["a trailing suffix", `${REAL_BRANCH}x`],
    ["an empty ref", ""],
  ])("refuses %s", (_label, ref) => {
    expect(parseQueueBranch(ref)).toBeUndefined();
  });
});

describe("main (env HEAD_BRANCH, HEAD_SHA, REPO, GH_TOKEN, GITHUB_ENV)", () => {
  const run = (over: Record<string, string | undefined> = {}, parent: string | null = REAL_BASE) => {
    const out: string[] = [];
    const err: string[] = [];
    return {
      out, err,
      done: main(
        { HEAD_BRANCH: REAL_BRANCH, HEAD_SHA: REAL_HEAD, GITHUB_ENV: "env", ...over },
        async () => parent ?? undefined,
        (_file: string, text: string) => out.push(text),
        (line: string) => err.push(line),
      ),
    };
  };

  test("the real pair passes and exports PR_NUMBER and BASE_SHA", async () => {
    const r = run();
    expect(await r.done).toBe(0);
    expect(r.out).toEqual([`PR_NUMBER=43247\nBASE_SHA=${REAL_BASE}\n`]);
  });

  test("refuses a branch whose sha is not the parent of the group's head commit", async () => {
    const r = run({}, "f".repeat(40));
    expect(await r.done).toBe(1);
    expect(r.out).toEqual([]);
  });

  test("refuses when the head commit's parent cannot be read", async () => {
    expect(await run({}, null).done).toBe(1);
  });

  test("refuses the old assumption: a branch that ends in the head sha itself", async () => {
    expect(await run({ HEAD_BRANCH: `gh-readonly-queue/main/pr-1-${REAL_HEAD}` }).done).toBe(1);
  });

  test("refuses a malformed branch or head sha", async () => {
    expect(await run({ HEAD_BRANCH: "main" }).done).toBe(1);
    expect(await run({ HEAD_SHA: "abc" }).done).toBe(1);
  });
});

describe("apiParent (first parent of a commit through the REST API)", () => {
  const env = { REPO: "o/r", GH_TOKEN: "t" };
  const reply = (status: number, body: unknown) => (async () => ({ status, json: async () => body })) as unknown as typeof fetch;

  test("returns the first parent sha of a 200 response", async () => {
    expect(await apiParent(env, REAL_HEAD, reply(200, { parents: [{ sha: REAL_BASE }] }))).toBe(REAL_BASE);
  });

  test("asks the commits endpoint with the token", async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const spy = (async (url: string, init: { headers: Record<string, string> }) => {
      calls.push({ url, headers: init.headers });
      return { status: 200, json: async () => ({ parents: [] }) };
    }) as unknown as typeof fetch;
    await apiParent(env, REAL_HEAD, spy);
    expect(calls[0].url).toBe(`https://api.github.com/repos/o/r/commits/${REAL_HEAD}`);
    expect(calls[0].headers.authorization).toBe("Bearer t");
  });

  test("a non-200 response, a commit without parents, and a thrown fetch all read as unknown", async () => {
    expect(await apiParent(env, REAL_HEAD, reply(404, {}))).toBeUndefined();
    expect(await apiParent(env, REAL_HEAD, reply(200, { parents: [] }))).toBeUndefined();
    expect(await apiParent(env, REAL_HEAD, (async () => { throw new Error("network"); }) as unknown as typeof fetch)).toBeUndefined();
  });
});

describe("runCli (the entry point never leaves a rejected promise)", () => {
  test("passes the exit code of main through", async () => {
    expect(await runCli(async () => 0, () => undefined)).toBe(0);
    expect(await runCli(async () => 1, () => undefined)).toBe(1);
  });

  test("a crash is reported as an error annotation and exits 1", async () => {
    const err: string[] = [];
    expect(await runCli(async () => { throw new Error("boom"); }, (line: string) => err.push(line))).toBe(1);
    expect(err).toEqual(["::error::Merge-group check crashed: boom"]);
    expect(await runCli(async () => { throw "plain"; }, (line: string) => err.push(line))).toBe(1);
    expect(err[1]).toBe("::error::Merge-group check crashed: plain");
  });
});
