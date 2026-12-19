/**
 * SCRUM-1149 phase 2(c): reads the repository and runs the pure `affected`
 * selection (affectedGraph.mjs, affectedSelection.mjs). Used by
 * selectUnitTests.mjs in shadow mode only: its result is reported, never acted
 * on, until phases 2(d) and 2(e) land.
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { resolveTrustedGitExecutable } from "../trustedGit.mjs";
import { buildGraph } from "./affectedGraph.mjs";
import { alwaysRunScenarioFiles, checkEligibility, selectAffected } from "./affectedSelection.mjs";

const CODE_FILE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
export const AMBIENT_INPUTS_FILE = "scripts/ci/ambientInputs.json";
/** Wall-clock bound for the shadow computation (measured 5 to 7 s); beyond it the report says full and the plan is untouched. */
export const SHADOW_BUDGET_MS = 90_000;

/**
 * Every tracked file with its source (code files only). A tracked code file that
 * cannot be read throws: the caller reports the full suite.
 * @param {string} root
 */
export function loadRepoFiles(root) {
  const listing = execFileSync(resolveTrustedGitExecutable(), ["ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  return listing
    .split("\0")
    .filter(Boolean)
    .map((file) => ({ path: file, source: CODE_FILE.test(file) ? readFileSync(path.join(root, file), "utf8") : "" }));
}

/** @param {string} root @returns {unknown[]} every parsed `regression/scenarios/**\/*.scenario.json` */
export function loadScenarioRecords(root) {
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".scenario.json")) out.push(JSON.parse(readFileSync(full, "utf8")));
    }
  };
  walk(path.join(root, "regression", "scenarios"));
  return out;
}

/**
 * What the AFFECTED run would be for this pull request. Never throws.
 * `status`: `selected` (a reduced set), `full` (the selector refused: any doubt) or `ineligible` (event, fork, label).
 * @param {{ root: string, event: string | undefined, payload: unknown, switchValue: "shadow" | "on", changed: { status: string, path: string }[], budgetMs?: number }} input
 */
export function computeAffectedReport({ root, event, payload, switchValue, changed, budgetMs = SHADOW_BUDGET_MS }) {
  const deadline = Date.now() + budgetMs;
  const base = { switch: switchValue, effective: "shadow" };
  try {
    const eligibility = checkEligibility({ event, payload });
    if (!eligibility.eligible) return { ...base, status: "ineligible", reason: eligibility.reason };
    const config = JSON.parse(readFileSync(path.join(root, AMBIENT_INPUTS_FILE), "utf8"));
    const scenarios = alwaysRunScenarioFiles(loadScenarioRecords(root));
    if (!scenarios.ok) return { ...base, status: "full", reason: scenarios.reason };
    const files = loadRepoFiles(root);
    if (Date.now() > deadline) throw new Error("affected selection exceeded its time budget");
    const graph = buildGraph(files, { deadline });
    const selection = selectAffected({ graph, changed, config, scenarioFiles: scenarios.files });
    if (!selection.ok) return { ...base, status: "full", reason: selection.reason };
    return { ...base, status: "selected", reason: "static closure, always-run set and ambient tests", selected: selection.tests, total: selection.total, parts: selection.parts, unlistedAmbient: selection.unlistedAmbient };
  } catch (error) {
    return { ...base, status: "full", reason: `affected selection failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/**
 * Markdown for `$GITHUB_STEP_SUMMARY`: how to read it is in the ADR, "How to read shadow results".
 * @param {{ switch: string, status: string, reason: string, selected?: string[], total?: number, parts?: Record<string, number>, unlistedAmbient?: string[] }} report
 */
export function affectedSummary(report) {
  const lines = ["## Affected unit tests (shadow)", "", `Switch: \`${report.switch}\`. This run still executes the FULL suite; nothing below changes what runs.`, ""];
  if (report.status === "selected" && report.selected && report.total) {
    lines.push(`Would run **${report.selected.length} of ${report.total}** test files.`, "", "| Part | Files |", "| --- | --- |");
    for (const [name, count] of Object.entries(report.parts ?? {})) lines.push(`| ${name} | ${count} |`);
    if (report.unlistedAmbient && report.unlistedAmbient.length > 0) {
      lines.push("", `${report.unlistedAmbient.length} ambient test(s) are not in scripts/ci/ambientInputs.json. They are treated as always-run (safe); add them to tierA or to a group with reviewed triggers:`, ...report.unlistedAmbient.map((file) => `- \`${file}\``));
    }
  } else {
    lines.push(`Would run the full suite (${report.status}): ${report.reason}`);
  }
  return `${lines.join("\n")}\n`;
}
