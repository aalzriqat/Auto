// @vitest-environment node
/**
 * SCRUM-1057 part 3a: source-scan pins for the manual-journal mark. A reader nets a manual amount only from lines carrying
 * `manualJournal: true` and from the manual fields of a balance-snapshot row, so the places that may WRITE them are a closed set:
 *
 *   - `manualJournal` on a journal line: the posting engine (manual event type only) and the reversal engine (a mirror line only
 *     when the original line it undoes is marked, under the manual event type). There is no backfill in part 3a;
 *   - `manualDebitMinor` / `manualCreditMinor` / `manualOnly` on a snapshot row: `incrementAccountSnapshot` (through
 *     `manualSnapshotFields`);
 *   - `incrementAccountSnapshot(..., manual)`: the posting engine and the reversal engine only;
 *   - a snapshot row is inserted by `incrementAccountSnapshot` only. (The org reset deletes rows by registry and the purge code
 *     only computes a plan; neither sets these fields.)
 * A new writer fails this test and has to be argued for. This is a scan of the source text of production files, not a proof of
 * behaviour: behaviour is the mark and readers suites.
 * Also pins H3: the engine and the reversal path use the loaded row's own id, never the payload's spelling of it.
 */
import { describe, expect, test } from "vitest";

// The file system comes from the Node process (this suite runs in the node environment), by URL, so no path module is needed.
const fs = process.getBuiltinModule("node:fs");
const ROOT = new URL(".", import.meta.url);

function sources(dir: URL, prefix: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return entry.name === "_generated" || entry.name === "node_modules" ? [] : sources(new URL(`${entry.name}/`, dir), `${prefix}${entry.name}/`);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") && !entry.name.endsWith(".d.ts") ? [`${prefix}${entry.name}`] : [];
  });
}
const strip = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
const FILES = sources(ROOT, "").map((name) => ({ name, text: strip(fs.readFileSync(new URL(name, ROOT), "utf8")) }));
const filesMatching = (pattern: RegExp) => FILES.filter((file) => pattern.test(file.text)).map((file) => file.name).sort();
const read = (name: string) => FILES.find((file) => file.name === name)!.text;

describe("SCRUM-1057 3a: who may write the mark and the manual snapshot fields", () => {
  test("the scan reads the production files it claims to", () => {
    expect(FILES.length).toBeGreaterThan(200);
    expect(filesMatching(/incrementAccountSnapshot\(/)).toContain("accounting/postingEngine.ts");
  });

  test("`manualJournal:` is set on a journal line only by the posting engine and the reversal engine (and declared in the schema)", () => {
    expect(filesMatching(/\bmanualJournal\s*:/)).toEqual([
      "accounting/postingEngine.ts", "accounting/reversals.ts", "schema/generalLedger.schema.ts",
    ]);
  });

  test("the engines set the mark only under the manual event type, and in exactly one expression each", () => {
    const engine = read("accounting/postingEngine.ts");
    const reversal = read("accounting/reversals.ts");
    expect(engine.match(/manualJournal\s*:/g)).toHaveLength(1);
    expect(engine).toContain("...(manual ? { manualJournal: true as const } : {})");
    expect(engine).toContain("const manual = cmd.eventType === MANUAL_JOURNAL_EVENT");
    expect(reversal.match(/manualJournal\s*:/g)).toHaveLength(1);
    expect(reversal).toContain("...(manual ? { manualJournal: true as const } : {})");
    expect(reversal).toContain("const manualEvent = original.eventType === MANUAL_JOURNAL_EVENT");
    expect(reversal).toContain("const manual = manualEvent && originalLines[i].manualJournal === true");
  });

  test("the manual snapshot fields are written only by the snapshot primitive and its helper", () => {
    expect(filesMatching(/\b(manualDebitMinor|manualCreditMinor|manualOnly)\s*:/)).toEqual([
      "accounting/accountSnapshots.ts", "accounting/manualMark.ts", "schema/generalLedger.schema.ts",
    ]);
  });

  test("a snapshot row is inserted by incrementAccountSnapshot only", () => {
    expect(filesMatching(/\.insert\(\s*"accountBalanceSnapshots"/)).toEqual(["accounting/accountSnapshots.ts"]);
  });

  test("only the posting engine and the reversal engine pass `manual` to incrementAccountSnapshot", () => {
    const passing = FILES.filter((file) => {
      const calls = file.text.match(/incrementAccountSnapshot\(\s*ctx\s*,\s*\{[\s\S]*?\}\s*\)/g) ?? [];
      return calls.some((call) => /\bmanual\b/.test(call));
    }).map((file) => file.name).sort();
    expect(passing).toEqual(["accounting/postingEngine.ts", "accounting/reversals.ts"]);
  });
});

describe("SCRUM-1057 3a H3: the engine and the reversal path use the loaded row's own id", () => {
  test("a posted line stores the loaded bank row's _id, not the payload's spelling", () => {
    const engine = read("accounting/postingEngine.ts");
    expect(engine).toContain("bankIds.set(lineIdx, bank._id)");
    expect(engine).toContain("bankAccountId: bankIds.get(l.lineNumber - 1)");
    expect(engine).not.toMatch(/bankAccountId:\s*bankId\b/);
  });

  test("the reversal engine keys on the loaded original's _id, never on the command's id", () => {
    const reversal = read("accounting/reversals.ts");
    expect(reversal).toContain("original._id");
    expect(reversal).not.toMatch(/reversalOfEventId:\s*cmd\.reversalOfEventId/);
    expect(reversal).not.toMatch(/originalEventId:\s*cmd\.reversalOfEventId/);
    expect(reversal).not.toMatch(/ctx\.db\.patch\(\s*cmd\.reversalOfEventId/);
  });

  test("the manual reversal request stores the proven draft's _id", () => {
    const door = read("manualJournalReversal.ts");
    expect(door).toContain("const { event, draft } = await proveManualJournal");
    expect(door).toContain("draftId: draft._id");
  });
});
