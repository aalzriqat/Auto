/**
 * Posts one completed check run on a merge group's head commit through the Checks API
 * (REST "Create a check run": name, head_sha, status, conclusion, output). Used by the main-pinned workflow_run that
 * judges the queued PR; the token's app is GitHub Actions, the app the ruleset pins for `skill-evidence`.
 *
 * Env: GH_TOKEN, REPO, HEAD_SHA, CHECK_NAME, CONCLUSION (success | failure), SUMMARY.
 */
import { fileURLToPath } from "node:url";

/** @returns {Promise<{ok: boolean, reason?: string}>} */
export async function postQueueCheck({ repo, token, headSha, name, conclusion, summary, fetchImpl = fetch }) {
  if (!token || !repo || !name || !/^[0-9a-f]{40}$/.test(headSha ?? "") || !["success", "failure"].includes(conclusion)) {
    return { ok: false, reason: "Refusing to post a malformed check run." };
  }
  const response = await fetchImpl(`https://api.github.com/repos/${repo}/check-runs`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "content-type": "application/json" },
    body: JSON.stringify({
      name, head_sha: headSha, status: "completed", conclusion,
      output: { title: `${name}: ${conclusion}`, summary: String(summary ?? "").slice(0, 60000) },
    }),
  });
  return response.status === 201 ? { ok: true } : { ok: false, reason: `The Checks API refused the check run (HTTP ${response.status}).` };
}

/**
 * Reads the check-run inputs from the environment, posts it, and returns the process exit code.
 * @param {Record<string, string | undefined>} [env]
 * @param {typeof postQueueCheck} [post]
 * @param {(line: string) => void} [err]
 * @returns {Promise<number>}
 */
export async function runCli(env = process.env, post = postQueueCheck, err = console.error) {
  try {
    const result = await post({
      repo: env.REPO, token: env.GH_TOKEN, headSha: env.HEAD_SHA, name: env.CHECK_NAME, conclusion: env.CONCLUSION, summary: env.SUMMARY,
    });
    if (result.ok) {
      return 0;
    }
    err(`::error::${result.reason}`);
    return 1;
  } catch (error) {
    err(`::error::Posting the check run crashed: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await runCli();
}