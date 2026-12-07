import { clearOpeningPayablesBatch, clearOpeningPayrollReference, clearNewOpeningResultReference } from "./utils/openingResetCleanup";
import { clearResetVehicleReferences, resetSurvivorPreflight, type SurvivorPreflight } from "./utils/orgResetSurvivorPreflight";
import { v, ConvexError } from "convex/values";
import { internalMutation } from "./functions";
import type { DatabaseReader } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { NEW_RESET_TABLES } from "./utils/orgResetNewTables";
import {
  beginResetGenerationPatch,
  isFreshResetStartRefused,
  orgResetState,
} from "./utils/orgResetGeneration";
import {
  CHILD_TABLES,
  OPENING_RESULT_REFERENCE_TABLES,
  RESET_DELETE_BATCH,
  RESET_ORG_INDEX,
  RESET_TABLES,
  RESET_TOTAL_DELETE_BATCH,
  type ResetTable,
} from "./utils/orgFinancialReset/resetTables";

// The hard-coded table list, its ordering rules, child edges and batch limits live in ./utils/orgFinancialReset/resetTables.ts (see "Why the table list is hard-coded" there).
export type { ResetTable };

/**
 * Up to `max` of this org's rows in `table`, read through its orgId-leading
 * index (see `RESET_ORG_INDEX`).
 *
 * ⚠️ THE CASTS IN THIS FILE ARE CONFINED TO THIS HELPER. `table` is a union of
 * 38 table names and the index name is chosen per table at runtime, so
 * TypeScript cannot relate the two: `withIndex` is only typed against a single table's literal index names.
 * The casts widen the query to one arbitrary table's shape purely to make the
 * call compile; the real table and index are `table` and `RESET_ORG_INDEX`,
 * which `Record<ResetTable, string>` keeps exhaustive and
 * `orgFinancialResetOrgIndex.test.ts` proves against the schema. The result is
 * re-asserted to the union of the reset tables' documents, which is exactly
 * what it contains.
 */
async function orgRows(
  db: DatabaseReader,
  table: ResetTable,
  orgId: Id<"organizations">,
  max: number
): Promise<Doc<ResetTable>[]> {
  const rows = await db
    .query(table as "chartOfAccounts")
    .withIndex(RESET_ORG_INDEX[table] as "by_org", (q) => q.eq("orgId", orgId))
    .take(max);
  return rows as Doc<ResetTable>[];
}

/**
 * Deletes — or with `dryRun`, merely counts — this org's rows in every table
 * above.
 *
 * `dryRun` defaults to **true**. Nothing is destroyed unless the caller opts in
 * explicitly, so the natural first invocation is the safe one and the
 * destructive form has to be typed on purpose.
 *
 * Rows are matched through each table's orgId-leading index (`RESET_ORG_INDEX`)
 * rather than a filtered scan. The tables differ in which indexes they carry,
 * so the index is named per table, and the test suite proves every named index
 * exists with `orgId` first — a wrong name fails in CI, not mid-run after
 * earlier tables had already been deleted.
 */
export const resetOrgFinancialData = internalMutation({
  args: {
    orgId: v.id("organizations"),
    dryRun: v.optional(v.boolean()),
    batchSize: v.optional(v.number()),
  },
  returns: v.object({
    dryRun: v.boolean(), orgName: v.union(v.string(), v.null()),
    preflight: v.object({
      verdict: v.union(v.literal("PASS"), v.literal("REFUSED"), v.literal("UNAVAILABLE"), v.literal("CONTINUATION")),
      counts: v.record(v.string(), v.number()),
      owedCommissionCounts: v.object({
        dealCommissionLines: v.union(v.number(), v.null()), sales: v.union(v.number(), v.null()),
        openingCommissionLiabilities: v.union(v.number(), v.null()),
      }),
      refusals: v.array(v.object({ table: v.string(), count: v.number(),
        reason: v.union(v.literal("SURVIVOR"), v.literal("RISKY_STATE"), v.literal("OVER_BOUND"), v.literal("READ_FAILED")) })),
    }),
    countScope: v.union(v.literal("OPENING_PAYABLE_CLEANUP"), v.literal("RESET_TABLE_BATCH")),
    perTable: v.record(v.string(), v.number()),
    newTableCounts: v.record(v.string(), v.union(v.number(), v.null())),
    resetGeneration: v.number(), resetCompleted: v.boolean(),
    total: v.number(), remaining: v.number(), authorityLifecyclePresent: v.boolean(),
    orgSuspended: v.boolean(), pendingPaymentIntentsPresent: v.boolean(),
    heldProviderCapturesPresent: v.boolean(), cashDrawerStatePresent: v.boolean(),
  }),
  handler: async (
    ctx,
    args
  ): Promise<{
    dryRun: boolean;
    preflight: SurvivorPreflight;
    orgName: string | null;
    /** All counts describe this batch and scope, never a complete organization inventory. */
    countScope: "OPENING_PAYABLE_CLEANUP" | "RESET_TABLE_BATCH";
    perTable: Record<string, number>;
    /** Observed new-table rows, capped at batchSize + 1, including deferred parents. */
    newTableCounts: Record<string, number | null>;
    resetGeneration: number;
    resetCompleted: boolean;
    total: number;
    remaining: number;
    /**
     * True when this org holds canonical commitment-authority records, which
     * make a destructive reset unsafe. Reported on a dry run so an operator
     * learns the precondition BEFORE typing the destructive form, rather than
     * discovering it as an error.
     */
    authorityLifecyclePresent: boolean;
    /**
     * SCRUM-559. False when the org is not suspended, which makes a destructive
     * reset refuse. Reported on a dry run for the same reason as above. An org
     * row that does not exist reports false.
     */
    orgSuspended: boolean;
    /** SCRUM-559. True when a PENDING online payment intent exists, which makes a destructive reset refuse. */
    pendingPaymentIntentsPresent: boolean;
    /** SCRUM-571 S1 (D-22). True when any held provider capture exists for the org, OPEN or RESOLVED; a destructive reset refuses. */
    heldProviderCapturesPresent: boolean;
    /**
     * SCRUM-563. True when the org has cash drawer sessions or movements, which this
     * reset does not remove and which therefore make a destructive reset refuse.
     * Reported on a dry run so an operator learns it before the destructive form.
     */
    cashDrawerStatePresent: boolean;
  }> => {
    const dryRun = args.dryRun ?? true;
    if (args.batchSize !== undefined && (!Number.isSafeInteger(args.batchSize) || args.batchSize < 1)) {
      throw new ConvexError("batchSize must be a positive safe integer.");
    }
    const limit = Math.min(Math.max(args.batchSize ?? RESET_DELETE_BATCH, 1), RESET_DELETE_BATCH);

    // Named in the result so an operator can see, in the output they are about
    // to act on, which dealership this actually hit.
    const org = await ctx.db.get(args.orgId);
    const orgName = org?.name ?? null;

    if (!dryRun && !org) throw new ConvexError("Organization not found. Refusing before any deletion.");
    const resetState = orgResetState(org);
    const preflight: SurvivorPreflight = resetState.inProgress && !dryRun
      ? { verdict: "CONTINUATION", counts: {}, refusals: [],
        owedCommissionCounts: { dealCommissionLines: null, sales: null, openingCommissionLiabilities: null } }
      : await resetSurvivorPreflight(ctx.db, args.orgId, RESET_TABLES);
    if (isFreshResetStartRefused(org, dryRun, preflight.verdict === "PASS")) {
      throw new ConvexError(`${preflight.verdict}: ` + preflight.refusals
        .map(refusal => `${refusal.table} count ${refusal.count} (${refusal.reason})`).join("; "));
    }

    // Deletion owns destructive progress across invocations, including failed purges awaiting retry.
    if (!dryRun && org && (org.deletionRequestId !== undefined || org.deletionRequestedAt !== undefined || org.destructivePurgeStartedAt !== undefined)) {
      const deletion = org.deletionRequestId ? await ctx.db.get(org.deletionRequestId) : null;
      if (!deletion || deletion.orgId !== org._id || deletion.status === "REJECTED" || deletion.status === "COMPLETED") {
        throw new ConvexError("Organization deletion state could not be verified. Please contact support.");
      }
      if (deletion.status === "RUNNING" || deletion.status === "FAILED" || deletion.startedAt !== undefined || org.destructivePurgeStartedAt !== undefined) {
        throw new ConvexError("Financial reset is unavailable while organization deletion is awaiting completion.");
      }
      // A review request that has not started destruction must not strand an existing reset.
    }

    // ⚠️ FAIL-CLOSED PREFLIGHT, TAKEN BEFORE ANY DELETE OR STORAGE WRITE.
    // (SCRUM-208 c15892, Option C.)
    //
    // Phase 3 added `commitmentAuthorityAttempt` and `commitmentAuthorityWork`
    // to this reset. Every table here is batched independently, so a partial
    // pass could delete a `pendingAccountingEvents` row while a work row
    // referencing it survived — and `performAuthoritySettlement` dereferences
    // `work.pendingEventId` with a non-null assertion, so the surviving row
    // would throw on every dispatch, burn its retry budget and record a false
    // RETRY_EXHAUSTED against a deal nobody could explain.
    //
    // SCRUM-549 made every REQUIRED authority reference between reset tables a
    // `CHILD_TABLES` edge; holds and vehicles sit outside the reset. The one
    // accepted exception is the optional `commitmentAuthorityWork.activeAttemptId`
    // back-link to `commitmentAuthorityAttempt`: it has no edge because the
    // reverse required edge `attempt.workId -> work` exists and adding it would
    // cycle (ACCEPTED_OPTIONAL_DANGLING in
    // scripts/orgFinancialResetReferenceCoverage.test.ts). This stays
    // as defence in depth: work rows also reference those non-reset rows and
    // lifecycle state, which no edge or ordering can prove safe.
    //
    // ⚠️ SO THIS REFUSES RATHER THAN ORDERING. Safety beats partial progress on
    // a destructive internal tool: an organization carrying canonical authority
    // state simply cannot be reset until the dependency-safe cursor
    // implementation exists. A wrong guess here orphans money records; a refusal
    // costs an operator an error message.
    const authorityAttempts = await orgRows(
      ctx.db,
      "commitmentAuthorityAttempt",
      args.orgId,
      1
    );
    const authorityWork = await orgRows(ctx.db, "commitmentAuthorityWork", args.orgId, 1);
    const authorityLifecyclePresent =
      authorityAttempts.length > 0 || authorityWork.length > 0;

    if (authorityLifecyclePresent && !dryRun) {
      // Thrown, not returned: an uncaught throw aborts the whole transaction,
      // which is the strongest possible guarantee that nothing was deleted.
      throw new ConvexError(
        "This organization holds canonical commitment-authority records, which this reset " +
          "cannot remove safely in one pass. Refusing before any deletion. Run with " +
          "dryRun to inspect, and clear the authority lifecycle first."
      );
    }

    // ⚠️ SUSPENSION AND PENDING-INTENT PREFLIGHT (SCRUM-559 I1), ALSO BEFORE ANY
    // DELETE OR STORAGE WRITE.
    //
    // Suspension: unordered references are safe mid-reset only because a
    // suspended org passes no tenant auth, so no user writer runs between passes.
    // A PENDING payment intent blocks as defence in depth: settlement already
    // holds for a suspended org, but the org could be unsuspended mid-reset
    // (SCRUM-563). A destructive call for a missing organizations row never
    // reaches this point: the missing-org guard refuses it above, so the
    // `org !== null` guard below only serves dry runs.
    // Rationale and limits: see the header docblock. The suspension and
    // pending-intent refusals (like the authority-lifecycle and cash-drawer
    // ones) are English-only (internal operator tool); the held-capture refusal
    // below (D-22) carries an Arabic sentence in the same string.
    // The held-capture refusal is unconditional, including on a continuation:
    // it is the S1 stand-in for D-15's HALT. Provenance-based carry-forward of
    // captures that arrived during the reset is S4 (SCRUM-565, D-23).
    const orgSuspended = org?.suspended === true;
    if (!dryRun && org !== null && !orgSuspended) {
      throw new ConvexError(
        "Suspend this organization before running the financial reset. A reset runs across " +
          "several passes, and users must not write to a partially reset organization. " +
          "Refusing before any deletion."
      );
    }
    const pendingPaymentIntentsPresent =
      (await ctx.db
        .query("paymentIntents")
        .withIndex("by_org_status", (q) => q.eq("orgId", args.orgId).eq("status", "PENDING"))
        .first()) !== null;
    if (!dryRun && pendingPaymentIntentsPresent) {
      throw new ConvexError(
        "This organization has pending online payment intents. Settle, fail or expire them " +
          "with the provider before resetting. Refusing before any deletion."
      );
    }
    // SCRUM-571 S1 (D-22). The reset keeps unmatchedProviderFunds rows (D-8), and a
    // RESOLVED review is not an economic outcome (D-14), so any row blocks a
    // destructive run: this is the blocker once the link leaves PENDING.
    const heldProviderCapturesPresent =
      (await ctx.db
        .query("unmatchedProviderFunds")
        .withIndex("by_org_review", (q) => q.eq("orgId", args.orgId))
        .first()) !== null;
    if (!dryRun && heldProviderCapturesPresent) {
      // Operator-only string: English, with the Arabic sentence in the same
      // string because a thrown string cannot be translated by key.
      throw new ConvexError(
        "A verified provider capture remains recorded for this organization. This reset cannot " +
          "continue while the held record exists, even if its review is marked resolved. " +
          "Refusing before any deletion. Keep the organization suspended and escalate for the " +
          "reviewed reset recovery path (SCRUM-565 S4), which is not available in this version. " +
          "توجد دفعة مؤكدة من مزوّد الدفع محفوظة لهذه المنشأة. لا يمكن متابعة إعادة الضبط ما دام " +
          "سجل الدفعة المحتجزة موجودًا، حتى إذا وُسمت مراجعتها بأنها محلولة. تم الرفض قبل أي حذف. " +
          "أبقِ المنشأة معلّقة وصعّد الحالة إلى مسار استرداد إعادة الضبط المعتمد (SCRUM-565 S4)، " +
          "وهو غير متاح في هذا الإصدار."
      );
    }

    // Cash movements carry their own idempotency replay
    // (`cashMovements.by_org_idempotency`) outside `commandIdempotency`, and neither
    // cash table is reset. Leaving them would let a pre-reset key replay after
    // reactivation, breaking the SCRUM-563 invariant. Whether to delete, close or
    // carry them is the SCRUM-565 owner decision, so until then the reset refuses.
    const cashDrawerStatePresent =
      (await ctx.db
        .query("cashDrawerSessions")
        .withIndex("by_org", (q) => q.eq("orgId", args.orgId))
        .first()) !== null ||
      (await ctx.db
        .query("cashMovements")
        .withIndex("by_org", (q) => q.eq("orgId", args.orgId))
        .first()) !== null;
    if (!dryRun && cashDrawerStatePresent) {
      throw new ConvexError(
        "This organization has cash drawer sessions or movements, which this reset does not " +
          "remove (SCRUM-565). Refusing before any deletion."
      );
    }

    // ⚠️ SCRUM-563 — protocol in `utils/orgResetGeneration.ts`. A continuation
    // batch finds a reset in progress and does not bump again. Dry runs and
    // refused runs (thrown above) write nothing.
    //
    // The survivor verdict above admits only a clean fresh start. The generation
    // bump still precedes deletion in this same transaction.
    let resetGeneration = resetState.generation;
    if (!dryRun && org !== null && !resetState.inProgress) {
      const beginPatch = beginResetGenerationPatch(org);
      resetGeneration = beginPatch.financialResetGeneration;
      await ctx.db.patch(args.orgId, beginPatch);
    }
    if (!dryRun) await clearResetVehicleReferences(ctx, args.orgId);

    const perTable: Record<string, number> = {};
    const newTableCounts: Record<string, number | null> = Object.fromEntries(NEW_RESET_TABLES.map(table => [table, null]));
    let total = 0;
    let remaining = 0;
    const openingCleanup = await clearOpeningPayablesBatch(ctx, args.orgId, limit, dryRun);
    if (openingCleanup.deleted > 0) perTable.openingPayableCleanup = openingCleanup.deleted;
    total += openingCleanup.deleted;
    remaining += openingCleanup.remaining;

    // Tables that still hold rows for this org after their own batch ran.
    const stillPopulated = new Set<string>();

    resetTables: for (const table of openingCleanup.remaining > 0 ? [] : RESET_TABLES) {
      // One past the limit, so `remaining` reports honestly whether another
      // run is needed instead of silently stopping at a full batch.
      const tableLimit = Math.min(limit, Math.max(RESET_TOTAL_DELETE_BATCH - total, 0));
      const rows = await orgRows(ctx.db, table, args.orgId, tableLimit + 1);
      if (Object.hasOwn(newTableCounts, table)) newTableCounts[table] = rows.length;

      // Deleting a parent while a child still has rows leaves those rows
      // pointing at nothing. Defer the parent entirely — it is reported in
      // `remaining`, so the operator repeats the command and it clears once the
      // children are gone.
      const blockedBy = (CHILD_TABLES[table] ?? []).filter((child) =>
        stillPopulated.has(child)
      );
      if (blockedBy.length > 0) {
        if (rows.length > 0) {
          remaining += rows.length;
          // ⚠️ BLOCKING MUST PROPAGATE, OR THE ORPHAN JUST MOVES UP A LEVEL
          // (review R05). A blocked table that still holds rows has to block ITS
          // parents too. Without this line the graph is only one level deep: a
          // surviving `receiptMovements` row was invisible to
          // `collectionPayments` and `canonicalPayments`, which then deleted
          // themselves — leaving the movement alive with dangling
          // `collectionPaymentId` and `canonicalPaymentId` references.
          //
          // That was strictly a consequence of ADDING the multi-level receipt
          // edges: before them every dependency here was one level deep, so
          // skip-without-propagation was indistinguishable from correct. The
          // first fix relocated the orphan from the child to the parent rather
          // than removing it.
          //
          // Guarded on `rows.length > 0` deliberately: an empty table cannot
          // orphan anything, so it must not block its parents and stall the run.
          stillPopulated.add(table);
        }
        continue;
      }

      const batch = rows.slice(0, tableLimit);
      if (batch.length > 0) perTable[table] = batch.length;
      total += batch.length;
      if (rows.length > tableLimit) {
        remaining += rows.length - batch.length;
        stillPopulated.add(table);
      }
      // A dry run deletes nothing, so every row it counted is still there when
      // the parent is considered. Without this the dry run would report the
      // parent as clearable in the same pass that reports its children as not.
      if (dryRun && rows.length > 0) stillPopulated.add(table);

      if (!dryRun) {
        for (const [index, row] of batch.entries()) {
          // `financeAppraisals` is the first table in this list that carries
          // storage ids. Deleting the row alone would leave the finance
          // company's appraisal report on a customer's vehicle in storage with
          // nothing referencing it — not enumerable, not deletable by any code
          // path, and billed indefinitely. An orphaned row is recoverable; an
          // unreferenced blob is not.
          const storageIds =
            (table === "financeAppraisals" || table === "financeDealFees") && "documentStorageIds" in row ? (row.documentStorageIds ?? []) : [];
          for (const storageId of storageIds) {
            const metadata = await ctx.db.system.get("_storage", storageId);
            if (metadata) await ctx.storage.delete(storageId);
          }
          if (table === "payrollItems") {
            await clearOpeningPayrollReference(ctx, args.orgId, row._id as Id<"payrollItems">);
          }
          const referencesCleared = OPENING_RESULT_REFERENCE_TABLES.has(table)
            ? await clearNewOpeningResultReference(ctx, args.orgId,
              { table, id: row._id } as Parameters<typeof clearNewOpeningResultReference>[2])
            : true;
          if (!referencesCleared) {
            total -= batch.length - index;
            if (index > 0) perTable[table] = index;
            else delete perTable[table];
            remaining += batch.length - index;
            break resetTables;
          }
          await ctx.db.delete(row._id);
        }
      }
    }

    // SCRUM-563: a destructive run that leaves nothing behind completes the reset.
    if (!dryRun && org !== null && remaining === 0) {
      await ctx.db.patch(args.orgId, { financialResetCompletedGeneration: resetGeneration,
        openingCleanupPayableScan: undefined, openingCleanupReferenceScan: undefined });
    }

    // Reported truthfully on a dry run so an operator sees the precondition
    // BEFORE typing the destructive form, rather than discovering it as an error.
    return {
      dryRun,
      preflight,
      orgName,
      countScope: openingCleanup.remaining > 0 ? "OPENING_PAYABLE_CLEANUP" : "RESET_TABLE_BATCH",
      perTable,
      newTableCounts,
      resetGeneration,
      resetCompleted: !dryRun && org !== null && remaining === 0,
      total,
      remaining,
      authorityLifecyclePresent,
      orgSuspended,
      pendingPaymentIntentsPresent,
      heldProviderCapturesPresent,
      cashDrawerStatePresent,
    };
  },
});

/** Exported for the test that pins the signed-off scope. */
export const RESET_TABLES_FOR_TEST: readonly string[] = RESET_TABLES;

/**
 * Exported so the ordering invariant can be ENFORCED rather than asserted in
 * prose. `stillPopulated` is built as `RESET_TABLES` is iterated, so an edge
 * whose child is listed AFTER its parent is silently inert — the parent is
 * never blocked by it. See `orgDeletionCoverage.test.ts`.
 */
export const CHILD_TABLES_FOR_TEST: Readonly<Record<string, readonly string[]>> = CHILD_TABLES;

/**
 * Exported so the test suite can prove every index named is a real index with
 * `orgId` as its first field (SCRUM-555).
 */
export const RESET_ORG_INDEX_FOR_TEST: Readonly<Record<string, string>> = RESET_ORG_INDEX;

/** Exported so a caller can type the org argument without importing generated ids. */
export type ResetOrgId = Id<"organizations">;
