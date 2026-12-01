/**
 * SCRUM-1023 Phase 1d round 4 (B4): the OUTBOUND-reference proof. READ-ONLY, pure.
 *
 * A row joins the purge set by CLOSURE (it names a purged id). Closure proves that the row belongs WITH the purge; it
 * does not prove that everything the row names also goes. A purged payment allocation that names a KEPT receivable
 * document changes that document's outstanding figure the moment it is deleted.
 *
 * Invariant: every typed id a purged row of a purge-target table holds names a row that is also in the purge set, unless
 * the edge (source table -> target table) is DESCRIPTIVE (the purged row only describes the target; deleting it leaves the
 * target's meaning unchanged) or COVERED by a named proof that judges that exact edge. No approval lifts this refusal:
 * there is deliberately no approval parameter.
 *
 * "Typed id" is read as every id-shaped token of the row (the same superset the closure uses), so a typed STRING id
 * (sourceId, eventSourceId) and an id inside a nested object or array are covered without a per-field list that could
 * miss a new field. The enumeration of edges lives in scripts/purgeOutboundEdges.ts and is pinned to the schema.
 */
import { PURGE_IMPACT_MAP, PURGE_TARGET_CLASSES, type PurgeImpactClass } from "./purgeImpactMap";
import type { ManifestRefusal, PurgeSet, Row, TokenIndex } from "./purgeSurvivors";

export type OutboundVerdict = "MUST_BE_PURGED" | "DESCRIPTIVE" | "COVERED";

/** Why an edge into a table of this class may leave the purge set. Every class that is not a purge target is listed. */
export const DESCRIPTIVE_CLASS_REASON: Readonly<Partial<Record<PurgeImpactClass, string>>> = {
  KEEP: "master or configuration data (customer, user, account, branch): the purged row only describes it",
  REFUSE_IF_REFERENCED: "a record that survives and is judged from its own side (vehicle, hold, task): findSurvivors refuses a kept one that names the purge",
  AUDIT: "history about a record, joined or refused by its subject (purgeAuditRows.ts)",
  ADJUST: "a counter or balance the purge adjusts itself, not a record the purged row owns",
  NOT_APPLICABLE: "a table the purge never reads or writes",
  FORWARD_LINKED: "a commercial deal a live row also holds simply stays (round 1 R7, scope.test.ts); only deals held by nothing live leave (joinForwardLinked)",
};

/**
 * Edges between two purge-target tables that ANOTHER proof judges, each tied to the proof. An entry is not a waiver: the
 * named proof must refuse the unsafe shapes of exactly that edge, or the entry is wrong.
 */
export const OUTBOUND_COVERED: Readonly<Record<string, string>> = {
  "vehicleCommitmentClaims->deposits": "purgeCommitments.ts checkCommitments:284 judges every kept row a leaving claim names (COMMITMENT_EVIDENCE_LIVE / _KEPT / _SHARED_LINEAGE / _ROW_UNREAD)",
  "vehicleCommitmentClaims->financeApplications": "purgeCommitments.ts checkCommitments:284 (same proof, application evidence)",
  "depositApplications->deposits": "purgeLegacyProofs.ts checkKeptDepositReportGuard:135 (a purged application of a KEPT deposit may not shift convex/reports.ts)",
  "payrollItems->sales": "purgeRootProofs.ts joinOwnedChildren:48 + proveExplicitRoots:178 (ruling B: a cancelled run's item only describes a sale; payment and ledger effects refuse)",
  "accountingEvents->accountingEvents": "purgeManifestPairs.ts checkPairs:65 (INCOMPLETE_REVERSAL_PAIR: a reversal pair leaves whole or not at all)",
};

const MUST_REASON = "a purge deletes rows of this table, so a kept one would change meaning";

/** The verdict for one edge. File storage (no impact class) is judged by the storage list, not here. */
export function outboundVerdict(table: string, target: string): { verdict: OutboundVerdict; reason: string } {
  const cls = PURGE_IMPACT_MAP[target];
  if (cls === undefined) return { verdict: "DESCRIPTIVE", reason: "file storage: judged by the storage list (purgeSurvivors.storageRefs)" };
  if (!PURGE_TARGET_CLASSES.has(cls) || cls === "FORWARD_LINKED") return { verdict: "DESCRIPTIVE", reason: DESCRIPTIVE_CLASS_REASON[cls] ?? "unclassified class" };
  const covered = OUTBOUND_COVERED[`${table}->${target}`];
  if (covered) return { verdict: "COVERED", reason: covered };
  return { verdict: "MUST_BE_PURGED", reason: MUST_REASON };
}

/**
 * A purged row of a purge-target table whose tokens name a KEPT row of a purge-target table (and not through a covered or
 * descriptive edge) refuses, once per table. The row's own id and ids of rows in the set never count. A row already in
 * `shared` is refused as SHARED_WITH_LIVE and is not judged twice.
 */
export function checkOutboundReferences(
  set: PurgeSet, tableRows: ReadonlyMap<string, Row[]>, tok: TokenIndex, shared: ReadonlyMap<string, string>, out: ManifestRefusal[],
): void {
  const tableOf = new Map<string, string>();
  for (const [table, rows] of tableRows) for (const row of rows) tableOf.set(row._id, table);
  for (const [table, rows] of tableRows) {
    if (!PURGE_TARGET_CLASSES.has(PURGE_IMPACT_MAP[table])) continue;
    let count = 0;
    const targets = new Set<string>();
    for (const row of rows) {
      if (!set.has(row._id) || shared.has(row._id)) continue;
      const kept = tok.of(row).flatMap((t) => {
        const target = tableOf.get(t);
        return target !== undefined && !set.has(t) && outboundVerdict(table, target).verdict === "MUST_BE_PURGED" ? [target] : [];
      });
      if (kept.length === 0) continue;
      count += 1;
      for (const target of kept) targets.add(target);
    }
    if (count > 0) {
      out.push({
        code: "OUTBOUND_REFERENCE_KEPT", table, count,
        detail: `a purged row names a KEPT row of ${[...targets].sort().join(", ")}: deleting it would change what that row means, and no approval lifts this`,
      });
    }
  }
}
