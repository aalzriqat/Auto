/**
 * Merge-queue stand-in for a required check that an external app cannot report on a merge group.
 *
 * A required status check must report on the `merge_group` commit or the queue waits for it until it times out (GitHub
 * docs, "Managing a merge queue" and the `merge_group` event). SonarQube Cloud and CodeQL default setup analyse pull
 * requests; neither documents merge-group analysis. So a `merge_group` job of the same name vouches for the queued PR
 * only on proof: (1) the queued PR is open and targets main, (2) its head commit already carries that check, completed
 * and successful, from the expected app, exactly once, and (3) the group changes exactly the files the PR changes, with
 * identical blobs (path, status and blob sha), so what the app analysed is what the group would merge. Anything
 * unreadable, ambiguous or too large to compare is a refusal. The rest of the group's tree is tested by the full
 * `merge_group` Tests run.
 *
 * The caller's `api(path)` is relative to the repository and returns `{ status, body }`.
 */
import { appendFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { queuedPrNumber } from "../skillEnforcement/mergeGroupPr.mjs";

const PER_PAGE = 100;
const MAX_PAGES = 30; // GitHub lists at most 3000 files of a pull request or comparison
const FULL_SHA = /^[0-9a-f]{40}$/;

const refuse = (reason) => ({ ok: false, reason });

async function pages(api, path, pick) {
  const found = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const response = await api(`${path}${path.includes("?") ? "&" : "?"}per_page=${PER_PAGE}&page=${page}`);
    if (response.status !== 200) return { error: `Could not read ${path} (HTTP ${response.status}).` };
    const items = pick(response.body) ?? [];
    found.push(...items);
    if (items.length < PER_PAGE) return { items: found };
  }
  return { error: `Too many entries at ${path} to prove equality; refusing to pass.` };
}

const fileKey = (file) => JSON.stringify([file.filename, file.status, file.sha, file.previous_filename ?? null]);

/**
 * @param {{ api: (path: string) => Promise<{status: number, body: any}>, event: any, check: {name: string, appSlug: string} }} input
 * @returns {Promise<{ok: boolean, reason: string}>}
 */
export async function verifyQueuedExternalCheck({ api, event, check }) {
  const group = event?.merge_group;
  const number = queuedPrNumber(group?.head_ref, group?.head_sha);
  if (number === undefined || !FULL_SHA.test(group?.base_sha ?? "")) {
    return refuse("This is not a merge group built for one pull request; refusing to pass.");
  }
  const pr = await api(`/pulls/${number}`);
  if (pr.status !== 200) return refuse(`Could not read pull request #${number} (HTTP ${pr.status}).`);
  if (pr.body?.state !== "open" || pr.body?.base?.ref !== "main" || !FULL_SHA.test(pr.body?.head?.sha ?? "")) {
    return refuse(`Pull request #${number} is not open against main with a full head sha.`);
  }

  const runs = await pages(api, `/commits/${pr.body.head.sha}/check-runs?filter=latest`, (body) => body?.check_runs);
  if (runs.error) return refuse(runs.error);
  const own = runs.items.filter((run) => run.name === check.name && run.app?.slug === check.appSlug);
  if (own.length === 0) return refuse(`The head of #${number} has no "${check.name}" check run from ${check.appSlug}.`);
  // A re-run or a second suite can leave an older cancelled or red run beside the current one. GitHub's own required
  // check evaluation (and so the PR's eligibility to enter the queue) follows the newest run, so this does too.
  const latest = own.reduce((newest, run) => ((run.id ?? 0) > (newest.id ?? 0) ? run : newest));
  if (latest.status !== "completed" || latest.conclusion !== "success") {
    return refuse(`"${check.name}" on the head of #${number} is not successful (${latest.status}/${latest.conclusion}).`);
  }

  const prFiles = await pages(api, `/pulls/${number}/files`, (body) => body);
  if (prFiles.error) return refuse(prFiles.error);
  const groupFiles = await pages(api, `/compare/${group.base_sha}...${group.head_sha}`, (body) => body?.files);
  if (groupFiles.error) return refuse(groupFiles.error);
  if (prFiles.items.length === 0) return refuse(`Pull request #${number} has no changed files to compare.`);
  const wanted = prFiles.items.map(fileKey).sort();
  const actual = groupFiles.items.map(fileKey).sort();
  if (wanted.length !== actual.length || wanted.some((key, i) => key !== actual[i])) {
    return refuse(`The merge group's changes differ from the files of #${number} that "${check.name}" analysed.`);
  }
  return { ok: true, reason: `"${check.name}" passed on the head of #${number}, and the group changes exactly its ${wanted.length} file(s).` };
}

/** CLI for the workflow: env GH_TOKEN, REPO, CHECK_NAME, CHECK_APP, GITHUB_EVENT_PATH. Exit 1 on refusal. */
export async function main(env = process.env, fetchImpl = fetch) {
  const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH ?? "", "utf8"));
  const api = async (path) => {
    const response = await fetchImpl(`https://api.github.com/repos/${env.REPO}${path}`, {
      headers: { authorization: `Bearer ${env.GH_TOKEN}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" },
    });
    return { status: response.status, body: response.status === 200 ? await response.json() : null };
  };
  const result = await verifyQueuedExternalCheck({ api, event, check: { name: env.CHECK_NAME ?? "", appSlug: env.CHECK_APP ?? "" } });
  console.log(`${result.ok ? "PASS" : "::error::REFUSED"} ${result.reason}`);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${result.ok ? "Passed" : "Refused"}: ${result.reason}\n`);
  return result.ok ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().then((code) => { process.exitCode = code; }, (error) => { console.error("::error::", error?.message); process.exitCode = 1; });
}
