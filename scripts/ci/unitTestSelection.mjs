/**
 * SCRUM-1025: decides what the unit workflow runs for a pull request. Two
 * answers only.
 *
 *   docs-only  every changed file is documentation no test reads. Nothing to
 *              test; the coverage report is re-used from the base commit.
 *   full       everything. This is the answer to ANY doubt: a non-PR event, a
 *              path the allow-list does not name, a file status other than
 *              added/modified/deleted, an unreadable or empty change list, no
 *              reusable base coverage.
 */

/** @typedef {{ status?: string, path: string, oldMode?: string, newMode?: string }} ChangedFile  git raw-diff status letter, path and the two file modes */
/** @typedef {{ switch: string, effective: string, status: "selected" | "full" | "ineligible", reason: string, selected?: string[], total?: number, parts?: Record<string, number>, unlistedAmbient?: string[] }} AffectedReport  what the affected run would be (SCRUM-1149 shadow; informational) */
/** @typedef {{ mode: "full" | "docs-only", reason: string, baseRunId?: string | null, baseSha?: string, affected?: AffectedReport }} Decision */

/**
 * Documentation no test reads (pinned by scripts/ci/unitTestSelection.test.ts).
 * A path under one of these is docs-only only if it ALSO has a documentation
 * extension: `docs/testing/x.test.ts` is a test and `docs/agents/helper.ts` is
 * source, wherever they sit. preflight.mjs `isDocsPath` was considered and not
 * reused: it admits any Markdown file anywhere and denies only JS/TS/JSON under
 * docs/, so `docs/x.py` or `docs/x.sh` would pass; this gate allow-lists instead.
 */
export const DOCS_ONLY_PREFIXES = ["docs/audit-tasks/", "docs/agents/", "docs/testing/"];
const PRINTABLE_ASCII = /^[\x20-\x7e]+$/;
const DOC_EXTENSION = /\.(?:md|mdx|txt|png|jpe?g|gif|svg|webp|pdf)$/i;
const DOCS_ONLY_PATTERNS = [
  /^docs\/[^/]+\.md$/, // top-level planning documents
  /^(?:00|01)-[^/]+\.md$/,
  /^phase-\d\d-[^/]+\.md$/,
  /^Prompt\.md$/,
];

/**
 * @param {string} p
 * @returns {boolean}
 */
export function isDocsOnlyPath(p) {
  // Printable ASCII only. `git diff -z` prints a path verbatim (no quoting), so a
  // name with a control, bidi or non-ASCII character is not judged here at all:
  // it is not documentation this gate knows, and the answer is full.
  return PRINTABLE_ASCII.test(p) && DOC_EXTENSION.test(p) && (DOCS_ONLY_PREFIXES.some((x) => p.startsWith(x)) || DOCS_ONLY_PATTERNS.some((r) => r.test(p)));
}

/**
 * @param {string} reason
 * @returns {Decision}
 */
const full = (reason) => ({ mode: "full", reason });

/**
 * The only modes a documentation file may have: a regular, non-executable file
 * (100644), with 000000 on the side that does not exist (before an add, after a
 * delete). A symlink (120000), a gitlink (160000), an executable (100755), a
 * mode change and any mode git may add later are not documentation.
 * @type {Record<string, [string, string]>}
 */
const REGULAR_MODES = { A: ["000000", "100644"], M: ["100644", "100644"], D: ["100644", "000000"] };

/**
 * @param {{ event: string | undefined, changed: ChangedFile[] | null | undefined, baseCoverageAvailable: boolean }} input
 * @returns {Decision}
 */
export function classifyChange({ event, changed, baseCoverageAvailable }) {
  if (event !== "pull_request") return full(`event '${String(event)}' always runs the full suite`);
  if (!Array.isArray(changed) || changed.length === 0) return full("changed-file list unavailable or empty");
  const entries = changed.map((c) => ({
    status: String(c?.status ?? ""),
    path: String(c?.path ?? ""),
    oldMode: String(c?.oldMode ?? ""),
    newMode: String(c?.newMode ?? ""),
  }));
  if (entries.some((e) => !e.path || !e.status || !e.oldMode || !e.newMode)) return full("changed-file list malformed");
  const odd = entries.find((e) => !/^[AMD]$/.test(e.status));
  if (odd) return full(`${odd.path} has status ${odd.status} (only added, modified and deleted files are understood)`);
  const irregular = entries.find((e) => REGULAR_MODES[e.status].join() !== [e.oldMode, e.newMode].join());
  if (irregular) {
    return full(`${irregular.path} has mode ${irregular.oldMode} -> ${irregular.newMode} (only regular 100644 files are documentation)`);
  }

  if (entries.every((e) => isDocsOnlyPath(e.path))) {
    return baseCoverageAvailable
      ? { mode: "docs-only", reason: "only documentation no test reads changed" }
      : full("docs-only change but no reusable base coverage report");
  }
  const outside = entries.find((e) => !isDocsOnlyPath(e.path));
  return full(`${outside?.path} is not documentation the tests are known not to read`);
}

const RAW_RECORD = /^:([0-7]{6}) ([0-7]{6}) [0-9a-f]{40,64} [0-9a-f]{40,64} ([A-Z])$/;

/**
 * Parses `git diff --raw -z --no-renames --no-abbrev`. Per the git-diff
 * documentation (raw output format), each record is
 * `:<srcmode> <dstmode> <srcsha> <dstsha> <status>` NUL `<path>` NUL, and `-z`
 * prints the path verbatim. A truncated, mis-shaped or rename/copy record (those
 * carry two paths and a score) is an error, which the caller turns into full.
 * @param {string} text
 * @returns {{ status: string, path: string, oldMode: string, newMode: string }[]}
 */
export function parseRawDiff(text) {
  const raw = String(text);
  if (raw === "") return [];
  if (!raw.endsWith("\0")) throw new Error("unparseable raw diff: output is truncated");
  const fields = raw.slice(0, -1).split("\0");
  if (fields.length % 2 !== 0) throw new Error("unparseable raw diff: a record has no path");
  /** @type {{ status: string, path: string, oldMode: string, newMode: string }[]} */
  const out = [];
  for (let index = 0; index < fields.length; index += 2) {
    const match = RAW_RECORD.exec(fields[index]);
    if (!match || fields[index + 1] === "") throw new Error(`unparseable raw diff record: ${JSON.stringify(fields[index].slice(0, 80))}`);
    out.push({ status: match[3], path: fields[index + 1], oldMode: match[1], newMode: match[2] });
  }
  return out;
}
/** SCRUM-1149: repository variable read by the `unit-plan` job (`vars.AUTOFLOW_AFFECTED_UNIT_TESTS`, passed through `env`). */
export const AFFECTED_SWITCH_VARIABLE = "AUTOFLOW_AFFECTED_UNIT_TESTS";

/**
 * SCRUM-1149: `off` for unset, empty, `off` and ANY other value (a typo must never turn a gate on). `on` is
 * accepted but behaves as `shadow` until phases 2(d) and 2(e). Lives here, in the module every run loads, so
 * the switch can be read even when the shadow code cannot be.
 * @param {unknown} value
 * @returns {"off" | "shadow" | "on"}
 */
export function parseAffectedSwitch(value) {
  const text = typeof value === "string" ? value.trim().toLowerCase() : "";
  return text === "shadow" || text === "on" ? text : "off";
}

/**
 * SCRUM-1149 phase 2(c): the parent's strict view of what the shadow child process may say. The child is untrusted:
 * whatever it prints, the parent rebuilds a FRESH object from an explicit allow-list of fields and types, and anything
 * else (an unknown field, a wrong type, a value out of bounds) is "no report". Nothing here recurses, so a deeply nested
 * value cannot overflow the stack. Lives here, in a module with no imports, so the parent awaits no shadow module.
 */
const MAX_FILES = 20_000;
const MAX_PATH_LENGTH = 400;
const MAX_REASON_LENGTH = 600;
const MAX_SUMMARY_LENGTH = 200_000;
const MAX_PARTS = 24;
const MAX_PART_NAME = 80;
const MAX_COUNT = 1_000_000;

const STATUS = new Set(["selected", "full", "ineligible"]);
const SWITCH = new Set(["shadow", "on"]);
const REPORT_FIELDS = new Set(["switch", "effective", "status", "reason", "selected", "total", "parts", "unlistedAmbient"]);

const isCount = (value) => typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_COUNT;
const isText = (value, max) => typeof value === "string" && value.length <= max;

function fileList(value, name) {
  if (!Array.isArray(value) || value.length > MAX_FILES) throw new Error(`${name} is not a bounded array`);
  const out = [];
  for (const entry of value) {
    if (!isText(entry, MAX_PATH_LENGTH)) throw new Error(`${name} holds something that is not a short string`);
    out.push(entry);
  }
  return out;
}

/**
 * @param {unknown} raw the parsed stdout of the child
 * @returns {{ report: { switch: "shadow" | "on", effective: "shadow", status: "selected" | "full" | "ineligible", reason: string, selected?: string[], total?: number, parts?: Record<string, number>, unlistedAmbient?: string[] }, summary: string }}
 * @throws when the answer is not exactly the allowed shape
 */
export function parseChildAnswer(raw) {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("shadow child answered something that is not a report");
  const keys = Object.keys(raw);
  if (keys.length !== 2 || !keys.includes("report") || !keys.includes("summary")) throw new Error("shadow child answer has unexpected fields");
  const { report: source, summary } = raw;
  if (!isText(summary, MAX_SUMMARY_LENGTH)) throw new Error("shadow child summary is not bounded text");
  if (typeof source !== "object" || source === null || Array.isArray(source)) throw new Error("shadow child report is not an object");
  for (const key of Object.keys(source)) if (!REPORT_FIELDS.has(key)) throw new Error(`shadow child report has an unknown field ${key.slice(0, 40)}`);
  if (!SWITCH.has(source.switch)) throw new Error("shadow child report has a bad switch");
  if (source.effective !== "shadow") throw new Error("shadow child report has a bad effective mode");
  if (!STATUS.has(source.status)) throw new Error("shadow child report has a bad status");
  if (!isText(source.reason, MAX_REASON_LENGTH)) throw new Error("shadow child report has a bad reason");
  const report = { switch: source.switch, effective: "shadow", status: source.status, reason: source.reason };
  if (source.selected !== undefined) report.selected = fileList(source.selected, "selected");
  if (source.unlistedAmbient !== undefined) report.unlistedAmbient = fileList(source.unlistedAmbient, "unlistedAmbient");
  if (source.total !== undefined) {
    if (!isCount(source.total)) throw new Error("shadow child report has a bad total");
    report.total = source.total;
  }
  if (source.parts !== undefined) {
    const parts = source.parts;
    if (typeof parts !== "object" || parts === null || Array.isArray(parts)) throw new Error("shadow child report has bad parts");
    const names = Object.keys(parts);
    if (names.length > MAX_PARTS) throw new Error("shadow child report has too many parts");
    report.parts = {};
    for (const name of names) {
      if (name.length > MAX_PART_NAME || !isCount(parts[name])) throw new Error("shadow child report has a bad part");
      report.parts[name] = parts[name];
    }
  }
  if (report.status === "selected" && (report.selected === undefined || report.total === undefined)) throw new Error("shadow child report is selected without a selection");
  return { report, summary };
}
