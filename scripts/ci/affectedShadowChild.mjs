/**
 * SCRUM-1149 phase 2(c): the shadow computation, run as a CHILD PROCESS by selectUnitTests.mjs.
 *
 * Reads `{ root, event, payload, switchValue, changed, budgetMs }` as JSON on stdin and writes
 * `{ report, summary }` as one JSON document on stdout. The parent bounds it by process (timeout, SIGKILL,
 * output cap): a timer inside one process cannot interrupt synchronous CPU work, a killed child can never hold
 * the required plan hostage. Any failure here is the parent's "no report".
 */
import { readFileSync } from "node:fs";
import { affectedSummary, computeAffectedReport } from "./affectedPlan.mjs";

const input = JSON.parse(readFileSync(0, "utf8"));
const report = computeAffectedReport(input);
process.stdout.write(JSON.stringify({ report, summary: affectedSummary(report) }));
