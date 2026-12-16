import { describe, expect, test } from "vitest";
import { postQueueCheck } from "./postQueueCheck.mjs";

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
