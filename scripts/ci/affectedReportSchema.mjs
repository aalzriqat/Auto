/**
 * SCRUM-1149 phase 2(c): the parent's strict view of what the shadow child process may say.
 *
 * The child is untrusted input: whatever it prints, the parent rebuilds a FRESH object from an explicit allow-list
 * of fields and types, and anything else (an unknown field, a wrong type, a value out of bounds) is "no report".
 * Nothing here recurses, so a deeply nested value cannot overflow the stack; unknown fields are rejected before
 * they are ever read. Pure and dependency-free on purpose: it is the one piece of shadow-side logic the required
 * path loads.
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
