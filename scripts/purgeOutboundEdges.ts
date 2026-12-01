/**
 * SCRUM-1023 phase 1d round 4: the enumeration behind the outbound-reference proof, produced FROM the schema and the impact
 * map (never by hand). One entry per typed id field of every table that can join the purge set, with the verdict the
 * outbound rule gives the edge. The architecture doc embeds this table; the census test fails when they differ.
 */
import schema from "../convex/schema";
import { outboundVerdict, type OutboundVerdict } from "../convex/utils/purgeOutbound";
import { PURGE_IMPACT_MAP, PURGE_TARGET_CLASSES } from "../convex/utils/purgeImpactMap";
import { allReferences, type ValidatorLike } from "./schemaIdReferences";

export interface OutboundEdge {
  table: string;
  tableClass: string;
  path: string;
  target: string;
  targetClass: string;
  verdict: OutboundVerdict;
}

const byText = (a: string, b: string): number => a.localeCompare(b);

/** Tables whose rows can be in the purge set: every purge-target class (a row of any of them is deleted by a purge). */
export const purgeableTables = (): string[] =>
  Object.keys(PURGE_IMPACT_MAP).filter((t) => PURGE_TARGET_CLASSES.has(PURGE_IMPACT_MAP[t])).sort(byText);

/** Typed id fields (schema v.id) of every purgeable table, deduplicated (a union table lists each member once). */
export function outboundEdges(): OutboundEdge[] {
  const purgeable = new Set(purgeableTables());
  const seen = new Set<string>();
  const edges: OutboundEdge[] = [];
  for (const r of allReferences()) {
    if (!purgeable.has(r.table)) continue;
    const key = `${r.table}.${r.path}->${r.target}`;
    if (seen.has(key)) continue;
    seen.add(key);
    edges.push({
      table: r.table, tableClass: PURGE_IMPACT_MAP[r.table], path: r.path, target: r.target,
      targetClass: PURGE_IMPACT_MAP[r.target] ?? "STORAGE", verdict: outboundVerdict(r.table, r.target).verdict,
    });
  }
  return edges.sort((a, b) => byText(`${a.table}.${a.path}`, `${b.table}.${b.path}`));
}

/**
 * Typed STRING id fields: a string that names a row of another table by an id the schema does not type. They are not
 * v.id edges, so the schema cannot enumerate them; the rule still covers them (it reads every id-shaped token of a row).
 * Listed here so a human reviews each: [table, field, what it names].
 */
export const TYPED_STRING_ID_FIELDS: ReadonlyArray<readonly [string, string, string]> = [
  ["accountingEvents", "sourceId", "the row named by sourceType (deposit, sale, application, expense, payment)"],
  ["journalEntries", "sourceId", "the row named by sourceType"],
  ["receivableDocuments", "sourceId", "the row named by sourceType (sale, deposit, application)"],
  ["depositApplications", "eventSourceId", "the row named by eventSourceType"],
];

const topFieldKinds = (table: string): Record<string, string> => {
  const v = (schema.tables as unknown as Record<string, { validator: ValidatorLike }>)[table].validator;
  const top = (x: ValidatorLike): Array<[string, ValidatorLike]> =>
    x.kind === "object" ? Object.entries(x.fields ?? {}) : x.kind === "union" ? (x.members ?? []).flatMap(top) : [];
  const out: Record<string, string> = {};
  for (const [name, f] of top(v)) out[name] = f.kind === "union" ? (f.members ?? []).map((m) => m.kind).sort((a, b) => Number(a > b) - Number(a < b)).join("|") : f.kind;
  return out;
};

/** Top-level string fields of a purgeable table whose name ends in Id (not a v.id): "table.field". */
export const stringIdFieldCandidates = (): string[] =>
  purgeableTables().flatMap((t) =>
    Object.entries(topFieldKinds(t)).filter(([name, kind]) => /Id$/.test(name) && /(^|\|)string(\||$)/.test(kind)).map(([name]) => `${t}.${name}`),
  ).sort(byText);

/**
 * String fields named *Id that hold an id the purge does NOT own: an external provider's identifier, or text. Each says why
 * the outbound rule can ignore it (it names no row of this database).
 */
export const OPAQUE_STRING_ID_FIELDS: ReadonlyArray<readonly [string, string, string]> = [
  ["canonicalPayments", "providerTransactionId", "the payment provider's own transaction id; the rule still reads it as a token, so an id of this database in it is judged like any other"],
];
/** The markdown table the doc embeds (one row per table.path -> target). */
export function outboundEdgesMarkdown(): string {
  const rows = outboundEdges().map(
    (e) => `| ${e.table} (${e.tableClass}) | ${e.path} | ${e.target} (${e.targetClass}) | ${e.verdict} |`,
  );
  return ["| table (class) | typed id field | target (class) | verdict |", "| --- | --- | --- | --- |", ...rows].join("\n");
}
