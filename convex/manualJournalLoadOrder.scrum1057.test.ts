/**
 * NON-PILOT-CERTIFYING: opens the manual-journal doors by mocking the pilot switch off (SCRUM-1057 stage B; the switch stays on in the shipped build).
 *
 * SCRUM-1057 stage B, Part 1: the manual-journal door must stay outside the
 * posting engine's import closure.
 *
 * Stage A left one edge: postingEngine -> accountingPeriods -> accountingReports
 * -> depositApplications -> workflowHooks -> workflow/reversal -> accounting/reversals
 * -> financialAudit (the door, which imports the engine back). Six tests then failed
 * with "Cannot access ... before initialization" when the door was first loaded
 * lazily by convex-test at call time.
 *
 * Two tests:
 *  1. STRUCTURAL (covers production): no module in the engine's static import
 *     closure resolves to financialAudit.ts. Convex bundles with esbuild, not
 *     Vite, so the load-order test below says nothing about the production
 *     bundle; the absence of a cycle does.
 *  2. LOAD ORDER (Vite/vitest evaluation order only): NO convex module is
 *     imported statically in this file before the first mutation, so the door
 *     is first loaded lazily through convex-test's module glob, which is the
 *     order that failed. A static `import "./financialAudit"` here would hide
 *     the defect (verified: it passes against the broken edge), so do not add one.
 *
 * This file is a Node-side test (node:fs, like scrum802OptOutCensus.test.ts); it is never bundled by Convex.
 */
import { describe, expect, test, vi } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { api } from "./_generated/api";
import { seedManualJournalWorld } from "../test-utils/manualJournalPilotFixture";

vi.mock("./utils/pilotSwitches", async (importOriginal) => ({ ...(await importOriginal<typeof import("./utils/pilotSwitches")>()), MANUAL_JOURNALS_PILOT_DISABLED: false }));

const MODULE_GLOB = import.meta.glob("./**/*.*s");

const CONVEX_DIR = resolve(__dirname);
const IMPORT_RE = /(?:^|\n)\s*(?:import|export)\s+(?!type\b)[^;]*?from\s+"(\.[^"]*)"/g;

function resolveModule(from: string, spec: string): string | null {
  const base = resolve(dirname(from), spec);
  for (const candidate of [`${base}.ts`, join(base, "index.ts")]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** Static (non-type) import closure of an entry file: module -> the module that first imported it. */
function importClosure(entry: string): Map<string, string | null> {
  const parent = new Map<string, string | null>([[entry, null]]);
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.shift() as string;
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(IMPORT_RE)) {
      const resolved = resolveModule(file, match[1]);
      if (resolved && !parent.has(resolved)) {
        parent.set(resolved, file);
        queue.push(resolved);
      }
    }
  }
  return parent;
}

describe("SCRUM-1057: the door is outside the posting engine's import closure", () => {
  test("no module reachable from postingEngine imports financialAudit", () => {
    const engine = join(CONVEX_DIR, "accounting", "postingEngine.ts");
    const door = join(CONVEX_DIR, "financialAudit.ts");
    const closure = importClosure(engine);
    expect(closure.size).toBeGreaterThan(20); // the scan really walked the graph
    const chain: string[] = [];
    if (closure.has(door)) {
      for (let f: string | null = door; f; f = closure.get(f) ?? null) chain.unshift(relative(CONVEX_DIR, f));
    }
    expect(chain.join(" -> ")).toBe("");
  });

  test("approval posts when the door is first loaded lazily at call time", async () => {
    const w = await seedManualJournalWorld(MODULE_GLOB, "load_order");
    const created = await w.asPoster.mutation(api.financialAudit.createManualJournal, {
      orgId: w.orgId,
      memo: "Load order",
      lines: w.lines,
      idempotencyKey: "load_order_1",
      accountingDate: Date.now(),
    });
    await w.asReviewer.mutation(api.financialAudit.approveManualJournal, { orgId: w.orgId, draftId: created.draftId });
    const draft = await w.t.run((ctx) => ctx.db.get(created.draftId));
    expect(draft?.status).toBe("POSTED");
    expect(draft?.journalEntryId).toBeDefined();
  });
});