/**
 * SCRUM-1023 Phase 1: builds the purge DRY-RUN manifest. READ-ONLY, bounded.
 *
 * It never writes. Starting only from the explicit roots the caller names, it
 * grows the purge set to a fixpoint, then PROVES the removal is safe or says
 * exactly why not (a refusal is a normal return value, so the owner reads every
 * reason at once instead of fixing them one thrown error at a time).
 *
 * Mechanism, in the order the checks run:
 *  1. every root exists in this org and is in a purgeable state (deleted /
 *     cancelled / reversed). A live record is refused, never "approximately" purged.
 *  2. each table of the impact map (and the three root tables, as survivors) is
 *     read once through its org-leading index under a hard budget. A table too
 *     big to read completely, or a spent budget, REFUSES (OVER_BOUND) and the
 *     scan stops: an incomplete scan would be a silent miss.
 *  3. closure to a fixpoint, ledger included: a STRUCTURAL / LEDGER / DERIVED
 *     row joins when an id token in it is already in the set, UNLESS it also
 *     names a live sale/application/expense (SHARED_WITH_LIVE). Purged events
 *     bring their journals, purged journals bring their lines, and those line
 *     ids are tokens that pull in their bank aggregate items, so the survivor
 *     check below sees the FINAL set.
 *  4. commercial deals only the purged roots point at join; kept rows tied by
 *     one clearable link field become field clears; other kept rows that
 *     mention the set (root tables, REFUSE_IF_REFERENCED, the organization row)
 *     are surviving references. Audit rows whose SUBJECT is purged leave with it; one about a KEPT record that only mentions a purged id refuses (AUDIT_MIXED_SUBJECT).
 *  5. purged rows in a live money state refuse unless the owner approved the id.
 *  6. the ledger proof (`purgeManifestLedger`): complete reversed pairs linked
 *     both ways, zero net per period and account except owner-approved
 *     exceptions pinned to exact ids, open periods, snapshot room.
 *  7. phase 1d: listed trace rows join only when PROVEN (`purgeTraceRows`), commitment
 *     lineages join whole or not at all (`purgeLineage`), legacy rows and SETTLED
 *     payments are proven and period-checked (`purgeLegacyProofs`), protected ids
 *     never enter, and every approved id must have lifted something (the `settled`
 *     ledger). Once an OVER_BOUND refusal exists no derived judgment runs and ok
 *     stays false.
 */
import type { QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { loadRoots, refuseIn, type PurgeRoots, type Run } from "./purgeManifestRoots";
import { isOverBound, readOrganization, readTables, refuseProtected, type PurgeExtras } from "./purgeManifestReads";
import { PURGE_ROOT_SURVIVOR_INDEX } from "./purgeImpactMap";
import { selectAuditRows, type AuditKept } from "./purgeAuditRows";
import { refuseExceptions, refuseShared, refuseUnreachable } from "./purgeManifestRefusals";
import { checkConfirmedPaymentEvidence, type ConfirmedPaymentEvidence } from "./purgeEvidence";
import { checkHandover, type HandoverOverride } from "./purgeHandover";
import { checkCommitments, type CommitmentFindings, type CommitmentItem } from "./purgeCommitments";
import { finishLineages, joinLineages, type LineageFinding, type LineageResult } from "./purgeLineage";
import { checkVoucherNumbers, joinTraceRows, traceRefusals, traceView, type TraceView } from "./purgeTraceRows";
import { checkDepositLegacyProofs, checkKeptDepositReportGuard, checkLegacyPeriods, checkLiveApplicationOnKeptDeposit, type LegacyPeriodRows } from "./purgeLegacyProofs";
import { joinOwnedChildren, proveExplicitRoots, sharedExplicitRoots, type RootProof } from "./purgeRootProofs";
import { DEFAULT_PURGE_LIMITS, ReadBudget, type PurgeLimits } from "./purgeBudget";
import { checkPairs, normalizeApproved } from "./purgeManifestPairs";
import { checkOutboundReferences } from "./purgeOutbound";
import {
  checkLedger, readJournalLines,
  type AccountNet, type ApprovedException, type ExceptionItem, type LedgerRefusal, type SnapshotAdjustment,
} from "./purgeManifestLedger";
import {
  checkLiveStates, findSurvivors, growClosure, joinForwardLinked, namesLiveRoot, PurgeSet, sharedRoots, storageRefs, TokenIndex,
  type FieldClear, type ManifestRefusal, type Row, type StorageRef, type SurvivorFindings, type SurvivingReference,
} from "./purgeSurvivors";

export type { ApprovedException } from "./purgeManifestLedger";
export type { PurgeLimits } from "./purgeBudget";
export type { PurgeRoots } from "./purgeManifestRoots";
export type { PurgeExtras } from "./purgeManifestReads";
export type { ManifestRefusal, ManifestRefusalCode } from "./purgeSurvivors";

export interface PurgeManifest {
  ok: boolean;
  refusals: ManifestRefusal[];
  idsByTable: Record<string, string[]>;
  countsByTable: Record<string, number>;
  /** Audit rows that mention the purge set but are about a KEPT record: they refuse (AUDIT_MIXED_SUBJECT), never deleted. */
  auditRowsByTable: Record<string, number>;
  /** Phase 1b: audit rows that leave with the purge (their subject is purged) but also name a kept record. */
  auditRowsMentioningKept: AuditKept[];
  /** Phase 1b: every CONFIRMED lender payment of a purged application, itemized (no personal data). */
  confirmedPaymentEvidence: ConfirmedPaymentEvidence[];
  handoverOverrides: HandoverOverride[];
  /** Phase 1b: what proved each payroll-run and deposit root eligible. */
  rootProofs: RootProof[];
  /** Phase 1c: every commitment root and claim that leaves, with its evidence and the vehicle's kept OPEN root. */
  commitmentItems: CommitmentItem[];
  /** Phase 1d: every commitment root and claim of a candidate lineage, with its evidence (capped, see LINEAGE_FINDING_CAP). */
  lineageFindings: LineageFinding[];
  lineageFindingsTotal: number;
  /** Phase 1d: purged legacy `transactions` rows per accounting period. */
  legacyRowsByPeriod: LegacyPeriodRows[];
  survivingReferences: SurvivingReference[];
  /** Kept rows whose ONE link field into the purge set Phase 2 empties (instead of refusing). */
  fieldClears: FieldClear[];
  /** Storage files of purged rows, for Phase 2 to delete. */
  storageIds: StorageRef[];
  accountNet: AccountNet[];
  exceptionItems: ExceptionItem[];
  snapshotAdjustments: SnapshotAdjustment[];
  closedPeriodHits: string[];
  totals: { tables: number; rows: number; journals: number; journalLines: number; events: number; docsRead: number; rangesRead: number };
}

const byText = (a: string, b: string): number => a.localeCompare(b);

interface Grown {
  linesByJournal: Map<string, Doc<"journalLines">[]>;
  ledgerRefusals: LedgerRefusal[];
}

/**
 * The closure with the ledger inside it: purged events bring their journals, purged journals bring their lines, and
 * a line id is a token that pulls in its bank aggregate item, so the survivor check only ever sees the final set.
 */
async function growWithLedger(
  run: Run, tableRows: ReadonlyMap<string, Row[]>, tok: TokenIndex, rootClassIds: ReadonlySet<string>, shared: Map<string, string>,
  trace: { listed: ReadonlySet<string>; view: TraceView },
): Promise<Grown> {
  const grown: Grown = { linesByJournal: new Map(), ledgerRefusals: [] };
  const eventRows = new Map((tableRows.get("accountingEvents") ?? []).map((r) => [r._id, r]));
  const journalRows = new Map((tableRows.get("journalEntries") ?? []).map((r) => [r._id, r]));
  const skipped = new Set<string>();
  for (;;) {
    // Phase 1d: a proven, listed trace row and a whole commitment lineage join INSIDE the fixpoint, so what they bring is closed too.
    // They join BEFORE the closure looks at them: the lineage judges its own evidence, the closure's live-root guard must not pre-empt it.
    while (joinTraceRows(run.set, tableRows, trace.listed, trace.view) || joinLineages(run.set, tableRows)) { /* until stable */ }
    const before = run.set.ids.size;
    growClosure(run.set, tableRows, tok, rootClassIds, shared);
    // The closure grew the set: a lineage or trace row may now qualify, so look again before the ledger step.
    if (run.set.ids.size !== before) continue;
    for (const id of run.set.byTable.get("accountingEvents") ?? []) {
      const named = (eventRows.get(id) as Doc<"accountingEvents"> | undefined)?.journalEntryId;
      const journal = named ? journalRows.get(named) : undefined;
      if (!named || !journal || run.set.has(named) || shared.has(named)) continue;
      // A journal reached only by this forward link passes the same join guard as every other row.
      if (namesLiveRoot(tok.of(journal), run.set, rootClassIds)) shared.set(named, "journalEntries");
      else run.set.add("journalEntries", named);
    }
    const pending = [...(run.set.byTable.get("journalEntries") ?? [])].filter((id) => !grown.linesByJournal.has(id) && !skipped.has(id)).sort(byText);
    if (pending.length === 0 || run.budget.exhausted) return grown;
    for (const id of pending) {
      const lines = await readJournalLines(run.ctx, run.budget, id as Id<"journalEntries">, grown.ledgerRefusals);
      if (lines === null) { skipped.add(id); if (run.budget.exhausted) return grown; continue; }
      grown.linesByJournal.set(id, lines);
      for (const line of lines) {
        if (line.orgId !== run.orgId) continue;
        if (namesLiveRoot(tok.of(line as Row), run.set, rootClassIds)) shared.set(line._id, "journalLines");
        else run.set.add("journalLines", line._id);
      }
    }
  }
}

/** The purged rows of one ledger table (the rows came from that table's own scan, so the casts below are exact). */
function purgedRows(run: Run, tableRows: ReadonlyMap<string, Row[]>, table: string): Row[] {
  const purged = run.set.byTable.get(table) ?? new Set<string>();
  return (tableRows.get(table) ?? []).filter((row) => purged.has(row._id));
}

export async function buildPurgeManifest(
  ctx: QueryCtx,
  orgId: Id<"organizations">,
  roots: PurgeRoots,
  approvedRaw: ReadonlyArray<ApprovedException>,
  approvedLiveRowIds: ReadonlyArray<string> = [],
  approvedFieldClearIds: ReadonlyArray<string> = [],
  limits: PurgeLimits = DEFAULT_PURGE_LIMITS,
  extras: PurgeExtras = {},
): Promise<PurgeManifest> {
  const approved = normalizeApproved(approvedRaw);
  const approvedTraceIds = extras.approvedTraceIds ?? [];
  const protectedIds = new Set(extras.protectedIds ?? []);
  const run: Run = { ctx, orgId, budget: new ReadBudget(limits), refusals: [], set: new PurgeSet() };
  await loadRoots(run, roots);
  const tableRows = run.budget.exhausted ? new Map<string, Row[]>() : await readTables(run, limits.perTableCap);
  const organization = run.budget.exhausted ? null : await readOrganization(run);
  const tok = new TokenIndex();
  const rootClassIds = new Set(Object.keys(PURGE_ROOT_SURVIVOR_INDEX).flatMap((t) => (tableRows.get(t) ?? []).map((r) => r._id)));
  const shared = new Map<string, string>();
  joinOwnedChildren(run.set, tableRows);
  const grown = await growWithLedger(run, tableRows, tok, rootClassIds, shared, { listed: new Set(approvedTraceIds), view: traceView(orgId, run.set, tableRows, tok) });
  // Once ANY read bound is hit (a table over its cap, the budget, a journal read) the scan is incomplete: every judgment derived
  // from it is skipped, and OVER_BOUND alone keeps `ok` false.
  const stopped = (): boolean => run.budget.exhausted || run.refusals.some(isOverBound) || grown.ledgerRefusals.some(isOverBound);
  const done = !stopped();
  const ledgerRefusals: LedgerRefusal[] = [...grown.ledgerRefusals];
  const settled = new Set<string>(); // approved ids that lifted (or were judged for) a refusal: every other approved id is stale
  let auditRowsMentioningKept: AuditKept[] = [];
  let commitments: CommitmentFindings = { items: [], judged: new Set<string>() };
  let lineage: LineageResult = { findings: [], findingsTotal: 0 };
  let survivors: SurvivorFindings = { survivingReferences: [], auditRowsByTable: {}, fieldClears: [], needsApproval: {}, unusedApprovals: [] };
  let legacyRowsByPeriod: LegacyPeriodRows[] = [];
  if (done) {
    sharedRoots(run.set, tableRows, tok, rootClassIds, shared);
    sharedExplicitRoots(run.set, tableRows, tok, rootClassIds, shared);
    joinForwardLinked(run.set, tableRows, tok);
    // Audit rows join LAST, after the closure: they delete with their subject and never grow the set.
    auditRowsMentioningKept = selectAuditRows(run.set, tableRows, tok);
    lineage = finishLineages(run.set, tableRows, run.refusals);
    commitments = checkCommitments(run.set, tableRows, tok, run.refusals);
    survivors = findSurvivors(run.set, tableRows, tok, organization, approvedFieldClearIds, commitments.judged);
    for (const s of survivors.survivingReferences) refuseIn(run, "SURVIVING_REFERENCE", s.table, "a row that must survive mentions a purged id", s.count);
    for (const [table, count] of Object.entries(survivors.auditRowsByTable)) {
      refuseIn(run, "AUDIT_MIXED_SUBJECT", table, "an audit row about a KEPT record quotes a purged id: deleting it would erase that record's history, so the owner must rule on it", count);
    }
    refuseShared(run.refusals, shared);
    checkOutboundReferences(run.set, tableRows, tok, shared, run.refusals);
    traceRefusals(run.set, tableRows, new Set(approvedTraceIds), traceView(orgId, run.set, tableRows, tok), run.refusals, settled);
    checkVoucherNumbers(run.set, tableRows, run.refusals);
    checkDepositLegacyProofs(run.set, tableRows, tok, run.refusals);
    checkLiveApplicationOnKeptDeposit(run.set, tableRows, run.refusals);
    checkKeptDepositReportGuard(run.set, tableRows, tok, run.refusals);
    legacyRowsByPeriod = await checkLegacyPeriods(ctx, orgId, run.budget, run.set, tableRows, run.refusals, limits.perTableCap);
    refuseProtected(run, tableRows, [...grown.linesByJournal.values()].flat() as Row[], tok, protectedIds, [...approvedLiveRowIds, ...approvedFieldClearIds, ...approvedTraceIds]);
  }
  const events = new Map(purgedRows(run, tableRows, "accountingEvents").map((r) => [r._id, r as Doc<"accountingEvents">]));
  const journals = new Map(purgedRows(run, tableRows, "journalEntries").map((r) => [r._id, r as Doc<"journalEntries">]));
  let confirmedPaymentEvidence: ConfirmedPaymentEvidence[] = [];
  let handoverOverrides: HandoverOverride[] = [];
  let rootProofs: RootProof[] = [];
  let proven: { eventIds: ReadonlySet<string>; journalIds: ReadonlySet<string> } = { eventIds: new Set(), journalIds: new Set() };
  if (done && !stopped()) {
    for (const [table, count] of Object.entries(survivors.needsApproval)) {
      refuseIn(run, "FIELD_CLEAR_NEEDS_APPROVAL", table, "a kept row links to the purge by one field; emptying it changes behaviour, so only an owner-approved id may be cleared", count);
    }
    if (survivors.unusedApprovals.length > 0) {
      refuseIn(run, "APPROVED_ROW_NOT_IN_PURGE", "approvedFieldClearIds", "an approved field-clear id is not a clear this purge lists", survivors.unusedApprovals.length);
    }
    checkLiveStates(run.set, tableRows, approvedLiveRowIds, run.refusals, settled);
    confirmedPaymentEvidence = checkConfirmedPaymentEvidence(run.set, tableRows, tok, approvedLiveRowIds, run.refusals, settled);
    handoverOverrides = checkHandover(run.set, tableRows, tok, approvedLiveRowIds, run.refusals, settled);
    const unlifted = [...approvedLiveRowIds, ...approvedTraceIds].filter((id) => !settled.has(id));
    if (unlifted.length > 0) {
      refuseIn(run, "APPROVED_ROW_NOT_IN_PURGE", "approvedLiveRowIds", "an approved row id lifted no refusal of this purge (not in the purge set, not in a live state, or never proven)", unlifted.length);
    }
    const proofs = proveExplicitRoots(run.set, tableRows, tok, rootClassIds);
    run.refusals.push(...proofs.refusals);
    rootProofs = proofs.proofs;
    proven = { eventIds: proofs.exemptEventIds, journalIds: proofs.exemptJournalIds };
    refuseExceptions(run.refusals, run.set, approved, events, journals);
    refuseUnreachable(run.refusals, run.set, approved, tableRows, tok);
    checkPairs(events, journals, approved, ledgerRefusals, proven);
  }
  const ledger = !done || stopped()
    ? { refusals: [], accountNet: [], exceptionItems: [], snapshotAdjustments: [], closedPeriodHits: [] }
    : await checkLedger(ctx, orgId, run.budget, journals, grown.linesByJournal, approved);
  run.refusals.push(...ledgerRefusals, ...ledger.refusals);

  const out: Record<string, string[]> = {};
  const counts: Record<string, number> = {};
  let rowsTotal = 0;
  for (const [table, set] of [...run.set.byTable].sort((a, b) => byText(a[0], b[0]))) {
    out[table] = [...set].sort(byText);
    counts[table] = set.size;
    rowsTotal += set.size;
  }
  return {
    ok: run.refusals.length === 0,
    refusals: dedupe(run.refusals),
    idsByTable: out,
    countsByTable: counts,
    auditRowsByTable: survivors.auditRowsByTable,
    auditRowsMentioningKept,
    confirmedPaymentEvidence,
    handoverOverrides,
    rootProofs,
    commitmentItems: commitments.items,
    lineageFindings: lineage.findings,
    lineageFindingsTotal: lineage.findingsTotal,
    legacyRowsByPeriod,
    survivingReferences: survivors.survivingReferences,
    fieldClears: survivors.fieldClears,
    storageIds: storageRefs(run.set, tableRows),
    accountNet: ledger.accountNet,
    exceptionItems: ledger.exceptionItems,
    snapshotAdjustments: ledger.snapshotAdjustments,
    closedPeriodHits: ledger.closedPeriodHits,
    totals: {
      tables: Object.keys(out).length, rows: rowsTotal, journals: journals.size,
      journalLines: counts.journalLines ?? 0, events: events.size, docsRead: run.budget.docs, rangesRead: run.budget.ranges,
    },
  };
}

/** Same code+table+detail collapse into one refusal with a count. */
function dedupe(list: ManifestRefusal[]): ManifestRefusal[] {
  const m = new Map<string, ManifestRefusal>();
  for (const r of list) {
    const k = `${r.code}|${r.table}|${r.detail}`;
    const cur = m.get(k);
    if (cur) cur.count += r.count; else m.set(k, { ...r });
  }
  return [...m.values()].sort((a, b) => byText(a.code + a.table, b.code + b.table));
}
