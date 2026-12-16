/**
 * CI entry for the `skill-evidence` check. Env: GH_TOKEN, REPO (owner/name),
 * PR_NUMBER. Reads the PR body and files live through the REST API (the event
 * payload goes stale on re-runs). Runs from the base branch only. Uses fetch,
 * not a CLI, so no executable is resolved through PATH.
 */
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { evaluate, SEAT2_SIGNED_HELP, TEMPLATE } from "./prSkillEvidence.mjs";

const API = "https://api.github.com";
const FORM_ONLY =
  "This check verifies form only and local-report consistency, not model execution or authorship. The seats' own signed PR comments are the authoritative evidence of review.";

export const isRateLimit = (error) => error?.rateLimited === true;

async function isRateLimitedResponse(response) {
  if (response.status === 429 || response.headers?.get("retry-after")) return true;
  if (response.status !== 403) return false;
  if (response.headers?.get("x-ratelimit-remaining") === "0") return true;
  if (typeof response.json !== "function") return false;
  try {
    const details = await response.json();
    return typeof details?.message === "string" && /rate limit/i.test(details.message);
  } catch {
    return false;
  }
}

const reportLine = (body, label) => {
  const matches = [...String(body).matchAll(new RegExp(`^${label}: ?(.+)$`, "gim"))];
  return matches.length === 1 ? matches[0][1].trim() : undefined;
};

// Protected main registers exact non-accounting scopes. Shared controller files
// can affect accounting, so a matching filename alone cannot grant eligibility.
/** @type {Map<number, {digest: string, implementer: string, Gemini: string, Codex: string, allowAdded?: boolean, geminiModel?: string}>} */
const GEMINI_NON_FINANCIAL_SCOPES = new Map([
  // SCRUM-360: Jev unavailability, reviewed at c9cf16eba6846676f0da7406c688f0b08dee254e.
  [814, {
    digest: "77d17e125750551d1278954958a113b74a85470c8071d14db784eb6be4283f84",
    implementer: "01a1d6d0-b869-72c2-bd78-91c163b17c19",
    Gemini: "https://autoflow-ncu1880.slack.com/archives/C0CEKAY4GL8/p1794613916827239",
    Codex: "01a1d73c-c556-7f61-88a1-41d24ea09148",
  }],
  // SCRUM-360: bounded advisory request payload, with deterministic paths preserved.
  [816, {
    digest: "92a928fe85282d9d7727bb06c4b37e54b725e6afe6d61e48d675eaf85ecb736b",
    implementer: "01a1d6d0-b869-72c2-bd78-91c163b17c19",
    Gemini: "https://autoflow-ncu1880.slack.com/archives/C0CEKAY4GL8/p1794655824493449",
    Codex: "01a1d9cc-927f-77c0-8134-ea665c8ad654",
  }],
]);

export function scopeDigest(rows, allowAdded = false) {
  if (rows.length === 0 || rows.some((row) => (row.status !== "modified" && !(allowAdded && row.status === "added")) ||
      row.previous_filename || !fullSha(row.sha))) {
    return undefined;
  }
  try {
    rows.forEach(contributedLines);
  } catch {
    return undefined;
  }
  const tuple = (row) => allowAdded ? [row.filename, row.sha, row.patch, row.status] : [row.filename, row.sha, row.patch];
  const entries = rows.map(tuple).sort(([a], [b]) => a === b ? 0 : a < b ? -1 : 1);
  return createHash("sha256").update(JSON.stringify(entries)).digest("hex");
}

async function hasNonFinancialScope(pr, rows, registered, read) {
  if (!registered || !registered.digest || scopeDigest(rows, registered.allowAdded) !== registered.digest ||
      pr.base?.ref !== "main" || !fullSha(pr.base.sha) || !fullSha(pr.head?.sha)) return false;
  const range = await compare(read, pr.base.sha, pr.head.sha);
  const [before, after] = await Promise.all([readTree(read, range.merge_base_commit.sha), readTree(read, pr.head.sha)]);
  proveCompleteDiff(rows, before, after);
  return rows.every((row) =>
    (row.status === "added" ? !before.has(row.filename) : before.get(row.filename)?.mode === "100644") &&
    after.get(row.filename)?.mode === "100644" && after.get(row.filename)?.sha === row.sha);
}

// SCRUM-753: the repository moves from aalzriqat/Auto to AutoflowDealer/Auto. A report linked before the transfer keeps the
// old owner in the PR body while the API reports the current one. The alias applies only when the running repository is
// one of these two full names, and only to the other one; owner and name compare case-insensitively (GitHub names do),
// the URL path is exactly lower-case `/pull/<n>`. A fork or any other repository never gets an alias.
const CANONICAL_REPOSITORIES = ["aalzriqat/auto", "autoflowdealer/auto"];
const COMMENT_LINK = /^https:\/\/github\.com\/([^/#?]+\/[^/#?]+)\/pull\/([1-9]\d*)#issuecomment-(.*)$/;

/** The current-repository form of a same-PR comment link, or undefined when the link is not an accepted form of it. */
export function sameCommentUrl(url, repo, pr) {
  if (typeof url !== "string" || typeof repo !== "string") return undefined;
  const own = `https://github.com/${repo}/pull/${pr}#issuecomment-`;
  if (url.startsWith(own)) return url;
  if (!CANONICAL_REPOSITORIES.includes(repo.toLowerCase())) return undefined;
  const match = COMMENT_LINK.exec(url);
  if (!match || match[2] !== String(pr) || !CANONICAL_REPOSITORIES.includes(match[1].toLowerCase())) return undefined;
  return own + match[3];
}
async function readSignedReport(url, { repo, pr, fetchImpl, token }) {
  // Resolve only a same-PR comment through the fixed GitHub API endpoint.
  const prefix = `https://github.com/${repo}/pull/${pr}#issuecomment-`;
  const canonicalUrl = sameCommentUrl(url, repo, pr);
  const id = canonicalUrl?.startsWith(prefix) ? canonicalUrl.slice(prefix.length) : "";
  if (!positiveInteger(id)) return { error: "Review must link to an issue comment on this PR." };
  const comment = await getJson(fetchImpl, token, `${repositoryPrefix(repo)}/issues/comments/${encodeURIComponent(id)}`, repo);
  if (comment.html_url !== canonicalUrl || comment.issue_url !== `${API}/repos/${repo}/issues/${pr}`) {
    return { error: "Review comment does not belong to this PR." };
  }
  if (!["OWNER", "MEMBER", "COLLABORATOR"].includes(comment.author_association)) {
    return { error: "Review must be published by a repository owner, member or collaborator." };
  }
  if (typeof comment.body !== "string" || comment.body.includes("<!--")) {
    return { error: "Signed report fields must be visible, outside HTML comments." };
  }
  return { body: comment.body, createdAt: comment.created_at, updatedAt: comment.updated_at };
}

async function verifyAlternateReview(evidence, context, verifiedReports, registered) {
  if (registered.implementer !== evidence.implementer || registered[evidence.reviewer] !== evidence.session) {
    return ["Reviewer and implementer identities must match the protected registration."];
  }
  if (evidence.reviewer === "Gemini" && evidence.model !== (registered.geminiModel ?? "Gemini 3.8 Flash")) {
    return ["Gemini model must match the protected registration."];
  }
  return verifySignedReport(evidence, context, verifiedReports);
}

const LOCAL_LABELS = ["Local Claude", "Local Codex", "Claude", "Codex"];
// SCRUM-1139: a report may use any of these prefixes whatever the model (PR 1005 used "Codex ..."); exactly one prefix family must be present.
const reportLabel = (body) => {
  const found = LOCAL_LABELS.filter((label) => reportLine(body, `${label} session`) !== undefined);
  return found.length === 1 ? found[0] : undefined;
};
// Effort in a report is exactly low, medium or high; "never above high" is an owner rule.
const REPORT_EFFORT = /^(?:low|medium|high)$/;
// A signed Seat 2 report must repeat the declared effort exactly; an optional trailing (note) is allowed, as on the seat line.
const EFFORT_LIKE = /^(?:low|medium|high)(?:\s*\(.*\))?$/i;

// Shared by the registered Gemini-Seat-1 route and every signed Seat 2. kind "slack" is the permalink-identified review
// (Gemini style fields, no effort); kind "local" is a local session report ("Local Claude ..." or "Local Codex ...").
async function verifySignedReport({ url, session, sha, model, effort, reviewer, kind = reviewer === "Gemini" ? "slack" : "local" },
  context, verifiedReports) {
  const report = await readSignedReport(url, context);
  if (report.error) return [report.error];
  const { body, createdAt, updatedAt } = report;
  if (!Number.isFinite(Date.parse(createdAt)) || updatedAt !== createdAt) {
    return ["An edited report requires a fresh signed comment and link."];
  }
  const slack = kind === "slack";
  const label = slack ? "Gemini" : reportLabel(body);
  const identity = slack ? reportLine(body, "Gemini review source") : label && reportLine(body, `${label} session`)?.toLowerCase();
  const valid = Boolean(label) && identity === session &&
    reportLine(body, `${label} model`) === model &&
    reportLine(body, `${label} SHA`)?.toLowerCase() === sha &&
    reportLine(body, `${label} verdict`) === "CERTIFY" &&
    reportLine(body, "Signed")?.length >= 5 &&
    (slack || (EFFORT_LIKE.test(reportLine(body, `${label} effort`) ?? "") && reportLine(body, `${label} effort`) === effort));
  if (!valid) return [`The ${slack ? "Slack-identified" : "local"} review report must match its review identifier, model, low/medium/high effort (never above high), exact head and CERTIFY verdict.`];
  verifiedReports.set(url, report);
  return [];
}

// A signed Seat 2 certifies the exact head, or an earlier PR commit whose certificate carries to the head (same proof as Seat 1).
async function verifySignedSeat2(evidence, context, verifiedReports, carry) {
  const problems = await verifySignedReport(evidence, context, verifiedReports);
  if (problems.length > 0 || evidence.sha === context.head.toLowerCase()) return problems;
  try {
    await carry(evidence.sha);
    return [];
  } catch (error) {
    if (isRateLimit(error)) throw error;
    return [`Seat 2 must certify the full current PR head SHA. Carry refused: ${error.message}`];
  }
}

async function verifyLocalReview({ url, session, sha, model }, context) {
  const { head, carry } = context;
  if (!/^[0-9a-f]{40}$/.test(sha ?? "")) return ["Local review must certify the full current PR head SHA."];
  const { body, error } = await readSignedReport(url, context);
  if (error) return [error];
  const label = reportLabel(body);
  const valid = Boolean(label) && reportLine(body, `${label} session`)?.toLowerCase() === session &&
    typeof model === "string" && reportLine(body, `${label} model`) === model &&
    REPORT_EFFORT.test(reportLine(body, `${label} effort`) ?? "") && // SCRUM-1139: low, medium or high, never above high
    reportLine(body, `${label} SHA`)?.toLowerCase() === sha &&
    reportLine(body, `${label} verdict`) === "CERTIFY" &&
    reportLine(body, "Signed")?.length >= 5;
  if (!valid) return ["Local signed report must match the session, the Seat 1 model line, low/medium/high effort (never above high), reviewed SHA and CERTIFY verdict."];
  if (sha === head.toLowerCase()) return [];
  try {
    await carry(sha);
    return [];
  } catch (error) {
    if (isRateLimit(error)) throw error;
    return [`Local review must certify the full current PR head SHA. Carry refused: ${error.message}`];
  }
}
const fullSha = (sha) => typeof sha === "string" && /^[0-9a-f]{40}$/.test(sha);
const requireProof = (condition, message) => { if (!condition) throw new Error(message); };

// Compare responses expose at most 300 files, on page 1 only. A saturated
// response cannot prove completeness. Commit pagination is separate from files.
async function compare(read, base, head, page = 1) {
  requireProof(fullSha(base) && fullSha(head), "Invalid compare SHA.");
  const result = await read(`/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}?per_page=100&page=${encodeURIComponent(page)}`);
  requireProof(result?.base_commit?.sha === base && fullSha(result?.merge_base_commit?.sha) &&
    ["ahead", "behind", "diverged", "identical"].includes(result?.status) &&
    Number.isSafeInteger(result?.total_commits) && result.total_commits >= 0 &&
    Array.isArray(result.commits) && result.commits.every((c) => fullSha(c?.sha)) &&
    result.commits.length === Math.min(100, Math.max(0, result.total_commits - (page - 1) * 100)),
  "Unexpected compare response; ancestry is unavailable.");
  return result;
}

function completeFiles(rows) {
  requireProof(Array.isArray(rows) && rows.length < 300, "Compare file list is missing or at the 300-file limit.");
  const names = new Set();
  for (const f of rows) {
    requireProof(typeof f?.filename === "string" && f.filename.length > 0 && !names.has(f.filename) &&
      ["added", "removed", "modified", "renamed", "copied", "changed"].includes(f.status) &&
      (f.status !== "renamed" || typeof f.previous_filename === "string"), "Unexpected file set or status.");
    names.add(f.filename);
  }
  return rows;
}

// Check each hunk and the API's aggregate counts before ignoring positions.
// This rejects a patch cut mid-hunk or between hunks, including missing binaries.
function contributedLines(file) {
  requireProof(typeof file.patch === "string" && file.patch.length > 0, `Missing patch for ${file.filename}.`);
  const lines = file.patch.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const contribution = [];
  let oldLeft = 0, newLeft = 0, hunks = 0, added = 0, removed = 0;
  for (const line of lines) {
    const hunk = line.match(/^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@.*$/);
    if (hunk) {
      requireProof(oldLeft === 0 && newLeft === 0, `Truncated patch for ${file.filename}.`);
      oldLeft = Number(hunk[1] ?? 1);
      newLeft = Number(hunk[2] ?? 1);
      hunks++;
    } else if (hunks && line === "\\ No newline at end of file") {
      contribution.push(line);
    } else if (hunks && line.startsWith("+")) {
      newLeft--; added++; contribution.push(line);
    } else if (hunks && line.startsWith("-")) {
      oldLeft--; removed++; contribution.push(line);
    } else if (hunks && line.startsWith(" ")) {
      oldLeft--; newLeft--;
    } else {
      throw new Error(`Unexpected patch line for ${file.filename}.`);
    }
    requireProof(oldLeft >= 0 && newLeft >= 0, `Invalid patch counts for ${file.filename}.`);
  }
  requireProof(hunks > 0 && oldLeft === 0 && newLeft === 0 && added === file.additions &&
    removed === file.deletions && file.changes === added + removed,
  `Truncated or inconsistent patch for ${file.filename}.`);
  return JSON.stringify(contribution);
}

async function readTree(read, sha) {
  requireProof(fullSha(sha), "Invalid commit SHA.");
  const commit = await read(`/git/commits/${encodeURIComponent(sha)}`);
  requireProof(commit?.sha === sha && fullSha(commit?.tree?.sha), "Commit tree identity is unavailable.");
  const tree = await read(`/git/trees/${encodeURIComponent(commit.tree.sha)}?recursive=1`);
  requireProof(tree?.sha === commit.tree.sha && tree.truncated === false && Array.isArray(tree.tree),
    "Git tree is missing or truncated; file modes are unavailable.");
  const entries = new Map();
  for (const entry of tree.tree) {
    requireProof(typeof entry?.path === "string" && !entries.has(entry.path) && fullSha(entry.sha) &&
      ["100644", "100755", "040000", "160000", "120000"].includes(entry.mode) &&
      ["blob", "tree", "commit"].includes(entry.type), "Unexpected Git tree entry.");
    entries.set(entry.path, entry);
  }
  return entries;
}

const filePaths = (files) => new Set(files.flatMap((f) => [f.filename, f.previous_filename].filter(Boolean)));
const sameSet = (a, b) => a.size === b.size && [...a].every((v) => b.has(v));

function proveCompleteDiff(files, baseTree, headTree) {
  const changed = new Set([...baseTree.keys(), ...headTree.keys()].filter((path) => {
    const before = baseTree.get(path), after = headTree.get(path);
    if (before?.type === "tree" || after?.type === "tree") return false;
    return before?.sha !== after?.sha || before?.mode !== after?.mode || before?.type !== after?.type;
  }));
  requireProof(sameSet(changed, filePaths(files)), "Compare file set is not complete against Git trees.");
}

async function proveUpdateMerges(read, certified, head, main, own) {
  const updates = [];
  let sha = head;
  // Only the PR's first-parent path is its own work. Imported main commits
  // naturally include ordinary commits; every imported parent must be on main.
  for (let step = 0; step < 250 && sha !== certified; step++) {
    requireProof(own.has(sha) && !updates.includes(sha), "Update commit is not in this PR's complete commit list.");
    requireProof(fullSha(sha), "Invalid update commit SHA.");
    const commit = await read(`/git/commits/${encodeURIComponent(sha)}`);
    requireProof(commit?.sha === sha && Array.isArray(commit.parents) && commit.parents.length >= 2 &&
      commit.parents.every((p) => fullSha(p?.sha)), `Commit ${sha} is not an update-from-main merge commit.`);
    for (const parent of commit.parents.slice(1)) {
      const ancestry = await compare(read, parent.sha, main);
      requireProof(ancestry.merge_base_commit.sha === parent.sha && ["ahead", "identical"].includes(ancestry.status),
        `Merge parent ${parent.sha} is not reachable from main.`);
    }
    updates.push(sha);
    sha = commit.parents[0].sha;
  }
  requireProof(sha === certified, "Certified commit is not on the bounded first-parent update path.");
  return updates.reverse();
}

async function proveDisjoint(read, oldBase, newBase, paths) {
  if (oldBase === newBase) return 0;
  const delta = await compare(read, oldBase, newBase);
  requireProof(delta.merge_base_commit.sha === oldBase && delta.status === "ahead", "Main merge bases do not advance along main.");
  const rows = completeFiles(delta.files);
  rows.forEach(contributedLines);
  requireProof(delta.total_commits > 0 && delta.total_commits < 250, "Main commit list is unavailable at the 250-commit limit.");
  const commits = [...delta.commits];
  for (let page = 2; page <= Math.ceil(delta.total_commits / 100); page++) {
    const next = await compare(read, oldBase, newBase, page);
    requireProof(next.total_commits === delta.total_commits && next.merge_base_commit.sha === oldBase,
      "Main compare pagination is inconsistent.");
    commits.push(...next.commits);
  }
  requireProof(commits.length === delta.total_commits && commits.at(-1)?.sha === newBase &&
    new Set(commits.map((c) => c.sha)).size === commits.length,
    "Main commit list is incomplete.");
  const touched = filePaths(rows);
  // Net compare files alone miss a file touched and then reverted on main.
  for (const commit of commits) {
    const detail = await read(`/commits/${encodeURIComponent(commit.sha)}?per_page=100&page=1`);
    requireProof(detail?.sha === commit.sha && Array.isArray(detail.files) && detail.files.length < 100,
      "Main commit file pagination is incomplete or unavailable.");
    const changed = completeFiles(detail.files);
    changed.forEach(contributedLines);
    for (const path of filePaths(changed)) touched.add(path);
  }
  requireProof(![...touched].some((path) => paths.has(path)), "Main/PR disjointness failed: main touched a PR file.");
  return touched.size;
}

function proveUnchangedFiles(oldFiles, newFiles) {
  requireProof(sameSet(new Set(oldFiles.map((f) => f.filename)), new Set(newFiles.map((f) => f.filename))),
    "PR file set changed after certification.");
  const oldByName = new Map(oldFiles.map((f) => [f.filename, f]));
  for (const file of newFiles) {
    const prior = oldByName.get(file.filename);
    requireProof(prior.status === file.status && prior.previous_filename === file.previous_filename,
      `PR file status or rename changed for ${file.filename}.`);
    requireProof(contributedLines(prior) === contributedLines(file), `PR contributed lines changed for ${file.filename}.`);
  }
}

function proveFileIdentity(newFiles, trees) {
  for (const file of newFiles) {
    const path = file.previous_filename ?? file.filename;
    requireProof(trees[0].get(path)?.mode === trees[2].get(path)?.mode &&
      trees[1].get(file.filename)?.mode === trees[3].get(file.filename)?.mode, `PR file mode changed for ${file.filename}.`);
    requireProof(trees[0].get(path)?.sha === trees[2].get(path)?.sha &&
      trees[0].get(path)?.type === trees[2].get(path)?.type,
    `PR base blob changed for ${path}.`);
    requireProof(trees[1].get(file.filename)?.sha === trees[3].get(file.filename)?.sha &&
      trees[1].get(file.filename)?.type === trees[3].get(file.filename)?.type,
    `PR reviewed blob changed for ${file.filename}.`);
  }
}

async function proveUpdateContent(update, { read, main, before, oldFiles, baselineTrees }) {
  const after = await compare(read, main, update);
  const newFiles = completeFiles(after.files);
  proveUnchangedFiles(oldFiles, newFiles);
  const baseTree = await readTree(read, after.merge_base_commit.sha);
  const updateTree = await readTree(read, update);
  proveCompleteDiff(newFiles, baseTree, updateTree);
  proveFileIdentity(newFiles, [...baselineTrees, baseTree, updateTree]);
  const mainFiles = await proveDisjoint(read, before.merge_base_commit.sha, after.merge_base_commit.sha, filePaths(newFiles));
  return { newFiles, mergeBase: after.merge_base_commit.sha, mainFiles };
}

async function carryCertificate(certified, { pr, commits, fileRows, read, repo, prNumber }) {
  requireProof(commits.some((c) => c.sha === certified), "Certified SHA must be a commit of this PR.");
  requireProof(Number.isSafeInteger(pr.commits) && pr.commits < 250 && pr.commits === commits.length &&
    new Set(commits.map((c) => c.sha)).size === commits.length && commits.every((c) => fullSha(c.sha)),
  "PR commit list is incomplete or at the 250-commit limit.");
  requireProof(pr.base?.ref === "main" && pr.base?.repo?.full_name === repo && fullSha(pr.base?.sha) && fullSha(pr.head?.sha),
    "Main/base identity is unavailable.");
  const main = pr.base.sha, head = pr.head.sha;
  const updates = await proveUpdateMerges(read, certified, head, main, new Set(commits.map((c) => c.sha)));
  const before = await compare(read, main, certified);
  const oldFiles = completeFiles(before.files);
  const baselineTrees = [await readTree(read, before.merge_base_commit.sha), await readTree(read, certified)];
  proveCompleteDiff(oldFiles, ...baselineTrees);
  let proof;
  // Final equality alone permits a changed-then-restored intermediate merge.
  // Complete diffs plus disjoint main paths make blob identity a pure-merge proof
  // at each update, without checking out or executing the candidate's code.
  for (const update of updates) {
    proof = await proveUpdateContent(update, { read, main, before, oldFiles, baselineTrees });
  }
  requireProof(proof && pr.changed_files === proof.newFiles.length && sameSet(filePaths(proof.newFiles), filePaths(fileRows)),
    "Current PR file set is incomplete or changed during the check.");
  const current = await read(`/pulls/${encodeURIComponent(prNumber)}`);
  requireProof(current?.head?.sha === head && current?.base?.sha === main && current.body === pr.body,
    "PR head, main or evidence body changed during the carry proof.");
  return [`Seat 1 local certificate carried from ${certified} to ${head}.`,
    `Proof: update-from-main merge commits ${updates.join(", ")}; ${proof.newFiles.length} files with identical statuses, modes, blobs and contributed lines at every update.`,
    `Proof: disjointness verified at every update across merge bases ${before.merge_base_commit.sha} to ${proof.mergeBase}; ${proof.mainFiles} main files checked at the final update.`,
    "Required CI must still pass at the current head; this check does not evaluate other checks."];
}

// Every request path is built from GitHub API data (SHAs, PR numbers, repo name). Refuse anything that is not a
// plain absolute path of unreserved characters, so a crafted value cannot reach another endpoint (OWASP SSRF and
// path traversal; Sonar S7044/S8476).
const SAFE_API_PATH = /^\/[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*(?:\?[A-Za-z0-9._~=&-]*)?$/;
const SAFE_REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;
const READ_ENDPOINTS = [
  /^\/pulls\/[1-9]\d*(?:\/(?:files|commits))?$/,
  /^\/issues\/comments\/[1-9]\d*$/,
  /^\/git\/(?:commits|trees)\/[0-9a-f]{40}$/,
  /^\/commits\/[0-9a-f]{40}$/,
  /^\/compare\/[0-9a-f]{40}\.\.\.[0-9a-f]{40}$/,
];
export const positiveInteger = (value) => /^[1-9]\d*$/.test(String(value)) && Number.isSafeInteger(Number(value));

export function repositoryPrefix(repo) {
  requireProof(typeof repo === "string" && SAFE_REPOSITORY.test(repo) &&
    !repo.split("/").some((part) => part === "." || part === ".."), "Invalid trusted repository.");
  return `/repos/${repo.split("/").map((part) => encodeURIComponent(part)).join("/")}`;
}

export async function getJson(fetchImpl, token, path, repo) {
  const segments = path.split("?")[0].split("/");
  if (!SAFE_API_PATH.test(path) || segments.some((s) => s === "." || s === ".."))
    throw new Error("Unsafe GitHub API path refused.");
  const prefix = repositoryPrefix(repo);
  const url = new URL(path, API);
  const endpoint = url.pathname.slice(prefix.length);
  const id = endpoint.match(/^\/(?:pulls|issues\/comments)\/([^/]+)/)?.[1];
  // Allowlist the parsed destination as well as its input syntax. Do not follow
  // redirects out of this boundary (OWASP SSRF Prevention; Sonar S7044/S8476).
  if (url.origin !== API || !url.pathname.startsWith(`${prefix}/`) ||
      !READ_ENDPOINTS.some((pattern) => pattern.test(endpoint)) ||
      (id !== undefined && !positiveInteger(id)) ||
      (url.search !== "" && url.search !== "?recursive=1" && !/^\?per_page=100&page=[1-9]\d*$/.test(url.search)))
    throw new Error("Unsafe GitHub API path refused.");
  const res = await fetchImpl(url, {
    redirect: "error",
    headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "skill-evidence" },
  });
  if (!res.ok) throw Object.assign(new Error(`GitHub API ${res.status} for ${path.split("?")[0]}`), { status: res.status, rateLimited: await isRateLimitedResponse(res) });
  return res.json();
}

async function getPages(fetchImpl, token, path, repo) {
  const all = [];
  // GitHub lists at most 3000 entries. Reading page 31 distinguishes exactly
  // 3000 (page 31 is empty) from more than 3000 (page 31 has rows).
  for (let page = 1; page <= 31; page++) {
    const rows = await getJson(fetchImpl, token, `${path}?per_page=100&page=${encodeURIComponent(page)}`, repo);
    requireProof(Array.isArray(rows) && rows.length <= 100, `Unexpected paginated response for ${path}.`);
    if (page === 31 && rows.length > 0) break;
    all.push(...rows);
    if (rows.length < 100) return all;
  }
  throw new Error(`${path} has more than 3000 entries; the check cannot read them all`);
}

/**
 * Merge queue: PR files/commits follow the live branch (A -> B -> A), so read both from the immutable proven SHA.
 * Returns undefined when the inventory is missing, malformed, 300 or more files, or the commit list is incomplete.
 */
async function readProvenInventory(read, pr, expectedHead) {
  const range = await compare(read, pr.base.sha, expectedHead);
  const commits = [...range.commits];
  for (let page = 2; commits.length < range.total_commits && page <= 3; page++) {
    commits.push(...(await compare(read, pr.base.sha, expectedHead, page)).commits);
  }
  let fileRows;
  try {
    fileRows = completeFiles(range.files);
  } catch {
    return undefined;
  }
  return commits.length === range.total_commits ? { fileRows, commits } : undefined;
}
/** Returns {exitCode, lines}. All I/O goes through the injected fetch. */
export async function check({ REPO, PR_NUMBER, GH_TOKEN, EXPECTED_HEAD_SHA = "" }, fetchImpl = fetch, scopes = GEMINI_NON_FINANCIAL_SCOPES, now = () => new Date()) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(REPO ?? "") || !/^\d+$/.test(PR_NUMBER ?? "") || !positiveInteger(PR_NUMBER) || !GH_TOKEN) {
    throw new Error("REPO, PR_NUMBER and GH_TOKEN are required");
  }
  const prefix = repositoryPrefix(REPO);
  const base = `${prefix}/pulls/${encodeURIComponent(PR_NUMBER)}`;
  let pr = await getJson(fetchImpl, GH_TOKEN, base, REPO);
  const read = (path) => getJson(fetchImpl, GH_TOKEN, `${prefix}${path}`, REPO);
  // Merge queue only (set from queueRevision.mjs): the judged head must be the revision proven to have built the group.
  if (EXPECTED_HEAD_SHA && pr.head?.sha !== EXPECTED_HEAD_SHA) {
    return { exitCode: 1, headSha: pr.head?.sha, lines: [`skill-evidence: the PR head ${pr.head?.sha} is not the revision proven to have built this merge group (${EXPECTED_HEAD_SHA}); it moved after the group was built.`] };
  }
  let fileRows;
  let commits;
  if (EXPECTED_HEAD_SHA) {
    const inventory = await readProvenInventory(read, pr, EXPECTED_HEAD_SHA);
    if (!inventory) {
      return { exitCode: 1, headSha: pr.head.sha, lines: ["skill-evidence: complete PR file inventory is unavailable."] };
    }
    ({ fileRows, commits } = inventory);
    pr = { ...pr, changed_files: fileRows.length, commits: commits.length };
  } else {
    fileRows = await getPages(fetchImpl, GH_TOKEN, `${base}/files`, REPO);
  }  const names = new Set(fileRows.map((row) => row?.filename));
  if (fileRows.length !== pr.changed_files || names.size !== fileRows.length ||
      fileRows.some((row) => typeof row?.filename !== "string" || !row.filename ||
        (row.status === "renamed" && (typeof row.previous_filename !== "string" || !row.previous_filename)))) {
    return { exitCode: 1, headSha: pr.head.sha, lines: ["skill-evidence: complete PR file inventory is unavailable."] };
  }
  const files = fileRows.flatMap((row) => [row.filename, row.previous_filename].filter(Boolean));
  // The PR's own range: head plus every commit GitHub lists for the PR.
  // A main commit from before the PR is not accepted as a certified SHA.
  commits ??= await getPages(fetchImpl, GH_TOKEN, `${base}/commits`, REPO);
  const carryLines = [];
  const own = commits.map((c) => c.sha);
  const commitText = commits.map((c) => c.commit?.message ?? "").join("\n");
  own.push(pr.head.sha);
  const isPrCommit = async (sha) => own.some((c) => c.startsWith(sha.toLowerCase()));
  const context = { repo: REPO, pr: PR_NUMBER, head: pr.head.sha, fetchImpl, token: GH_TOKEN };
  const completeCommits = pr.commits === commits.length && commits.length < 250 &&
    new Set(own.slice(0, -1)).size === commits.length && commits.every((commit) =>
      fullSha(commit.sha) && typeof commit.commit?.message === "string" && commit.commit.message.trim().length > 0);
  const verifiedReports = new Map();
  const registered = scopes.get(Number(PR_NUMBER));
  const geminiEligible = await hasNonFinancialScope(pr, fileRows, registered, read);
  const result = await evaluate({ body: pr.body ?? "", files, isPrCommit, commitText,
    canonicalReviewUrl: (url) => sameCommentUrl(url, REPO, PR_NUMBER),
    head: pr.head.sha, geminiEligible, now: now(),
    geminiSeat2Review: (evidence) => completeCommits
      ? verifySignedSeat2(evidence, context, verifiedReports, async (sha) => {
        const proof = await carryCertificate(sha, { pr, commits, fileRows, repo: REPO, prNumber: PR_NUMBER, read });
        carryLines.push(...proof.filter((text) => !carryLines.includes(text)));
      })
      : Promise.resolve(["Complete PR commit history is required to check review independence."]),
    alternateReview: (evidence) => completeCommits
      ? verifyAlternateReview(evidence, context, verifiedReports, registered)
      : Promise.resolve(["Complete PR commit history is required to check review independence."]),
    localReview: (evidence) => verifyLocalReview(evidence, {
      ...context,
      carry: async (sha) => {
        const proof = await carryCertificate(sha, { pr, commits, fileRows, repo: REPO, prNumber: PR_NUMBER, read });
        carryLines.push(...proof.filter((text) => !carryLines.includes(text)));
      },
    }),
  });
  // Merge queue only: the inventory above was read over several calls. Re-read the live head after all of them and
  // refuse unless it is still the revision proven to have built the group.
  if (EXPECTED_HEAD_SHA && (await getJson(fetchImpl, GH_TOKEN, base, REPO)).head?.sha !== EXPECTED_HEAD_SHA) {
    return { exitCode: 1, headSha: pr.head.sha, lines: ["skill-evidence: PR head moved while it was being verified; it is no longer the revision proven to have built this merge group."] };
  }  if (!result.required) {
    return { exitCode: 0, headSha: pr.head.sha, lines: ["skill-evidence: no money, permission or gate paths touched; not required."] };
  }
  if (result.ok && verifiedReports.size > 0) {
    const [current, ...unchanged] = await Promise.all([
      getJson(fetchImpl, GH_TOKEN, base, REPO),
      ...[...verifiedReports].map(async ([url, prior]) => {
        const current = await readSignedReport(url, context);
        return current.body === prior.body && current.updatedAt === prior.updatedAt;
      }),
    ]);
    if (current.head?.sha !== pr.head.sha || current.base?.sha !== pr.base?.sha || current.body !== pr.body ||
        unchanged.includes(false)) {
      return { exitCode: 1, headSha: pr.head.sha, lines: ["skill-evidence: PR head, base or evidence changed during verification."] };
    }
  }
  if (result.ok) return { exitCode: 0, headSha: pr.head.sha, lines: ["skill-evidence: section present and consistent.", ...carryLines, FORM_ONLY] };
  return {
    exitCode: 1,
    headSha: pr.head.sha,
    lines: [
      "skill-evidence: FAILED",
      ...result.problems.map((p) => `- ${p}`),
      "",
      FORM_ONLY,
      "",
      `Add this to the PR body and fill it in:\n\n${TEMPLATE}`,
      SEAT2_SIGNED_HELP,
      "Registered scopes can provide the registered Gemini model (AutoFlow Slack review permalink) and independent Codex (local:<UUID>). Both need separate same-PR report links and the full current head SHA.",
    ],
  };
}

/** One printed line: control characters (CR, LF, ESC and the rest) become spaces so PR data cannot forge log lines (Sonar S5145). */
export function safeLogLine(line) {
  return String(line).replace(/[\u0000-\u001f\u007f]/g, " ");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const { exitCode, lines } = await check(process.env);
    (exitCode ? console.error : console.log)(lines.map(safeLogLine).join("\n"));
    process.exitCode = exitCode;
  } catch (e) {
    console.error(safeLogLine(e.message));
    process.exitCode = 1;
  }
}
