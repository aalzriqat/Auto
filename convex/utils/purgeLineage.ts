/**
 * SCRUM-1023 Phase 1d (owner ruling 2026-11-27, invariant I17 extended): the commitment LINEAGE is the unit that leaves, not one root.
 * READ-ONLY and pure: it works on rows the manifest already read.
 *
 * A lineage unit is the connected set of commitment roots and claims linked by TYPED id fields only (`lineageRootId`,
 * `restoredFromRootId`, `restoredFromClaimId`, `rootId`); free text such as `resolvedReason` never links. A unit is a candidate
 * when one of its roots is CONSUMED by a sale that is in the purge. It joins, all members at once, only when it has no problem:
 *  - every root is CONSUMED or RELEASED (an OPEN root is the car's live commitment: COMMITMENT_CURRENT_FOR_VEHICLE);
 *  - every CONSUMED root names a purged sale it is BOUND to (same vehicle, and same customer or the sale's quote is the root's
 *    head quote) and no other root of any lineage names that sale;
 *  - every claim is unconsumed or consumed by a purged sale;
 *  - the DEFINING evidence row of every claim whose root is not a bound CONSUMED root is itself in the purge: kept evidence of ANY
 *    status refuses COMMITMENT_EVIDENCE_KEPT (a restored lineage has no live deal that could still need it);
 *  - no id the unit names is unread (deleted or foreign): COMMITMENT_ROW_UNREAD.
 * The join runs inside the closure fixpoint and is RE-CHECKED on the final set: a member in the purge while a sibling is not
 * refuses (all-or-nothing).
 */
import type { ManifestRefusal, PurgeSet, Row } from "./purgeSurvivors";

export const ROOTS = "commitmentRoots";
export const CLAIMS = "vehicleCommitmentClaims";

/** Where each kind of claim evidence lives, and the one state in which it is finished history (for the root of a bound sale). */
export const EVIDENCE: Readonly<Record<string, { table: string; field: string; terminal?: string }>> = {
  DEPOSIT: { table: "deposits", field: "depositId", terminal: "REFUNDED" },
  FINANCE: { table: "financeApplications", field: "applicationId", terminal: "CANCELLED" },
  RESERVATION: { table: "vehicleReservations", field: "reservationId" },
};

/** Findings listed in the manifest (the return limit is 16 MiB; the table is capped, the total is always reported). */
export const LINEAGE_FINDING_CAP = 200;

export interface LineageFinding {
  rootId: string;
  claimId: string | null;
  status: string;
  evidenceId: string | null;
  evidence: "kept" | "purged" | "unread" | "none";
  reason: string;
}

export interface LineageResult { findings: LineageFinding[]; findingsTotal: number }

type Code = "COMMITMENT_CURRENT_FOR_VEHICLE" | "COMMITMENT_SHARED_LINEAGE" | "COMMITMENT_EVIDENCE_KEPT" | "COMMITMENT_ROW_UNREAD";
interface Problem { code: Code; reason: string }

interface Unit {
  roots: Row[];
  claims: Row[];
  /** Ids the unit names that no scanned row answers to. */
  unread: string[];
  /** Typed edges, to tell a directly named sibling (covered by the per-row checks) from a transitive one. */
  edges: Map<string, Set<string>>;
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** Connected components of roots and claims over typed id fields. */
function buildUnits(tableRows: ReadonlyMap<string, Row[]>): Unit[] {
  const roots = tableRows.get(ROOTS) ?? [];
  const claims = tableRows.get(CLAIMS) ?? [];
  const rows = new Map<string, Row>([...roots, ...claims].map((r) => [r._id, r]));
  const parent = new Map<string, string>();
  const find = (id: string): string => {
    let cur = id;
    while ((parent.get(cur) ?? cur) !== cur) cur = parent.get(cur) ?? cur;
    parent.set(id, cur);
    return cur;
  };
  const edges = new Map<string, Set<string>>();
  const link = (a: string, b: string): void => {
    if (a === "" || b === "") return;
    parent.set(find(a), find(b));
    (edges.get(a) ?? edges.set(a, new Set()).get(a)!).add(b);
    (edges.get(b) ?? edges.set(b, new Set()).get(b)!).add(a);
  };
  for (const r of roots) { parent.set(r._id, find(r._id)); link(r._id, text(r.lineageRootId)); link(r._id, text(r.restoredFromRootId)); }
  for (const c of claims) { parent.set(c._id, find(c._id)); link(c._id, text(c.rootId)); link(c._id, text(c.restoredFromClaimId)); }
  const groups = new Map<string, Unit>();
  const rootIds = new Set(roots.map((r) => r._id));
  for (const id of new Set([...parent.keys(), ...edges.keys()])) {
    const key = find(id);
    const unit = groups.get(key) ?? { roots: [], claims: [], unread: [], edges };
    const row = rows.get(id);
    if (!row) unit.unread.push(id);
    else if (rootIds.has(id)) unit.roots.push(row);
    else unit.claims.push(row);
    groups.set(key, unit);
  }
  return [...groups.values()].filter((u) => u.roots.length + u.claims.length > 0);
}

interface View {
  set: PurgeSet;
  sales: ReadonlyMap<string, Row>;
  /** How many roots (any lineage, any status) name each sale. */
  rootsPerSale: ReadonlyMap<string, number>;
  evidence: ReadonlyMap<string, Row>;
}

function view(set: PurgeSet, tableRows: ReadonlyMap<string, Row[]>): View {
  const rootsPerSale = new Map<string, number>();
  for (const r of tableRows.get(ROOTS) ?? []) {
    const sale = text(r.consumedBySaleId);
    if (sale !== "") rootsPerSale.set(sale, (rootsPerSale.get(sale) ?? 0) + 1);
  }
  const evidence = new Map<string, Row>();
  for (const table of ["deposits", "financeApplications", "vehicleReservations"]) for (const r of tableRows.get(table) ?? []) evidence.set(r._id, r);
  return { set, sales: new Map((tableRows.get("sales") ?? []).map((s) => [s._id, s])), rootsPerSale, evidence };
}

/** A CONSUMED root that names a purged sale it is bound to, and that is the only root naming it. */
function isBoundConsumed(root: Row, v: View): boolean {
  const saleId = text(root.consumedBySaleId);
  const sale = v.sales.get(saleId);
  if (root.status !== "CONSUMED" || !sale || !v.set.has(saleId)) return false;
  const sameDeal = sale.customerId === root.customerId || (root.headQuoteId !== undefined && root.headQuoteId === sale.quoteId);
  return sale.vehicleId === root.vehicleId && sameDeal && v.rootsPerSale.get(saleId) === 1;
}

const evidenceIdOf = (claim: Row): string => {
  const rule = EVIDENCE[text(claim.evidenceKind)];
  return rule ? text(claim[rule.field]) : "";
};

function claimFinding(claim: Row, root: Row | undefined, v: View, boundRoot: boolean): { finding: LineageFinding; problem: Problem | null } {
  const evidenceId = evidenceIdOf(claim);
  const row = v.evidence.get(evidenceId);
  const where: LineageFinding["evidence"] = evidenceId === "" ? "none" : row === undefined ? "unread" : v.set.has(evidenceId) ? "purged" : "kept";
  let problem: Problem | null = null;
  let reason = boundRoot ? "claim of a bound CONSUMED root: judged by its evidence" : "claim of a restored or released member: its evidence must leave too";
  if (!boundRoot && where === "kept") { problem = { code: "COMMITMENT_EVIDENCE_KEPT", reason: "a lineage member's claim rests on evidence that is kept" }; reason = problem.reason; }
  if (!boundRoot && (where === "unread" || where === "none")) { problem = { code: "COMMITMENT_ROW_UNREAD", reason: "a lineage member's claim names evidence that was not read" }; reason = problem.reason; }
  return { finding: { rootId: text(claim.rootId), claimId: claim._id, status: text(claim.status), evidenceId: evidenceId === "" ? null : evidenceId, evidence: where, reason }, problem };
}

/** Everything wrong with a candidate unit, with one finding per root and claim. */
function judge(unit: Unit, v: View): { problems: Problem[]; findings: LineageFinding[] } {
  const problems: Problem[] = [];
  const findings: LineageFinding[] = [];
  const rootById = new Map(unit.roots.map((r) => [r._id, r]));
  if (unit.unread.length > 0) problems.push({ code: "COMMITMENT_ROW_UNREAD", reason: "the lineage names a root or claim that was not read (deleted or another organization's)" });
  const bound = new Set(unit.roots.filter((r) => isBoundConsumed(r, v)).map((r) => r._id));
  for (const root of unit.roots) {
    let reason = "bound CONSUMED root of a purged sale";
    if (root.status === "OPEN") { reason = "an OPEN root is the vehicle's live commitment"; problems.push({ code: "COMMITMENT_CURRENT_FOR_VEHICLE", reason }); }
    else if (root.status === "CONSUMED" && !bound.has(root._id)) { reason = "a CONSUMED root is not proven to be a purged sale's one commitment"; problems.push({ code: "COMMITMENT_SHARED_LINEAGE", reason }); }
    else if (root.status === "RELEASED") reason = "a RELEASED member of the lineage";
    findings.push({ rootId: root._id, claimId: null, status: text(root.status), evidenceId: null, evidence: "none", reason });
  }
  // R2: a lineage with no CONSUMED root is a standalone released lineage. The writers that release a root leave its claims ACTIVE
  // (`releaseRootIfNoLiveBasis` in utils/commitmentWriters.ts patches only the root), so ACTIVE and RELEASED are the two consistent claim states; a CONSUMED (or any other) claim
  // under a root that was never consumed is inconsistent data. What protects a real customer is the evidence rule, not the claim status.
  const standalone = !unit.roots.some((r) => r.status === "CONSUMED");
  for (const claim of unit.claims) {
    if (standalone && claim.status !== "ACTIVE" && claim.status !== "RELEASED") problems.push({ code: "COMMITMENT_SHARED_LINEAGE", reason: "a claim of a standalone released lineage is neither ACTIVE nor RELEASED (inconsistent data)" });
    const consumer = text(claim.consumedBySaleId);
    if (consumer !== "" && !v.set.has(consumer)) problems.push({ code: "COMMITMENT_SHARED_LINEAGE", reason: "a claim of the lineage was consumed by a sale that stays" });
    const made = claimFinding(claim, rootById.get(text(claim.rootId)), v, bound.has(text(claim.rootId)));
    findings.push(made.finding);
    if (made.problem) problems.push(made.problem);
  }
  return { problems, findings };
}

/**
 * A candidate is a lineage with a CONSUMED root of a purged sale, or (R2, standalone RELEASED lineage) a lineage with NO CONSUMED member
 * that a claim seeds through a typed evidence id that is in the purge (its application or deposit is a purged root). `judge` then demands
 * that every member is RELEASED and every claim's evidence is purged; a lineage no claim of which rests on purged evidence never joins.
 */
const isCandidate = (unit: Unit, v: View): boolean => {
  if (unit.roots.some((r) => r.status === "CONSUMED")) return unit.roots.some((r) => r.status === "CONSUMED" && v.set.has(text(r.consumedBySaleId)));
  return unit.claims.some((c) => { const id = evidenceIdOf(c); return id !== "" && v.set.has(id); });
};

/** Inside the closure fixpoint: a candidate unit without a problem joins in full. True when the set grew. */
export function joinLineages(set: PurgeSet, tableRows: ReadonlyMap<string, Row[]>): boolean {
  const v = view(set, tableRows);
  let grew = false;
  for (const unit of buildUnits(tableRows)) {
    if (!isCandidate(unit, v) || judge(unit, v).problems.length > 0) continue;
    for (const r of unit.roots) if (!set.has(r._id)) { set.add(ROOTS, r._id); grew = true; }
    for (const c of unit.claims) if (!set.has(c._id)) { set.add(CLAIMS, c._id); grew = true; }
  }
  return grew;
}

/** The final-set re-check: refusals of every problem of a candidate, and of any member left behind by a partial lineage. */
export function finishLineages(set: PurgeSet, tableRows: ReadonlyMap<string, Row[]>, out: ManifestRefusal[]): LineageResult {
  const v = view(set, tableRows);
  const all: LineageFinding[] = [];
  for (const unit of buildUnits(tableRows)) {
    const members = [...unit.roots, ...unit.claims];
    const inSet = members.filter((m) => set.has(m._id));
    const candidate = isCandidate(unit, v);
    if (!candidate && inSet.length === 0) continue;
    const { problems, findings } = judge(unit, v);
    all.push(...findings);
    const seen = new Set<string>();
    if (candidate) {
      for (const p of problems) {
        if (seen.has(p.code + p.reason)) continue;
        seen.add(p.code + p.reason);
        out.push({ code: p.code, table: ROOTS, detail: p.reason, count: 1 });
      }
    }
    // All-or-nothing: a kept sibling that is only transitively linked is not seen by the per-row checks.
    const kept = members.filter((m) => !set.has(m._id));
    const uncovered = inSet.length > 0 ? kept.filter((m) => ![...(unit.edges.get(m._id) ?? [])].some((n) => set.has(n))) : [];
    if (uncovered.length > 0) out.push({ code: "COMMITMENT_SHARED_LINEAGE", table: ROOTS, detail: "part of a commitment lineage is in the purge and a sibling is not: a lineage leaves whole or not at all", count: uncovered.length });
  }
  const sorted = all.toSorted((a, b) => `${a.rootId}|${a.claimId ?? ""}`.localeCompare(`${b.rootId}|${b.claimId ?? ""}`));
  return { findings: sorted.slice(0, LINEAGE_FINDING_CAP), findingsTotal: sorted.length };
}
