import { describe, expect, test } from "vitest";
import { postQueueCheck, runCli } from "./postQueueCheck.mjs";

const SHA = "a".repeat(40);
const input = (over: Record<string, unknown> = {}) => ({
  repo: "o/r", token: "t", headSha: SHA, name: "skill-evidence", conclusion: "success", summary: "ok", ...over,
});
const fakeFetch = (status = 201) => {
  const calls: { url: string; init: { method: string; body: string; headers: Record<string, string> } }[] = [];
  const fetchImpl = async (url: string, init: { method: string; body: string; headers: Record<string, string> }) => {
    calls.push({ url, init });
    return { status };
  };
  return { fetchImpl, calls };
};

describe("postQueueCheck creates one completed check run on the merge group's head commit", () => {
  test("posts name, head_sha, status and conclusion to the Checks API", async () => {
    const { fetchImpl, calls } = fakeFetch();
    expect(await postQueueCheck({ ...input(), fetchImpl: fetchImpl as unknown as typeof fetch })).toEqual({ ok: true });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.github.com/repos/o/r/check-runs");
    expect(calls[0].init.method).toBe("POST");
    expect(JSON.parse(calls[0].init.body)).toMatchObject({
      name: "skill-evidence", head_sha: SHA, status: "completed", conclusion: "success",
    });
  });

  test("a failure conclusion is posted as failure", async () => {
    const { fetchImpl, calls } = fakeFetch();
    await postQueueCheck({ ...input({ conclusion: "failure" }), fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(JSON.parse(calls[0].init.body).conclusion).toBe("failure");
  });

  test.each([
    ["a short sha", { headSha: "abc" }],
    ["a conclusion other than success or failure", { conclusion: "neutral" }],
    ["an empty name", { name: "" }],
    ["a missing token", { token: "" }],
  ])("refuses %s without calling the API", async (_label, over) => {
    const { fetchImpl, calls } = fakeFetch();
    expect((await postQueueCheck({ ...input(over), fetchImpl: fetchImpl as unknown as typeof fetch })).ok).toBe(false);
    expect(calls).toEqual([]);
  });

  test("an API refusal is a failure, never a silent pass", async () => {
    const { fetchImpl } = fakeFetch(403);
    expect((await postQueueCheck({ ...input(), fetchImpl: fetchImpl as unknown as typeof fetch })).ok).toBe(false);
  });
});

describe("runCli (reads env, posts, returns the exit code)", () => {
  const env = { REPO: "o/r", GH_TOKEN: "t", HEAD_SHA: SHA, CHECK_NAME: "skill-evidence", CONCLUSION: "success", SUMMARY: "ok" };

  test("maps the environment onto the check run and exits 0 when it posts", async () => {
    const seen: unknown[] = [];
    const post = (async (args: unknown) => { seen.push(args); return { ok: true }; }) as unknown as typeof postQueueCheck;
    expect(await runCli(env, post, () => undefined)).toBe(0);
    expect(seen).toEqual([{ repo: "o/r", token: "t", headSha: SHA, name: "skill-evidence", conclusion: "success", summary: "ok" }]);
  });

  test("a refused post is an error annotation and exit 1, and nothing after the failure is skipped", async () => {
    const err: string[] = [];
    const post = (async () => ({ ok: false, reason: "refused" })) as unknown as typeof postQueueCheck;
    expect(await runCli(env, post, (line: string) => err.push(line))).toBe(1);
    expect(err).toEqual(["::error::refused"]);
  });

  test("a success posts without any error annotation", async () => {
    const err: string[] = [];
    const post = (async () => ({ ok: true })) as unknown as typeof postQueueCheck;
    await runCli(env, post, (line: string) => err.push(line));
    expect(err).toEqual([]);
  });

  test("a thrown fetch exits 1 with an annotation instead of an unhandled rejection", async () => {
    const err: string[] = [];
    const post = (async () => { throw new Error("network down"); }) as unknown as typeof postQueueCheck;
    expect(await runCli(env, post, (line: string) => err.push(line))).toBe(1);
    expect(err).toEqual(["::error::Posting the check run crashed: network down"]);
    const post2 = (async () => { throw "x"; }) as unknown as typeof postQueueCheck;
    expect(await runCli(env, post2, (line: string) => err.push(line))).toBe(1);
  });
});
