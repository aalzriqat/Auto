import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import schema from "../convex/schema";
import { DESCRIPTIVE_CLASS_REASON, OUTBOUND_COVERED, outboundVerdict } from "../convex/utils/purgeOutbound";
import { PURGE_IMPACT_MAP, PURGE_TARGET_CLASSES } from "../convex/utils/purgeImpactMap";
import {
  OPAQUE_STRING_ID_FIELDS, TYPED_STRING_ID_FIELDS, outboundEdges, outboundEdgesMarkdown, purgeableTables, stringIdFieldCandidates,
} from "./purgeOutboundEdges";

/**
 * SCRUM-1023 phase 1d round 4: the outbound-reference enumeration is generated from the schema and the impact map and pinned
 * here. A new typed id field, a new purgeable table, a changed class or a stale allow-list entry fails until the doc table
 * (docs/architecture/scrum1023-purge-invariants.md, section 14) is regenerated and the edge is judged.
 */
const DOC = readFileSync(resolve(process.cwd(), "docs/architecture/scrum1023-purge-invariants.md"), "utf8");
const BLOCK = /<!-- outbound-edges:start -->\r?\n([\s\S]*?)\r?\n<!-- outbound-edges:end -->/;

describe("purge outbound reference census (SCRUM-1023 round 4)", () => {
  test("the doc embeds exactly the table generated from the schema and the impact map", () => {
    const match = BLOCK.exec(DOC);
    expect(match, "the doc has the outbound-edges block").not.toBeNull();
    expect((match?.[1] ?? "").replace(/\r/g, "")).toBe(outboundEdgesMarkdown());
  });

  test("every purgeable table is enumerated and every edge has a verdict", () => {
    const tables = new Set(outboundEdges().map((e) => e.table));
    // A purgeable table with no typed id field at all would be invisible here: there are none, and one appearing is a finding.
    expect([...purgeableTables()].filter((t) => !tables.has(t))).toEqual([]);
    for (const e of outboundEdges()) expect(["MUST_BE_PURGED", "DESCRIPTIVE", "COVERED"], `${e.table}.${e.path}`).toContain(e.verdict);
  });

  test("every class that is not a purge target (or is forward linked) has a stated reason", () => {
    const classes = new Set(Object.values(PURGE_IMPACT_MAP));
    const needReason = [...classes].filter((c) => !PURGE_TARGET_CLASSES.has(c) || c === "FORWARD_LINKED").sort();
    expect(needReason.filter((c) => !DESCRIPTIVE_CLASS_REASON[c])).toEqual([]);
    expect(Object.keys(DESCRIPTIVE_CLASS_REASON).filter((c) => !needReason.includes(c as never))).toEqual([]);
  });

  test("every covered entry is a real edge between two purge-target tables (no stale entry), with a proof named", () => {
    const real = new Set(outboundEdges().filter((e) => e.targetClass !== "FORWARD_LINKED" && PURGE_TARGET_CLASSES.has(e.targetClass as never)).map((e) => `${e.table}->${e.target}`));
    expect(Object.keys(OUTBOUND_COVERED).filter((k) => !real.has(k))).toEqual([]);
    for (const [key, entry] of Object.entries(OUTBOUND_COVERED)) expect(entry.proof, key).toMatch(/\.ts /);
  });

  test("every covered entry names EXACTLY the schema fields that join the pair: a new field naming the target fails here until judged", () => {
    for (const [key, entry] of Object.entries(OUTBOUND_COVERED)) {
      const [table, target] = key.split("->");
      const fields = outboundEdges().filter((e) => e.table === table && e.target === target).map((e) => e.path).sort((a, b) => a.localeCompare(b));
      expect(fields, key).toEqual([...entry.fields].sort((a, b) => a.localeCompare(b)));
    }
  });

  test("typed STRING id fields: each candidate of a purgeable table is either listed as a typed id or as opaque, with a reason", () => {
    const listed = new Set([...TYPED_STRING_ID_FIELDS, ...OPAQUE_STRING_ID_FIELDS].map(([t, f]) => `${t}.${f}`));
    expect(stringIdFieldCandidates().filter((c) => !listed.has(c))).toEqual([]);
    const candidates = new Set(stringIdFieldCandidates());
    expect([...listed].filter((c) => !candidates.has(c))).toEqual([]);
  });

  test("mutation control: an edge into a purge-target table is MUST_BE_PURGED unless a class reason or a covered entry says otherwise", () => {
    expect(outboundVerdict("paymentAllocations", "receivableDocuments").verdict).toBe("MUST_BE_PURGED");
    expect(outboundVerdict("paymentAllocations", "customers").verdict).toBe("DESCRIPTIVE");
    expect(outboundVerdict("financeApplications", "commercialDeals").verdict).toBe("DESCRIPTIVE");
    expect(outboundVerdict("vehicleCommitmentClaims", "deposits").verdict).toBe("COVERED");
    expect(schema).toBeDefined();
  });
});
