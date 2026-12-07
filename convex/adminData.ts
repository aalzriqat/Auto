import { v } from "convex/values";
import { paginationOptsValidator } from "convex/server";
import { query, type QueryCtx } from "./_generated/server";
import { mutation } from "./functions";
import { type Doc, type Id, type TableNames } from "./_generated/dataModel";
import { requireSuperAdmin } from "./utils/tenancy";
import { throwAppError, AppErrorCode } from "./utils/errors";
import { logAdminAction } from "./adminAudit";
import { assertAdminMayMutateTable } from "./utils/financialGuards";
import { VEHICLE_OWNERSHIP_FIELD_KEYS, throwVehicleSourceShape } from "./utils/vehicleSourceShape";
import { assertRoleMayBeStored } from "./utils/permissions";
import { assertRetiredNotDeleted } from "./accounting/scrum1082EstarEvent";
import { assertNoHeldOpeningDeposits } from "./utils/openingRefundAuthority";

// Tables browsable in the cross-org Data Browser UI. Deliberately a subset
// of every org-scoped table (excludes internal/derived tables like
// wizardDrafts, orgImportMappings, orgCustomFieldValues).
const ADMIN_TABLES: { table: TableNames; index: string }[] = [
  { table: "vehicles", index: "by_org" },
  { table: "customers", index: "by_org" },
  { table: "leads", index: "by_org" },
  { table: "sales", index: "by_org" },
  { table: "expenses", index: "by_org" },
  { table: "tasks", index: "by_org" },
  { table: "test_drives", index: "by_org" },
  { table: "workOrders", index: "by_org" },
  { table: "quotes", index: "by_org" },
  { table: "financeApplications", index: "by_org" },
  { table: "guarantors", index: "by_org" },
  { table: "claims", index: "by_org" },
  { table: "transactions", index: "by_org" },
  { table: "fixedAssets", index: "by_org" },
  { table: "partnerEquity", index: "by_org" },
  { table: "branches", index: "by_org" },
  { table: "notifications", index: "by_org_user" },
  { table: "feedback", index: "by_org" },
  { table: "roles", index: "by_org" },
  { table: "invitations", index: "by_org" },
];

const ADMIN_TABLE_NAMES = ADMIN_TABLES.map((t) => t.table);

function assertAdminTable(table: string): { table: TableNames; index: string } {
  const entry = ADMIN_TABLES.find((t) => t.table === table);
  if (!entry) {
    throwAppError(AppErrorCode.VALIDATION_FAILED, `"${table}" is not a browsable admin table.`);
  }
  return entry;
}

/**
 * Resolves a client-supplied id string and PROVES it belongs to the
 * client-supplied table.
 *
 * `assertAdminMayMutateTable` can only see the table *name* the caller claims,
 * while `ctx.db.get/patch/delete` resolve by the id's *real* table. Without
 * this check the two disagree, and a caller could pass a financial record's id
 * under `table:"vehicles"` (which clears the financial guard) and still mutate
 * or delete that financial row — silently unbalancing the ledger and writing an
 * audit entry naming the wrong table.
 */
function assertIdBelongsToTable(
  ctx: { db: { normalizeId: (t: TableNames, id: string) => Id<TableNames> | null } },
  table: TableNames,
  rawId: string
): Id<TableNames> {
  const id = ctx.db.normalizeId(table, rawId);
  if (!id) {
    throwAppError(
      AppErrorCode.VALIDATION_FAILED,
      `Record ${rawId} does not belong to table ${table}.`
    );
  }
  return id;
}

async function assertAdminCustomerMayBeDeleted(ctx: QueryCtx, before: Doc<TableNames>) {
  const customerId = ctx.db.normalizeId("customers", before._id);
  if (!customerId || !("orgId" in before) || !before.orgId) {
    throwAppError(AppErrorCode.VALIDATION_FAILED, "Customer organization could not be verified.");
  }
  await assertNoHeldOpeningDeposits(ctx, before.orgId, customerId);
}

/**
 * `patch` is `v.any()`, so it can carry any field — including `orgId`, which
 * would silently move a record between tenants and corrupt both dealers' books.
 * Tenancy is not an editable attribute from this surface.
 */
function assertPatchDoesNotRetenant(patch: unknown): void {
  if (patch && typeof patch === "object" && "orgId" in (patch as Record<string, unknown>)) {
    throwAppError(
      AppErrorCode.VALIDATION_FAILED,
      "orgId cannot be changed through the admin data browser — a record cannot be moved between organizations."
    );
  }
}

/**
 * A vehicle's sale-lifecycle fields are workflow output, not editable data.
 *
 * SCRUM-212. `vehicles` is deliberately NOT in `FINANCIAL_TABLES` — a dealer's
 * VIN, colour or mileage genuinely does need repairing from here. But
 * `soldBySaleId` is the authority `restoreVehicleFromSale` trusts to decide
 * whether a car may be returned to the lot, and that guard fails closed. A
 * forged value therefore does not corrupt the books; it does something quieter
 * and harder to undo — it strands the car, because every legitimate
 * cancellation is refused with a message blaming a sale that does not own it.
 * Setting SOLD with no owner at all strands it the same way.
 *
 * Both reviewer seats found this independently and reproduced it, which is why
 * it is closed here rather than deferred: the field is new in this change, and
 * a guard that trusts a value anyone can forge is not a guard.
 *
 * ⚠️ Only an actual CHANGE is refused. The admin UI round-trips the whole
 * record as JSON, so an ordinary edit re-sends these fields at their current
 * values; refusing any patch that merely mentions them would break every
 * legitimate repair. Status changes belong to the sale workflow and to
 * `vehicleRequests`, which is where the tenant-facing doors already send them.
 */
const VEHICLE_LIFECYCLE_FIELDS = ["status", "soldBySaleId", "preHoldStatus"] as const;

function assertPatchDoesNotForgeVehicleLifecycle(
  table: string,
  patch: unknown,
  before: Record<string, unknown>
): void {
  if (table !== "vehicles") return;
  if (!patch || typeof patch !== "object") return;
  const next = patch as Record<string, unknown>;

  for (const field of VEHICLE_LIFECYCLE_FIELDS) {
    if (!(field in next)) continue;
    // Compared as strings so an Id and its serialized form agree, and so
    // undefined and a missing value are the same absence.
    if (String(next[field] ?? "") === String(before[field] ?? "")) continue;

    // ⚠️ MISSING PROVENANCE IS NOT PERMISSION — SCRUM-212-NEW-2, owner
    // ruling c16334.
    //
    // A previous revision of this guard (a56ccbdb) let a SOLD car with no
    // recorded owner be moved off SOLD, reasoning that no sale owns it so
    // nothing can be stolen. That reasoning was wrong, and the Codex seat
    // showed why: `before.soldBySaleId === undefined` proves only that
    // no owner is RECORDED, never that no sale owns the car. Completion
    // refuses only SOLD and ARCHIVED (`utils/saleCompletion.ts`), so a car
    // released this way is immediately sellable again. A legacy row whose
    // COMPLETED sale was simply never stamped could therefore be released
    // here and sold a second time, leaving two live completed sales for
    // one car — the exact outcome this ticket exists to make impossible.
    //
    // The ruling closes it at the design level rather than by narrowing the
    // predicate a third time. On fresh data SOLD and `soldBySaleId` are
    // written in the same patch by the only writer of that status, so a
    // SOLD row with no owner cannot arise; if one ever does it is
    // corruption, and it stays fail-closed and diagnosable rather than
    // being repaired by releasing inventory through a generic field editor.
    throwAppError(
      AppErrorCode.VALIDATION_FAILED,
      `A vehicle's ${field} records which sale owns the car and is set by the sale workflow, not by direct edit. Changing it here would let a cancellation restore a car that belongs to another sale, strand this one, or release a car whose owner is merely unrecorded so that it can be sold twice. Use the sale or vehicle-request workflow instead.`
    );
  }

  // SCRUM-641 (D-35): `isDeleted` is lifecycle too. Flipping it here would delete a car that a
  // commitment holds (bypassing `vehicles.softDelete`'s refusal) or silently revive one. Only a
  // CHANGE is refused, so a round-tripped record that re-sends the current value still saves.
  if ("isDeleted" in next && Boolean(next.isDeleted) !== Boolean(before.isDeleted)) {
    throwAppError(
      AppErrorCode.VEHICLE_DELETED_FLAG_LOCKED,
      "A vehicle's deleted status cannot be changed by direct edit. Use the vehicle delete or restore workflow instead."
    );
  }
}

/**
 * SCRUM-717 (D-45): a vehicle's ownership shape drives accounting — `sourceType`
 * decides whether an acquisition posts, `sourceCost`/`purchasePrice` are the
 * amounts, `purchasePaymentMethod` the settlement. A generic field editor writes
 * none of the journals or the conversion audit row that `vehicles.update` writes
 * with them, so a CHANGE here would rewrite what a car is worth and who owns it
 * with no ledger trace. Refused; the vehicle's edit screen and the cost-correction
 * workflow are the doors. Only a change is refused, so the editor's whole-record
 * round trip (which re-sends current values) still saves.
 */
// `purchaseSupplierName` and `purchaseSupplierId` are transient posting inputs (the creditor lives on the
// payable), never stored vehicle fields. `sourcedSupplierId` IS stored and stays locked with the name.
const VEHICLE_OWNERSHIP_FIELDS = VEHICLE_OWNERSHIP_FIELD_KEYS.filter(
  (key) => key !== "purchaseSupplierName" && key !== "purchaseSupplierId",
);

function assertPatchDoesNotChangeVehicleOwnership(
  table: string,
  patch: unknown,
  before: Record<string, unknown>
): void {
  if (table !== "vehicles") return;
  if (!patch || typeof patch !== "object") return;
  const next = patch as Record<string, unknown>;
  // Only undefined/null mean "absent". An absent field and "" are different stored states, so
  // absent -> "" (or "   ") is a change: `vehicles.update` never persists a blank supplier name.
  const norm = (value: unknown) => (value === undefined || value === null ? undefined : String(value));
  for (const field of VEHICLE_OWNERSHIP_FIELDS) {
    if (!(field in next)) continue;
    if (norm(next[field]) === norm(before[field])) continue;
    throwVehicleSourceShape("VEHICLE_OWNERSHIP_FIELDS_LOCKED");
  }
}

export const listAdminTables = query({
  args: {},
  handler: async (ctx) => {
    await requireSuperAdmin(ctx);
    return ADMIN_TABLE_NAMES;
  },
});

// Convex's Id<TableName> can't be parameterized by a runtime string, so the
// table name is validated against ADMIN_TABLES and then cast (`as any`) at
// the single call site below — the only place in the codebase this happens.
export const adminListByOrg = query({
  args: {
    orgId: v.id("organizations"),
    table: v.string(),
    paginationOpts: paginationOptsValidator,
    // When true, only soft-deleted rows (isDeleted === true) are returned —
    // used by the Data Browser's "Deleted only" view to find restorable records.
    deletedOnly: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    await requireSuperAdmin(ctx);
    const { table, index } = assertAdminTable(args.table);
    let q = (ctx.db.query(table) as any).withIndex(
      index,
      (q: any) => q.eq("orgId", args.orgId)
    );
    if (args.deletedOnly) {
      q = q.filter((q: any) => q.eq(q.field("isDeleted"), true));
    }
    return await q.order("desc").paginate(args.paginationOpts);
  },
});

export const adminGetRecord = query({
  args: { table: v.string(), id: v.string() },
  handler: async (ctx, args) => {
    await requireSuperAdmin(ctx);
    const { table } = assertAdminTable(args.table);
    // `ctx.db.get` resolves by the id's real table, not the one named. Without this
    // proof, `table:"vehicles"` plus any other table's id (an orgSettings id, say,
    // which carries the org's connected-account credentials) returned that row.
    return await ctx.db.get(assertIdBelongsToTable(ctx, table, args.id));
  },
});

/**
 * SCRUM-896 R4-F1: the raw editor is a role writer. Whatever it would leave stored as a non-deleted role must pass the same
 * Rule 3 check as `roles.create` / `roles.update`, or the per-deploy ACCOUNTANT backfill would hand `view:cost_price` back on the
 * next deploy. `resulting` is the stored document merged with the patch; a soft-deleted result is not checked (the restore path
 * checks it). Other tables are untouched. The throw rolls the whole mutation back (Convex mutations are transactional).
 */
function assertRoleWriteKeepsRuleThree(table: string, resulting: Record<string, unknown>): void {
  if (table !== "roles" || resulting.isDeleted === true) return;
  const permissions = resulting.permissions;
  assertRoleMayBeStored(Array.isArray(permissions) ? permissions.filter((p): p is string => typeof p === "string") : []);
}

export const adminUpdateRecord = mutation({
  args: { table: v.string(), id: v.string(), patch: v.any() },
  handler: async (ctx, args) => {
    const admin = await requireSuperAdmin(ctx);
    const { table } = assertAdminTable(args.table);
    assertAdminMayMutateTable(args.table, "adminUpdateRecord");
    assertPatchDoesNotRetenant(args.patch);

    const id = assertIdBelongsToTable(ctx, table, args.id);
    const before = await ctx.db.get(id);
    if (!before) throwAppError(AppErrorCode.VALIDATION_FAILED, "Record not found.");

    // The raw editor may round-trip provenance, but cannot erase or forge it.
    const rolePatch: unknown = args.patch;
    if (table === "roles" && rolePatch && typeof rolePatch === "object" && "appliedRoleMigrations" in rolePatch) {
      const stored = "appliedRoleMigrations" in before ? before.appliedRoleMigrations : undefined;
      if (JSON.stringify(rolePatch.appliedRoleMigrations) !== JSON.stringify(stored)) {
        throwAppError(AppErrorCode.VALIDATION_FAILED, "Role migration history cannot be changed through the admin data browser.");
      }
    }

    assertPatchDoesNotForgeVehicleLifecycle(
      args.table,
      args.patch,
      before as unknown as Record<string, unknown>
    );

    assertPatchDoesNotChangeVehicleOwnership(
      args.table,
      args.patch,
      before as unknown as Record<string, unknown>
    );

    assertRoleWriteKeepsRuleThree(args.table, { ...(before as unknown as Record<string, unknown>), ...(args.patch as Record<string, unknown>) });
    if (table === "customers" && args.patch?.isDeleted === true &&
      !("isDeleted" in before && before.isDeleted === true)) {
      await assertAdminCustomerMayBeDeleted(ctx, before);
    }

    await ctx.db.patch(id, args.patch);
    const after = await ctx.db.get(id);

    await logAdminAction(ctx, admin, {
      action: "adminUpdateRecord",
      targetTable: args.table,
      targetId: args.id,
      orgId: (before as any).orgId,
      before,
      after,
    });
  },
});

// Undo a soft delete: clear isDeleted/deletedAt/deletedBy so the record
// reappears in its original org's normal (isDeleted-filtered) queries. The
// record keeps its orgId, so it is restored to the exact dealer that owned it.
// Accepts one or many ids so the UI can restore a single row or a bulk
// selection in a single atomic mutation. Financial tables are blocked by the
// same guard as edits/deletes — restoring a financial record could re-open GL
// impact, so it must go through a domain workflow instead.
export const adminRestoreRecords = mutation({
  args: { table: v.string(), ids: v.array(v.string()) },
  handler: async (ctx, args) => {
    const admin = await requireSuperAdmin(ctx);
    const { table } = assertAdminTable(args.table);
    assertAdminMayMutateTable(args.table, "adminRestoreRecords");

    if (args.ids.length === 0) {
      throwAppError(AppErrorCode.VALIDATION_FAILED, "No records selected to restore.");
    }

    let restored = 0;
    for (const rawId of args.ids) {
      // normalizeId proves the id actually belongs to args.table. Without it a
      // caller could pass a financial-table id under table:"vehicles" (which
      // passes the guard above) and this loop would patch that financial row.
      const id = ctx.db.normalizeId(table, rawId);
      if (!id) {
        throwAppError(AppErrorCode.VALIDATION_FAILED, `Record ${rawId} does not belong to table ${args.table}.`);
      }
      const before = await ctx.db.get(id);
      if (!before) {
        throwAppError(AppErrorCode.VALIDATION_FAILED, `Record not found: ${rawId}`);
      }
      if ((before as any).orgId === undefined) {
        throwAppError(AppErrorCode.VALIDATION_FAILED, "Record is not org-scoped and cannot be restored here.");
      }
      if ((before as any).isDeleted !== true) {
        throwAppError(AppErrorCode.VALIDATION_FAILED, "Record is not soft-deleted, so there is nothing to restore.");
      }

      assertRoleWriteKeepsRuleThree(args.table, { ...(before as unknown as Record<string, unknown>), isDeleted: false });

      await ctx.db.patch(id, {
        isDeleted: false,
        deletedAt: undefined,
        deletedBy: undefined,
      } as any);
      const after = await ctx.db.get(id);

      await logAdminAction(ctx, admin, {
        action: "adminRestoreRecord",
        targetTable: args.table,
        targetId: rawId,
        orgId: (before as any).orgId,
        before,
        after,
      });
      restored += 1;
    }

    return { restored };
  },
});

export const adminHardDelete = mutation({
  args: { table: v.string(), id: v.string() },
  handler: async (ctx, args) => {
    const admin = await requireSuperAdmin(ctx);
    const { table } = assertAdminTable(args.table);
    assertAdminMayMutateTable(args.table, "adminHardDelete");

    const id = assertIdBelongsToTable(ctx, table, args.id);
    const before = await ctx.db.get(id);
    if (!before) throwAppError(AppErrorCode.VALIDATION_FAILED, "Record not found.");
    if (table === "customers") {
      await assertAdminCustomerMayBeDeleted(ctx, before);
    }
    if (table === "vehicles") {
      await assertRetiredNotDeleted(ctx, before as Doc<"vehicles">);
    }

    await ctx.db.delete(id);

    await logAdminAction(ctx, admin, {
      action: "adminHardDelete",
      targetTable: args.table,
      targetId: args.id,
      orgId: (before as any).orgId,
      before,
    });
  },
});
