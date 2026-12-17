/**
 * SCRUM-1025 CLI for the Tests workflow's `unit-plan` job.
 *
 *   node scripts/ci/selectUnitTests.mjs --event <name> --out <selection.json>
 *
 * Writes the decision (mode full | docs-only, a reason, and for docs-only the
 * base commit and run whose coverage is re-used) to --out and to $GITHUB_OUTPUT. It exits 0 with
 * mode=full on every error: an undecidable change is the full suite, never a
 * skip.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolveTrustedGitExecutable } from "../trustedGit.mjs";
import { AFFECTED_SWITCH_VARIABLE, classifyChange, parseAffectedSwitch, parseChildAnswer, parseRawDiff } from "./unitTestSelection.mjs";

/** @typedef {import("./unitTestSelection.mjs").Decision} Decision */
/** @typedef {{ id: number, head_sha: string, head_branch: string, conclusion: string }} WorkflowRun */
/** @typedef {{ name: string, expired: boolean }} RunArtifact */
/** @typedef {{ workflow_runs?: WorkflowRun[], artifacts?: RunArtifact[] }} GhResponse */
/** @typedef {(args: string[]) => GhResponse | Promise<GhResponse>} GhFn  GitHub REST GET (path in args[0]) as parsed JSON */

/**
 * The newest successful push run of the Tests workflow on `sha` that still has
 * an unexpired `coverage-report` artifact, or null. `gh(args)` returns parsed JSON.
 */
/**
 * @param {{ repo: string, sha: string, gh: GhFn }} input
 * @returns {Promise<string | null>}
 */
export async function findBaseCoverageRun({ repo, sha, gh }) {
  if (!/^[0-9a-f]{40}$/.test(sha) || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return null;
  const runs = await gh([
    `repos/${repo}/actions/workflows/test.yml/runs?head_sha=${sha}&event=push&status=success&per_page=5`,
  ]);
  for (const run of runs?.workflow_runs ?? []) {
    if (run.head_sha !== sha || run.head_branch !== "main" || run.conclusion !== "success") continue;
    const artifacts = await gh([`repos/${repo}/actions/runs/${run.id}/artifacts?name=coverage-report&per_page=5`]);
    const live = (artifacts?.artifacts ?? []).some((a) => a.name === "coverage-report" && a.expired === false);
    if (live) return String(run.id);
  }
  return null;
}

const git = (root, args) => execFileSync(resolveTrustedGitExecutable(), args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

/**
 * GitHub REST GET through `fetch`, authenticated with the job's token, so no
 * program is resolved through PATH (Sonar S4036). A non-2xx answer or a missing
 * token throws, and `decide` turns any throw into the full suite.
 * @type {GhFn}
 */
export async function ghJson([requestPath]) {
  const token = process.env.GH_TOKEN;
  if (!token) throw new Error("GH_TOKEN is not set");
  const response = await fetch(`https://api.github.com/${requestPath}`, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
    },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`GitHub GET ${requestPath.split("?")[0]} answered ${response.status}`);
  return response.json();
}

/** Hard bound on the shadow child process. Well under unit-plan's 15 minutes; a kill is "no report", never a failed plan. */
export const SHADOW_CHILD_TIMEOUT_MS = 60_000;
/** The child's whole JSON document may not exceed this; a larger one is killed and is "no report". */
const SHADOW_CHILD_MAX_BYTES = 8 * 1024 * 1024;
/** Job-summary text produced by the child, keyed by its report (kept out of the plan file). */
const SUMMARIES = new WeakMap();

/** The default, or a smaller positive override (tests only). */
function childTimeoutMs() {
  const override = Number(process.env.AUTOFLOW_AFFECTED_CHILD_TIMEOUT_MS);
  return Number.isInteger(override) && override > 0 && override < SHADOW_CHILD_TIMEOUT_MS ? override : SHADOW_CHILD_TIMEOUT_MS;
}

/** `unit-plan.json` -> `unit-plan.affected.json`: where the shadow report goes, so the required plan is never rewritten. */
export function affectedPlanPath(planPath) {
  return planPath.replace(/(\.json)?$/, ".affected.json");
}

/** A failure to write the REQUIRED plan or outputs: never swallowed, whatever the switch, exactly like origin/main. */
class RequiredWriteError extends Error {
  /** @param {unknown} cause */
  constructor(cause) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
  }
}

/** The only variables the shadow child inherits: no GITHUB_*, no tokens, nothing it could use to touch the job's own files. */
const CHILD_ENV_KEYS = ["PATH", "Path", "HOME", "USERPROFILE", "SystemRoot", "SYSTEMROOT", "windir", "TEMP", "TMP", "TMPDIR", "LANG", "LC_ALL"];

/** @param {Record<string, string | undefined>} env */
export function childEnvironment(env) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const key of CHILD_ENV_KEYS) if (typeof env[key] === "string") out[key] = env[key];
  return out;
}

/**
 * Runs the shadow computation in a CHILD PROCESS and returns its report, or throws. A timer in this process cannot
 * interrupt synchronous work (a regex, a loop); a killed child can. Nothing of the shadow code is imported here.
 * @param {object} input JSON-serialisable input of computeAffectedReport
 * @returns {{ report: NonNullable<Decision["affected"]>, summary: string }}
 */
function runShadowChild(input) {
  const result = spawnSync(process.execPath, [path.join(import.meta.dirname ?? path.dirname(fileURLToPath(import.meta.url)), "affectedShadowChild.mjs")], {
    input: JSON.stringify(input),
    encoding: "utf8",
    timeout: childTimeoutMs(),
    killSignal: "SIGKILL",
    maxBuffer: SHADOW_CHILD_MAX_BYTES,
    cwd: input.root,
    env: childEnvironment(process.env),
    windowsHide: true,
  });
  if (result.error) throw new Error(`shadow child failed: ${result.error.message}`);
  if (result.signal) throw new Error(`shadow child ended by ${result.signal}`);
  if (result.status !== 0) throw new Error(`shadow child exited ${result.status}`);
  // Strict allow-list: a fresh object from known fields only; anything else is "no report". The validator lives in
  // unitTestSelection.mjs (no imports): this process awaits nothing but the synchronous, timeout-bounded spawn.
  return parseChildAnswer(JSON.parse(result.stdout));
}

/**
 * SCRUM-1149 phase 2(c): attach what the affected run WOULD be. The decision's
 * mode is untouched; `on` behaves as `shadow` until phases 2(d) and 2(e).
 * With the switch off nothing is spawned or imported.
 * @param {Decision} decision
 * @param {{ affectedSwitch?: string, eventPayload: () => unknown, beforeShadow?: (decision: Decision) => void }} affectedInput
 * @param {{ root: string, event: string | undefined, changed: { status: string, path: string }[] }} context
 * @returns {Promise<Decision>}
 */
async function withAffected(decision, affectedInput, context) {
  const switchValue = parseAffectedSwitch(affectedInput.affectedSwitch);
  if (switchValue === "off" || decision.mode !== "full") return decision;
  // The required plan and outputs are written BEFORE any shadow work, so nothing the child does can stand between them.
  try {
    affectedInput.beforeShadow?.(decision);
  } catch (error) {
    throw new RequiredWriteError(error);
  }
  try {
    const { report, summary } = runShadowChild({ ...context, payload: affectedInput.eventPayload(), switchValue });
    SUMMARIES.set(report, summary);
    return { ...decision, affected: report };
  } catch (error) {
    // No report, plan unchanged: the shadow code must never change what a required check does.
    console.log(`::warning title=Affected shadow::skipped: ${String(error instanceof Error ? error.message : error).replace(/[\r\n]+/g, " ").slice(0, 200)}`);
    return decision;
  }
}

/**
 * @param {{ root: string, event: string | undefined, repo: string, gh?: GhFn, affectedSwitch?: string, eventPayload?: unknown, beforeShadow?: (decision: Decision) => void }} input  eventPayload may be a function, read only when the switch is on; beforeShadow runs just before the shadow child is spawned
 * @returns {Promise<Decision>}
 */
export async function decide({ root, event, repo, gh = ghJson, affectedSwitch, eventPayload, beforeShadow }) {
  const extra = { affectedSwitch, beforeShadow, eventPayload: typeof eventPayload === "function" ? eventPayload : () => eventPayload };
  if (event !== "pull_request") {
    return await withAffected({ mode: "full", reason: `event '${event}' always runs the full suite` }, extra, { root, event, changed: [] });
  }
  // The checkout is the PR merge commit: first parent = the base it was merged
  // into, second = the head. Anything else is not understood, so it is full.
  const parents = git(root, ["rev-list", "--parents", "-n", "1", "HEAD"]).trim().split(" ").slice(1);
  if (parents.length !== 2) {
    return await withAffected({ mode: "full", reason: "HEAD is not a two-parent merge commit" }, extra, { root, event, changed: [] });
  }
  const [baseSha] = parents;
  const changed = parseRawDiff(git(root, ["diff", "--raw", "-z", "--no-renames", "--no-abbrev", baseSha, "HEAD"]));

  const first = classifyChange({ event, changed, baseCoverageAvailable: true });
  if (first.mode !== "docs-only") return await withAffected(first, extra, { root, event, changed });
  let baseRunId = null;
  try {
    baseRunId = await findBaseCoverageRun({ repo, sha: baseSha, gh });
  } catch {
    baseRunId = null;
  }
  const final = classifyChange({ event, changed, baseCoverageAvailable: baseRunId !== null });
  return final.mode === "docs-only" ? { ...final, baseRunId, baseSha } : await withAffected(final, extra, { root, event, changed });
}

/** The pull request event payload (`$GITHUB_EVENT_PATH`), or null when it is missing or not JSON. */
function readEventPayload(env, cwd) {
  if (!env.GITHUB_EVENT_PATH) return null;
  try {
    return JSON.parse(readFileSync(path.resolve(cwd, env.GITHUB_EVENT_PATH), "utf8"));
  } catch {
    return null;
  }
}

/**
 * Best effort: the console line and the job summary of the shadow report. Any failure is a warning.
 * @param {NonNullable<Decision["affected"]>} affected
 * @param {string} affectedSwitch
 * @param {Record<string, string | undefined>} env
 */
async function reportAffected(affected, affectedSwitch, env) {
  try {
    console.log(`affected shadow (${affectedSwitch}): ${affected.status}, ${affected.selected?.length ?? "-"} of ${affected.total ?? "-"} test files`);
    if (env.GITHUB_STEP_SUMMARY) {
      const summary = SUMMARIES.get(affected);
      if (summary) appendFileSync(env.GITHUB_STEP_SUMMARY, summary);
    }
  } catch (error) {
    console.log(`::warning title=Affected shadow::job summary not written: ${String(error instanceof Error ? error.message : error).replace(/[\r\n]+/g, " ").slice(0, 200)}`);
  }
}

/**
 * Decide, write the decision to `--out` and to `$GITHUB_OUTPUT`. Never throws
 * for an undecidable change: that is mode=full.
 * @param {string[]} args
 * @param {Record<string, string | undefined>} env
 * @param {string} cwd
 * @returns {Promise<Decision>}
 */
export async function main(args, env, cwd) {
  const arg = (name) => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const out = arg("--out");
  if (!out) throw new Error("--out is required");
  const affectedSwitch = parseAffectedSwitch(env[AFFECTED_SWITCH_VARIABLE]);
  let outputsWritten = false;
  /** The required part of the decision: the plan file and `$GITHUB_OUTPUT`, written once and never from anything the child produced. */
  const writeRequired = (required) => {
    if (outputsWritten) return;
    writeFileSync(path.resolve(cwd, out), `${JSON.stringify(required, null, 2)}\n`);
    const reason = String(required.reason).replace(/[\r\n]+/g, " ").slice(0, 300);
    console.log(`unit test selection: mode=${required.mode} (${reason})`);
    // The required outputs first: nothing optional may stand between a plan and its outputs.
    // One string, appended once, with the latch set first: a partial failure can never be followed by a second block.
    outputsWritten = true;
    if (env.GITHUB_OUTPUT) {
      const block = `mode=${required.mode}\nreason=${reason}\nbase_run_id=${required.baseRunId ?? ""}\nbase_sha=${required.baseSha ?? ""}\naffected_switch=${affectedSwitch}\n`;
      appendFileSync(env.GITHUB_OUTPUT, block);
    }
  };
  /** @type {Decision} */
  let decision;
  try {
    decision = await decide({
      root: cwd,
      event: arg("--event"),
      repo: env.GITHUB_REPOSITORY ?? "",
      affectedSwitch: env[AFFECTED_SWITCH_VARIABLE],
      eventPayload: () => readEventPayload(env, cwd),
      beforeShadow: writeRequired,
    });
  } catch (error) {
    // Only an undecidable change is mode=full. A failed write of the required plan or outputs is not one: it
    // propagates (exit 1) exactly as on origin/main, with the switch at any value.
    if (error instanceof RequiredWriteError) throw error.cause;
    decision = { mode: "full", reason: `selection failed: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (!decision.affected) {
    writeRequired(decision);
    return decision;
  }
  // REQUIRED (propagates): the plan file and $GITHUB_OUTPUT, written once in writeRequired. Everything below is BEST
  // EFFORT: the shadow report goes to its OWN file, never over the required plan, so no failure here can change it.
  const { affected, ...required } = decision;
  writeRequired(required);
  try {
    writeFileSync(affectedPlanPath(path.resolve(cwd, out)), `${JSON.stringify(decision, null, 2)}\n`);
  } catch (error) {
    console.log(`::warning title=Affected shadow::report file not written: ${String(error instanceof Error ? error.message : error).replace(/[\r\n]+/g, " ").slice(0, 200)}`);
    return required;
  }
  await reportAffected(affected, affectedSwitch, env);
  return decision;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2), process.env, process.cwd());
}