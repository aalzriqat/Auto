import { v, ConvexError } from "convex/values";
import { query, MutationCtx } from "./_generated/server";
import { mutation } from "./functions";
import { Doc, Id } from "./_generated/dataModel";
import { paginationOptsValidator } from "convex/server";
import { requireTenantAuth, requireOwnedRow } from "./utils/tenancy";
import { PERMISSIONS } from "./utils/permissions";
import { notifyManagers, getActorName } from "./utils/notifications";
import { validateInput } from "./utils/validation";
import { UpdateExpenseSchema } from "./validations/expenses";
import { checkTenantWriteLimit } from "./rateLimit";
import { runWithIdempotency } from "./utils/idempotency";
import { hookPrepaidExpenseAmortizationsReversed } from "./accounting/workflowHooks";
import { reverseAccountingEvent } from "./accounting/reversals";
import { cancelPendingPostByKey } from "./accountingOutbox";
import { requireFeature } from "./subscriptions";
import { assertSupplierSettlementDoorAllowed } from "./utils/supplierSettlementContainment";
import { costBearerValidator } from "./utils/costBearer";
import {
  openSupplierCostRecovery,
  assertSupplierCostExpenseReversible,
  markSupplierCostRecoveryReversed,
} from "./supplierCostRecoveries";
import { paymentMethodValidator } from "./utils/paymentMethods";
import { createPrepaidScheduleForExpense, cancelPrepaidScheduleForExpense } from "./utils/prepaidExpenses/scheduleLifecycle";
import { expenseCategoryValidator as expenseCategory } from "./utils/expenseCategories";
import {
  listExpensesHandler,
  listPaymentBankOptionsHandler,
  totalExpensesByVehicleHandler,
} from "./utils/expenses/expenseReads";
import { hasExpenseAccountingExposure } from "./utils/expenses/expenseWriteRules";
import { expenseCreateFingerprint, insertExpense, prepareExpenseCreate } from "./utils/expenses/expenseCreate";
import { postPaidExpense } from "./utils/expenses/paidExpensePosting";
import { planExpenseUpdate } from "./utils/expenses/expenseUpdatePlan";

/**
 * The paid-payment boundary: every route that creates a NEW payment effect
 * (create as PAID, PENDING to PAID) lands here. `postPaidExpense` books it; the
 * two subledger rows it asks for are written here, in that order and in the same
 * transaction, because their modules are public Convex modules that utils may
 * not import.
 */
async function recordPaidExpenseSideEffects(
  ctx: MutationCtx,
  args: {
    expense: Doc<"expenses">;
    actorId: Id<"users">;
    idempotencyKey?: string;
  }
) {
  const { supplierRecovery, prepaidSchedule } = await postPaidExpense(ctx, args);

  if (supplierRecovery) {
    await openSupplierCostRecovery(ctx, {
      expense: args.expense,
      vehicle: supplierRecovery.vehicle,
      currency: supplierRecovery.currency,
      actorId: args.actorId,
    });
  }

  if (prepaidSchedule) {
    await createPrepaidScheduleForExpense(ctx, prepaidSchedule);
  }
}

// ─── Queries ─────────────────────────────────────────────────────────────────

export const listPaymentBankOptions = query({
  args: { orgId: v.id("organizations") },
  handler: async (ctx, args) => listPaymentBankOptionsHandler(ctx, args),
});

export const list = query({
  args: {
    orgId: v.id("organizations"),
    vehicleId: v.optional(v.id("vehicles")),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) => listExpensesHandler(ctx, args),
});

export const totalByVehicle = query({
  args: {
    orgId: v.id("organizations"),
    vehicleId: v.id("vehicles"),
  },
  handler: async (ctx, args) => totalExpensesByVehicleHandler(ctx, args),
});

// ─── Mutations ───────────────────────────────────────────────────────────────

/**
 * Creates a new expense record.
 */
export const create = mutation({
  args: {
    orgId: v.id("organizations"),
    vehicleId: v.optional(v.id("vehicles")),
    title: v.string(),
    amount: v.number(),
    taxAmount: v.optional(v.number()),
    date: v.number(),
    category: expenseCategory,
    status: v.optional(v.union(v.literal("PENDING"), v.literal("PAID"))),
    vendor: v.optional(v.string()),
    vendorSupplierId: v.optional(v.id("suppliers")),
    payerId: v.optional(v.id("users")),
    paymentMethod: v.optional(paymentMethodValidator),
    bankAccountId: v.optional(v.id("bankAccounts")),
    notes: v.optional(v.string()),
    isPrepaid: v.optional(v.boolean()),
    amortizationMonths: v.optional(v.number()),
    amortizationStartDate: v.optional(v.number()),
    /**
     * SCRUM-389 — who bears this cost. Absent means SHOWROOM. SUPPLIER is
     * allowed only on an owned SOURCED vehicle, non-prepaid, untaxed.
     */
    costBearer: v.optional(costBearerValidator),
    idempotencyKey: v.string(),
  },
  handler: async (ctx, args) => {
    const { user } = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.CREATE_EXPENSES]);
    const prepared = await prepareExpenseCreate(ctx, args);

    return await runWithIdempotency(
      ctx,
      {
        orgId: args.orgId,
        operation: "expenses.create",
        economic: true,
        idempotencyKey: args.idempotencyKey,
        actorId: user._id,
        fingerprint: expenseCreateFingerprint(args, prepared),
      },
      async () => {
        const id = await insertExpense(ctx, args, prepared);

        if (prepared.status === "PAID") {
          const expense = await ctx.db.get(id);
          if (!expense) throw new ConvexError("Expense could not be created.");
          await recordPaidExpenseSideEffects(ctx, {
            expense,
            actorId: user._id,
            idempotencyKey: args.idempotencyKey,
          });
        }

        const actorName = await getActorName(ctx);
        await notifyManagers(
          ctx,
          args.orgId,
          "expense.created",
          { actorName, expenseTitle: args.title, amount: `$${args.amount}` },
          { link: `/${args.orgId}/expenses?highlightId=${id}` }
        );

        return id;
      }
    );
  },
});

/**
 * Updates an expense.
 */
export const update = mutation({
  args: {
    orgId: v.id("organizations"),
    expenseId: v.id("expenses"),
    vehicleId: v.optional(v.union(v.id("vehicles"), v.null())),
    title: v.optional(v.string()),
    amount: v.optional(v.number()),
    taxAmount: v.optional(v.number()),
    date: v.optional(v.number()),
    category: v.optional(expenseCategory),
    status: v.optional(v.union(v.literal("PENDING"), v.literal("PAID"))),
    vendor: v.optional(v.string()),
    vendorSupplierId: v.optional(v.id("suppliers")),
    payerId: v.optional(v.union(v.id("users"), v.null())),
    paymentMethod: v.optional(paymentMethodValidator),
    bankAccountId: v.optional(v.union(v.id("bankAccounts"), v.null())),
    notes: v.optional(v.string()),
    isPrepaid: v.optional(v.boolean()),
    amortizationMonths: v.optional(v.number()),
    // null (distinct from omitted/undefined) explicitly clears a previously-set
    // start date back to "recognition begins the month the expense was paid" —
    // same null-means-clear convention as vehicleId/payerId below.
    amortizationStartDate: v.optional(v.union(v.number(), v.null())),
    /** SCRUM-389. Changeable only while PENDING; immutable once PAID. */
    costBearer: v.optional(costBearerValidator),
  },
  handler: async (ctx, args) => {
    const { user } = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.EDIT_EXPENSES]);

    const statusLimit = await checkTenantWriteLimit(ctx, "standardApi", args.orgId);
    if (!statusLimit.ok) {
      throw new ConvexError(`Rate limit exceeded. Try again in ${Math.ceil(statusLimit.retryAfter / 1000)}s`);
    }

    // Note: Zod schema might not expect `null` for vehicleId or payerId directly if not configured,
    // but the schema is typed using .optional(). We may need to filter out nulls or the schema might pass.
    // The UpdateExpenseSchema defines them as optional string, not nullable.
    // We can pre-process args before validation if necessary, or just validate.
    // The UpdateExpenseSchema is `.partial()`, so `undefined` is allowed. `null` from Convex might fail Zod string check.
    // Let's strip nulls before validation just for Zod.
    const argsToValidate = { ...args };
    if (argsToValidate.vehicleId === null) delete argsToValidate.vehicleId;
    if (argsToValidate.payerId === null) delete argsToValidate.payerId;
    if (argsToValidate.amortizationStartDate === null) delete argsToValidate.amortizationStartDate;
    if (argsToValidate.bankAccountId === null) delete argsToValidate.bankAccountId;

    validateInput(UpdateExpenseSchema, argsToValidate);

    const expense = await requireOwnedRow(ctx, args.orgId, "expenses", args.expenseId, "Expense not found.");
    if (!expense || expense.isDeleted || expense.orgId !== args.orgId) {
      throw new ConvexError("Expense not found.");
    }

    const { patch, willMarkPaid } = await planExpenseUpdate(ctx, args, expense);

    if (Object.keys(patch).length > 0) {
      await ctx.db.patch(args.expenseId, patch);

      // Sync amount/date on the linked legacy transaction row when they change
      if (patch.amount !== undefined || patch.date !== undefined) {
        const linkedTx = await ctx.db
          .query("transactions")
          .withIndex("by_org", (q) => q.eq("orgId", args.orgId))
          .filter((q) => q.eq(q.field("expenseId"), args.expenseId))
          .first();
        if (linkedTx) {
          const txPatch: Record<string, unknown> = {};
          if (patch.amount !== undefined) txPatch.amount = patch.amount;
          if (patch.date !== undefined) txPatch.date = patch.date;
          await ctx.db.patch(linkedTx._id, txPatch);
        }
      }

      if (willMarkPaid) {
        const updatedExpense = await ctx.db.get(args.expenseId);
        if (!updatedExpense) throw new ConvexError("Expense not found.");
        await recordPaidExpenseSideEffects(ctx, {
          expense: updatedExpense,
          actorId: user._id,
        });
      }

      const actorName = await getActorName(ctx);
      await notifyManagers(
        ctx,
        args.orgId,
        "expense.updated",
        { actorName },
        { link: `/${args.orgId}/expenses?highlightId=${args.expenseId}` }
      );
    }
  },
});

/**
 * Soft-deletes the expense row and its linked legacy transaction, then
 * notifies managers. Shared by remove() (never-posted expenses) and
 * reverseExpense() (posted expenses, called only after their accounting
 * effect has been reversed) — from the user's perspective both end the same
 * way: the expense disappears from the active list.
 */
async function softDeleteExpenseRecord(
  ctx: MutationCtx,
  args: { orgId: Id<"organizations">; expenseId: Id<"expenses">; expense: Doc<"expenses">; deletedBy: string; now: number }
) {
  await ctx.db.patch(args.expenseId, {
    isDeleted: true,
    deletedAt: args.now,
    deletedBy: args.deletedBy,
  });

  // Also soft-delete the linked legacy transaction row so reports stay consistent
  const linkedTx = await ctx.db
    .query("transactions")
    .withIndex("by_org", (q) => q.eq("orgId", args.orgId))
    .filter((q) => q.eq(q.field("expenseId"), args.expenseId))
    .first();
  if (linkedTx && !linkedTx.isDeleted) {
    await ctx.db.patch(linkedTx._id, {
      isDeleted: true,
      deletedAt: args.now,
      deletedBy: args.deletedBy,
    });
  }

  const actorName = await getActorName(ctx);
  await notifyManagers(
    ctx,
    args.orgId,
    "expense.deleted",
    { actorName, expenseTitle: args.expense.title }
  );
}

/**
 * Deletes an expense.
 */
export const remove = mutation({
  args: {
    orgId: v.id("organizations"),
    expenseId: v.id("expenses"),
  },
  handler: async (ctx, args) => {
    await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.DELETE_EXPENSES]);

    const statusLimit = await checkTenantWriteLimit(ctx, "standardApi", args.orgId);
    if (!statusLimit.ok) {
      throw new ConvexError(`Rate limit exceeded. Try again in ${Math.ceil(statusLimit.retryAfter / 1000)}s`);
    }

    const expense = await requireOwnedRow(ctx, args.orgId, "expenses", args.expenseId, "Expense not found.");
    if (!expense || expense.isDeleted || expense.orgId !== args.orgId) {
      throw new ConvexError("Expense not found.");
    }
    if (await hasExpenseAccountingExposure(ctx, args.orgId, args.expenseId)) {
      throw new ConvexError("Posted expenses cannot be deleted. Use a reversal workflow instead.");
    }
    // SCRUM-389, defence in depth: a live supplier-cost recovery means the
    // expense was paid as a supplier cost. Deleting it would orphan the
    // receivable, whatever the exposure probe above concluded.
    const recovery = await ctx.db
      .query("supplierCostRecoveries")
      .withIndex("by_org_expense", (q) => q.eq("orgId", args.orgId).eq("expenseId", args.expenseId))
      .first();
    if (recovery && recovery.status !== "REVERSED") {
      throw new ConvexError("Posted expenses cannot be deleted. Use a reversal workflow instead.");
    }

    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new ConvexError("Unauthenticated");

    // Defensive: a posted prepaid expense has accounting exposure and is blocked
    // above (reverseExpense handles it), so this only ever matches an
    // unposted/never-scheduled expense (no-op). Kept so a deleted expense can
    // never leave an ACTIVE schedule behind to keep amortizing.
    await cancelPrepaidScheduleForExpense(ctx, args.orgId, args.expenseId);

    await softDeleteExpenseRecord(ctx, {
      orgId: args.orgId,
      expenseId: args.expenseId,
      expense,
      deletedBy: identity.subject,
      now: Date.now(),
    });
  },
});

/**
 * Reverses a posted expense's accounting effect (a new offsetting journal
 * entry — the original stays in the ledger, marked REVERSED, for audit
 * purposes) and then soft-deletes the expense the same way remove() does.
 * This is the "reversal workflow" remove() points users at once an expense
 * has been posted to accounting and can no longer be deleted directly.
 */
export const reverseExpense = mutation({
  args: {
    orgId: v.id("organizations"),
    expenseId: v.id("expenses"),
    reason: v.string(),
  },
  handler: async (ctx, args) => {
    const { user } = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_FINANCE]);
    await requireFeature(ctx, args.orgId, "accounting");

    // SCRUM-869#c23881: an expense the supplier owes the dealership for cannot be reversed during the pilot,
    // because that would cancel the supplier obligation. Read-only, tenant-scoped by the index, and before the
    // rate limiter and every write. Expenses with no live supplier recovery are unaffected.
    const liveRecovery = await ctx.db
      .query("supplierCostRecoveries")
      .withIndex("by_org_expense", (q) => q.eq("orgId", args.orgId).eq("expenseId", args.expenseId))
      .first();
    if (liveRecovery && liveRecovery.status !== "REVERSED") {
      assertSupplierSettlementDoorAllowed("SUPPLIER_COST_EXPENSE_REVERSAL_PILOT_DISABLED");
    }

    const statusLimit = await checkTenantWriteLimit(ctx, "standardApi", args.orgId);
    if (!statusLimit.ok) {
      throw new ConvexError(`Rate limit exceeded. Try again in ${Math.ceil(statusLimit.retryAfter / 1000)}s`);
    }

    const reason = args.reason.trim();
    if (!reason) throw new ConvexError("A reason is required to reverse a posted expense.");

    const expense = await requireOwnedRow(ctx, args.orgId, "expenses", args.expenseId, "Expense not found.");
    if (!expense || expense.isDeleted || expense.orgId !== args.orgId) {
      throw new ConvexError("Expense not found.");
    }

    // SCRUM-389: a supplier-borne cost can be reversed only once nothing has
    // been recovered on it. Re-read here, inside this transaction; the recovery
    // row is patched below, so a concurrent receipt conflicts and serializes.
    const supplierRecovery = await assertSupplierCostExpenseReversible(ctx, args.orgId, args.expenseId);

    const now = Date.now();
    const postedEvent = await ctx.db
      .query("accountingEvents")
      .withIndex("by_org_source", (q) =>
        q.eq("orgId", args.orgId).eq("sourceType", "expenses").eq("sourceId", args.expenseId.toString())
      )
      .filter((q) => q.eq(q.field("eventType"), "EXPENSE_POSTED"))
      .first();

    // Whether this reversal unwound anything that had actually reached the
    // ledger. Only then does the expense keep a place in the operational P&L
    // (see the reversedAt patch below) — a reversal that cancelled nothing but
    // queued posts has no GL footprint to mirror.
    let reversedPostedGl = false;

    if (postedEvent) {
      // Actually posted to the ledger — create a real offsetting journal entry.
      await reverseAccountingEvent(ctx, {
        orgId: args.orgId,
        originalEventId: postedEvent._id,
        reversalDate: now,
        reason,
        actorId: user._id,
        idempotencyKey: `expense_reversed_${args.expenseId}`,
      });
      reversedPostedGl = true;
    } else {
      // No chart of accounts / open period existed when this expense was
      // marked paid, so it never actually posted — it's just queued. Nothing
      // was posted, so there's nothing to reverse; drop the queued post.
      const cancelled = await cancelPendingPostByKey(ctx, args.orgId, `expense_posted_${args.expenseId}`);
      if (!cancelled) {
        throw new ConvexError("This expense hasn't been posted to accounting — delete it directly instead.");
      }
    }

    // Prepaid expense: unwind the amortization half of the lifecycle too. This
    // reverses every asset→expense release already posted (and drops any queued
    // month) and stops future recognition, so together with the EXPENSE_POSTED
    // reversal above the whole schedule nets back to zero — no orphaned Prepaid
    // Expenses balance, no expense recognized for a reversed prepayment.
    const schedule = await cancelPrepaidScheduleForExpense(ctx, args.orgId, args.expenseId);
    if (schedule) {
      // A prepaid can have posted GL events even when EXPENSE_POSTED never
      // posted: an accelerated write-off posts as soon as its own date falls in
      // an open period, regardless of whether the expense behind it ever landed
      // (only amortization waits for that). Anything reversed here is ledger
      // history this expense still has to account for.
      const reversedAmortizations = await hookPrepaidExpenseAmortizationsReversed(ctx, {
        orgId: args.orgId,
        scheduleId: schedule,
        reason,
        actorId: user._id,
        reversalDate: now,
      });
      if (reversedAmortizations > 0) reversedPostedGl = true;
    }

    if (supplierRecovery) {
      await markSupplierCostRecoveryReversed(ctx, supplierRecovery, user._id, now);
    }

    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new ConvexError("Unauthenticated");

    // Stamp the reversal's accounting date before the soft delete: the same
    // `now` handed to reverseAccountingEvent above, so the operational P&L
    // credits this back in exactly the month the ledger's reversing entry
    // lands in. Deriving it from deletedAt instead would drift whenever the
    // two straddle a month boundary.
    //
    // Only when something actually posted. reversedAt is what keeps a
    // soft-deleted expense visible to the operational P&L (reports.ts), so
    // stamping it after merely cancelling a queued post would invent an
    // expense in the original month and a reversing credit in this one for a
    // ledger that holds neither — the report's own precondition is that an
    // expense which never posted carries no reversedAt. Left unstamped, the
    // soft delete takes it out of the report entirely, matching the GL's zero.
    if (reversedPostedGl) {
      await ctx.db.patch(args.expenseId, { reversedAt: now });
    }

    await softDeleteExpenseRecord(ctx, {
      orgId: args.orgId,
      expenseId: args.expenseId,
      expense,
      deletedBy: identity.subject,
      now,
    });
  },
});

