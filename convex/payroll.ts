import { createOpeningSettlementReader, type OpeningSettlementReader } from "./utils/openingSettlementBasis";
import { v, ConvexError } from "convex/values";
import { query, MutationCtx } from "./_generated/server";
import { mutation } from "./functions";
import { Doc, Id } from "./_generated/dataModel";
import { requireOwnedRow, requireTenantAuth, TenantAuthContext } from "./utils/tenancy";
import { PERMISSIONS, isSystemOwnerRole } from "./utils/permissions";
import {
  getOrgCurrency,
  hookEmployeeAdvancePaid,
  hookEmployeeAdvanceRecovered,
  hookPayrollAccrued,
  hookPayrollPaid,
  hookCommissionAccrued,
  isPostableNow,
  commissionEntriesOutstandingStatus,
  safeAdjustmentSeq,
  recognizedCommissionMinor,
  commissionAccountingDate,
  commissionAccrualStrandedReason,
} from "./accounting/workflowHooks";
import { toMinorUnits, fromMinorUnits, assertFiniteNumber } from "./utils/money";
import { paymentMethodValidator, normalizePaymentMethod, PaymentMethod } from "./utils/paymentMethods";
import { runWithIdempotency } from "./utils/idempotency";
import { isCommissionOwed } from "./utils/commission";
import { saleHasActiveDealUnwind } from "./utils/dealUnwindGuard";
import { commissionHeldForUnsettledBalance } from "./utils/commissionBalanceHold";
import { checkPostingAllowed } from "./accountingPeriods";
import { listEligibleBanks, requireActiveBankInCurrency } from "./utils/bankAccountGuards";
import { AppErrorCode, throwAppError } from "./utils/errors";
import { openingAdvanceBasis } from "./utils/openingAdvanceBasis";
import { collectOpeningCommissions, openingCommissionsForItem } from "./utils/openingCommissionBasis";

// ─── Employee compensation (fixed monthly salary) ──────────────────────────────

/**
 * Sets a team member's fixed monthly salary. History is kept: the previous
 * active row (if any) is deactivated and a new active row inserted, so past
 * payroll runs still reflect the salary that applied when they ran.
 */
export const setCompensation = mutation({
  args: {
    orgId: v.id("organizations"),
    userId: v.id("users"),
    monthlySalary: v.number(),
  },
  handler: async (ctx, args) => {
    try {
      const authCtx = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_PAYROLL]);
      const { user } = authCtx;
      assertNotSelfBeneficiary(authCtx, args.userId, "set your own salary");
      if (!(args.monthlySalary >= 0)) {
        throw new ConvexError("Monthly salary must be zero or a positive number.");
      }

      // Verify the target is a member of this org.
      const membership = await ctx.db
        .query("memberships")
        .withIndex("by_org_user", (q) => q.eq("orgId", args.orgId).eq("userId", args.userId))
        .unique();
      if (!membership) {
        throw new ConvexError("User is not a member of this organization.");
      }

      const currency = await getOrgCurrency(ctx, args.orgId);
      const now = Date.now();

      const existing = await ctx.db
        .query("employeeCompensation")
        .withIndex("by_org_user_active", (q) =>
          q.eq("orgId", args.orgId).eq("userId", args.userId).eq("active", true)
        )
        .collect();
      for (const row of existing) {
        await ctx.db.patch(row._id, { active: false, updatedAt: now, updatedBy: user._id });
      }

      const id = await ctx.db.insert("employeeCompensation", {
        orgId: args.orgId,
        userId: args.userId,
        monthlySalaryMinor: toMinorUnits(args.monthlySalary, currency),
        currency,
        effectiveFrom: now,
        active: true,
        createdAt: now,
        createdBy: user._id,
        updatedAt: now,
        updatedBy: user._id,
      });
      return id;
    } catch (error) {
      if (error instanceof ConvexError) throw error;
      console.error("payroll.setCompensation failed", error);
      throw new ConvexError("An unexpected error occurred. Please try again later.");
    }
  },
});

/** Lists the active compensation for every member (salary shown in major units). */
export const listCompensation = query({
  args: { orgId: v.id("organizations") },
  handler: async (ctx, args) => {
    await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.VIEW_PAYROLL]);
    const rows = await ctx.db
      .query("employeeCompensation")
      .withIndex("by_org", (q) => q.eq("orgId", args.orgId))
      .filter((q) => q.eq(q.field("active"), true))
      .collect();
    return await Promise.all(
      rows.map(async (r) => {
        const u = await ctx.db.get(r.userId);
        return {
          ...r,
          monthlySalary: fromMinorUnits(r.monthlySalaryMinor, r.currency),
          userName: u?.name ?? u?.email ?? "Unknown",
        };
      })
    );
  },
});

// ─── Employee advances (سلفة) — a recoverable ASSET, not an expense ─────────────

export const listPayrollBankOptions = query({
  args: { orgId: v.id("organizations") },
  handler: async (ctx, args) => {
    await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_PAYROLL]);
    return await listEligibleBanks(ctx, args.orgId, await getOrgCurrency(ctx, args.orgId));
  },
});

export const recordAdvance = mutation({
  args: {
    orgId: v.id("organizations"),
    userId: v.id("users"),
    amount: v.number(),
    date: v.optional(v.number()),
    method: v.optional(paymentMethodValidator),
    bankAccountId: v.optional(v.id("bankAccounts")),
    note: v.optional(v.string()),
    idempotencyKey: v.string(),
  },
  handler: async (ctx, args) => {
    try {
      const authCtx = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_PAYROLL]);
      const { user } = authCtx;
      assertNotSelfBeneficiary(authCtx, args.userId, "issue yourself an advance");
      if (!(args.amount > 0)) {
        throw new ConvexError("Advance amount must be a positive number.");
      }
      const membership = await ctx.db
        .query("memberships")
        .withIndex("by_org_user", (q) => q.eq("orgId", args.orgId).eq("userId", args.userId))
        .unique();
      if (!membership) {
        throw new ConvexError("User is not a member of this organization.");
      }

      // Idempotent: a double-click or network retry with the same key returns
      // the first advance instead of issuing (and disbursing) a second one.
      return await runWithIdempotency(
        ctx,
        {
          orgId: args.orgId,
          operation: "payroll.recordAdvance",
          economic: true,
          idempotencyKey: args.idempotencyKey,
          actorId: user._id,
          // `method` selects the credit account in hookEmployeeAdvancePaid, so
          // two advances identical except for it are different economic
          // instructions. It is normalized here the same way the callback
          // normalizes it, so the fingerprint matches the effect rather than
          // the raw input. `note` is hashed too: it is caller-stable, and a
          // changed one under a reused identity is a different record.
          fingerprint: JSON.stringify({
            userId: args.userId,
            amount: args.amount,
            date: args.date ?? null,
            method: normalizePaymentMethod(args.method),
            ...(args.bankAccountId ? { bankAccountId: args.bankAccountId } : {}),
            note: args.note?.trim() || null,
          }),
        },
        async () => {
          const currency = await getOrgCurrency(ctx, args.orgId);
          const now = Date.now();
          const date = args.date ?? now;
          const method = normalizePaymentMethod(args.method);
          if (method !== "CASH") {
            await requireActiveBankInCurrency(ctx, {
              orgId: args.orgId, bankAccountId: args.bankAccountId, currency,
              missingMessage: "Select the physical bank account used for this advance.",
              currencySubject: "employee advance", errorCode: AppErrorCode.PAYROLL_BANK_INVALID,
            });
          } else if (args.bankAccountId) {
            throwAppError(AppErrorCode.PAYROLL_BANK_NOT_APPLICABLE, "A cash advance cannot name a bank account.");
          }

          const advanceId = await ctx.db.insert("employeeAdvances", {
            orgId: args.orgId,
            userId: args.userId,
            amountMinor: toMinorUnits(args.amount, currency),
            recoveredMinor: 0,
            currency,
            date,
            method,
            bankAccountId: args.bankAccountId,
            status: "OUTSTANDING",
            note: args.note,
            createdBy: user._id,
            createdAt: now,
            updatedAt: now,
          });

          // GL: Dr Employee Advances (asset) / Cr cash — NOT an expense.
          await hookEmployeeAdvancePaid(ctx, {
            orgId: args.orgId,
            advanceId,
            userId: args.userId,
            amountMinor: toMinorUnits(args.amount, currency),
            currency,
            paymentMethod: method,
            bankAccountId: args.bankAccountId,
            actorId: user._id,
            occurredAt: date,
          });

          return advanceId;
        }
      );
    } catch (error) {
      if (error instanceof ConvexError) throw error;
      console.error("payroll.recordAdvance failed", error);
      throw new ConvexError("An unexpected error occurred. Please try again later.");
    }
  },
});

/**
 * Records a direct repayment of an outstanding advance. Recovers the full
 * remaining balance by default, or a specific `amount` for a partial repayment
 * (the advance stays OUTSTANDING until fully recovered).
 */
export const recoverAdvance = mutation({
  args: {
    orgId: v.id("organizations"),
    advanceId: v.id("employeeAdvances"),
    method: v.optional(paymentMethodValidator),
    bankAccountId: v.optional(v.id("bankAccounts")),
    amount: v.optional(v.number()),
    idempotencyKey: v.string(),
  },
  handler: async (ctx, args) => {
    try {
      const authCtx = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_PAYROLL]);
      const { user } = authCtx;
      const advance = await requireOwnedRow(ctx, args.orgId, "employeeAdvances", args.advanceId, "Advance not found.");
      if (advance.isDeleted) {
        throw new ConvexError("Advance not found.");
      }
      // Separation of duties: a non-owner payroll admin must not clear the record
      // of their OWN debt — an independent actor has to record the repayment.
      assertNotSelfBeneficiary(authCtx, advance.userId, "record repayment of your own advance");
      const openingBasis = await openingAdvanceBasis(ctx, args.orgId, args.advanceId);
      if (openingBasis.kind === "INVALID") throw new ConvexError(openingBasis.reason);
      if (openingBasis.kind === "OPENING" && !(Date.now() >= openingBasis.basisDate)) {
        throw new ConvexError("An advance repayment cannot precede its posted opening date. Nothing has changed.");
      }

      const method = normalizePaymentMethod(args.method);

      // ── State-independent validation runs BEFORE the replay boundary ──────
      //
      // This ordering is the invariant, not a detail: a replay may only be
      // resolved AFTER the request has been validated on its own terms. Any
      // check left until after the identity lookup is a check a replay can skip,
      // and a canonicalised fingerprint makes distinct invalid inputs collide
      // onto a stored valid one. Concretely, all three of `0.0004` (positive but
      // below JOD's minor unit), `0`, and `-0.0004` convert to 0 minor units and
      // serialize identically — `Math.round(-0.0004 * 1000)` is `-0`, which
      // JSON.stringify writes as `0`. With validation inside the callback, a
      // first call of 0.0004 booked a zero-value recovery and a zero-value GL
      // event, and a later `0` or `-0.0004` matched its fingerprint and was
      // replayed as success without the positivity check ever running.
      //
      // So the amount is fully resolved and refused here: finite, positive as
      // submitted, and still positive once converted to minor units. An amount
      // that moves no money is not an economic instruction and must never reach
      // the command log.
      let requestedMinor: number | null = null;
      if (args.amount !== undefined) {
        assertFiniteNumber(args.amount, "repayment amount");
        if (!(args.amount > 0)) {
          throw new ConvexError("Repayment amount must be a positive number.");
        }
        requestedMinor = toMinorUnits(args.amount, advance.currency);
        if (requestedMinor <= 0) {
          throw new ConvexError("Repayment amount is smaller than the smallest unit of currency.");
        }
      }

      // ONE authoritative replay boundary.
      //
      // A `(orgId, idempotencyKey)`-only lookup used to run HERE, ahead of
      // `runWithIdempotency`, and resolve a replay by itself. It matched on the
      // key alone — not the advance, not the amount, not the method — so a
      // retained identity carrying a materially DIFFERENT economic instruction
      // found an unrelated recovery row and was returned as success: a second
      // idempotency authority that failed OPEN, in front of the one that fails
      // CLOSED. Because it returned before `run()`, the fingerprint comparison
      // that would have caught it was unreachable on that path.
      //
      // Its legitimate job is preserved rather than deleted: the OUTSTANDING
      // refusal now lives INSIDE the callback, so a genuine replay is resolved
      // from the command log before that refusal can reject it — which is the
      // only reason the shortcut had to exist.
      //
      // The fingerprint is taken over the REQUEST AS SUBMITTED, never over
      // post-read state. `args.amount === undefined` means "the full remaining
      // balance", and that intent is stable across retries even though the
      // balance it resolves to is not; hashing the balance-derived amount would
      // make a genuine retry look like a different command the moment the
      // balance moved. `method` is normalized first so an omitted method and an
      // explicit CASH one are one intent, not a false conflict.
      //
      // ⚠️ The field is deliberately still named `recoverMinor` and still carries
      // minor units, because rows committed BEFORE this change stored exactly
      // `{advanceId, recoverMinor, method}` with `recoverMinor` computed by this
      // same `toMinorUnits(args.amount, currency)` expression. Keeping the shape
      // means an identical retry of a pre-existing EXPLICIT partial recovery
      // still replays instead of hard-conflicting. That matters: a false conflict
      // is not a safe refusal here — the operator would resubmit under a fresh
      // key and book a SECOND recovery row and a SECOND GL event.
      //
      // ⚠️ ACCEPTED RESIDUAL, stated precisely because the imprecise version of
      // this sentence was wrong. Legacy rows written by an OMITTED-amount (full)
      // recovery stored the then-outstanding balance rather than null. Such a row
      // conflicts with an omitted retry (null vs a number) — pinned by test — but
      // it MATCHES a new EXPLICIT request whose minor value equals that balance.
      // It is NOT true that legacy full rows "always conflict".
      //
      // That match is judged correct rather than merely tolerated: a fingerprint
      // hit requires the same advance, the same minor amount and the same method,
      // which is the same economic instruction however it was phrased — the same
      // reasoning that makes an omitted method and an explicit CASH one one intent.
      // The conflicting sub-case is safe for a different reason: the advance is
      // already RECOVERED, so a fresh-key resubmission is refused by the status
      // check and cannot duplicate.
      //
      // ⚠️ That safety argument depends on advances being monotonic — nothing
      // reopens or reverses a RECOVERED advance today. If a reversal, correction
      // or reopen path is ever added, this reasoning lapses and the FULL-versus-
      // EXACT ambiguity must be re-assessed, because the legacy format carries no
      // request-mode bit to distinguish them.
      //
      // Converting through `toMinorUnits` also rounds, so float noise in the
      // submitted amount cannot manufacture a spurious conflict.
      return await runWithIdempotency(
        ctx,
        {
          orgId: args.orgId,
          operation: "payroll.recoverAdvance",
          economic: true,
          idempotencyKey: args.idempotencyKey,
          actorId: user._id,
          fingerprint: JSON.stringify({
            advanceId: args.advanceId,
            recoverMinor: requestedMinor,
            method,
            ...(args.bankAccountId ? { bankAccountId: args.bankAccountId } : {}),
          }),
        },
        async () => {
          // Re-read inside the guarded path. Being precise about what this does
          // and does not buy: within one Convex transaction it is byte-identical
          // to the read above, and Convex retries the WHOLE mutation on an OCC
          // conflict, so it is not closing a race the outer read leaves open. It
          // is kept because it makes the guarded block self-contained — the
          // economic decision reads its own state rather than inheriting a value
          // captured before the boundary was entered — which is what stops a
          // later edit from quietly reintroducing the original defect.
          const current = await ctx.db.get(args.advanceId);
          if (!current || current.isDeleted || current.orgId !== args.orgId) {
            throw new ConvexError("Advance not found.");
          }
          if (current.status !== "OUTSTANDING") {
            throw new ConvexError("Only an outstanding advance can be recovered.");
          }
          const outstandingMinor = current.amountMinor - current.recoveredMinor;
          if (outstandingMinor <= 0) {
            throw new ConvexError("This advance has nothing left to recover.");
          }

          // Full remaining balance unless a partial was given. The amount itself
          // was already validated above; only the balance-DEPENDENT check can
          // live here, because it is the one that genuinely needs current state.
          const recoverMinor = requestedMinor ?? outstandingMinor;
          if (recoverMinor > outstandingMinor) {
            throw new ConvexError("Repayment amount exceeds the outstanding balance.");
          }

          // An inbound CHEQUE is held in CHEQUES_IN_HAND until clearance; it
          // has not entered a physical bank yet.
          if (method === "BANK_TRANSFER" || method === "CARD") {
            await requireActiveBankInCurrency(ctx, {
              orgId: args.orgId, bankAccountId: args.bankAccountId, currency: current.currency,
              missingMessage: "Select the physical bank account that received this repayment.",
              currencySubject: "employee advance repayment", errorCode: AppErrorCode.PAYROLL_BANK_INVALID,
            });
          } else if (args.bankAccountId) {
            throwAppError(AppErrorCode.PAYROLL_BANK_NOT_APPLICABLE, "A cash or held-cheque repayment cannot name a bank account.");
          }

          const now = Date.now();

          // Don't credit Employee Advances before the issuance that debited it has
          // actually posted — otherwise the asset goes negative (issuance queued in
          // a closed period, recovery posts now). Only enforced when the recovery
          // would post now; if it too would queue, it drains after the issuance.
          if (openingBasis.kind === "ORDINARY" && await isPostableNow(ctx, args.orgId, now)) {
            await assertAdvanceIssuancePosted(ctx, args.orgId, args.advanceId);
          }

          const newRecovered = current.recoveredMinor + recoverMinor;
          await ctx.db.patch(args.advanceId, {
            recoveredMinor: newRecovered,
            status: newRecovered >= current.amountMinor ? "RECOVERED" : "OUTSTANDING",
            updatedAt: now,
          });

          // One immutable recovery row per repayment → its own GL identity, so
          // partial repayments each post a distinct EMPLOYEE_ADVANCE_RECOVERED.
          const recoveryId = await ctx.db.insert("employeeAdvanceRecoveries", {
            orgId: args.orgId,
            advanceId: args.advanceId,
            userId: current.userId,
            amountMinor: recoverMinor,
            currency: current.currency,
            method,
            bankAccountId: args.bankAccountId,
            source: "DIRECT",
            recoveredAt: now,
            recoveredBy: user._id,
            idempotencyKey: args.idempotencyKey,
          });

          // GL: Dr cash / Cr Employee Advances — the asset is settled.
          await hookEmployeeAdvanceRecovered(ctx, {
            orgId: args.orgId,
            advanceId: args.advanceId,
            recoveryId,
            userId: current.userId,
            amountMinor: recoverMinor,
            currency: current.currency,
            paymentMethod: method,
            bankAccountId: args.bankAccountId,
            actorId: user._id,
            occurredAt: now,
          });

          return recoveryId;
        }
      );
    } catch (error) {
      if (error instanceof ConvexError) throw error;
      console.error("payroll.recoverAdvance failed", error);
      throw new ConvexError("An unexpected error occurred. Please try again later.");
    }
  },
});

/** Lists advances (optionally only outstanding), amounts shown in major units. */
export const listAdvances = query({
  args: {
    orgId: v.id("organizations"),
    onlyOutstanding: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.VIEW_PAYROLL]);
    const rows = await ctx.db
      .query("employeeAdvances")
      .withIndex("by_org", (q) => q.eq("orgId", args.orgId))
      .filter((q) => q.neq(q.field("isDeleted"), true))
      .collect();
    const filtered = args.onlyOutstanding ? rows.filter((r) => r.status === "OUTSTANDING") : rows;
    return await Promise.all(
      filtered.map(async (r) => {
        const u = await ctx.db.get(r.userId);
        return {
          ...r,
          amount: fromMinorUnits(r.amountMinor, r.currency),
          recovered: fromMinorUnits(r.recoveredMinor, r.currency),
          outstanding: fromMinorUnits(r.amountMinor - r.recoveredMinor, r.currency),
          userName: u?.name ?? u?.email ?? "Unknown",
        };
      })
    );
  },
});

/**
 * Total outstanding advance (minor units) for one employee — used by the
 * payroll run engine. When a run currency is given, every outstanding advance
 * must be in it (payroll performs no conversion); a mismatch throws rather than
 * summing incomparable amounts.
 */
export async function outstandingAdvanceMinor(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  userId: Id<"users">,
  runCurrency?: string
): Promise<number> {
  const rows = await ctx.db
    .query("employeeAdvances")
    .withIndex("by_org_user", (q) => q.eq("orgId", orgId).eq("userId", userId))
    .filter((q) => q.and(q.eq(q.field("status"), "OUTSTANDING"), q.neq(q.field("isDeleted"), true)))
    .collect();
  let sum = 0;
  for (const r of rows) {
    if (runCurrency !== undefined) assertSameCurrency(r.currency, runCurrency, "an employee advance");
    sum += r.amountMinor - r.recoveredMinor;
  }
  return sum;
}

// ─── Monthly payroll run (Option A: commissions paid through payroll) ───────────

/**
 * Salary (minor units) applicable to a period, per active member. Picks the
 * latest compensation row that took effect on or before the period's end. There
 * is NO fallback to a later row: an employee first paid in July has no June
 * salary, and silently back-paying today's rate for months never worked would
 * fabricate wages. All amounts must already be in the run currency.
 */
async function resolveSalariesForPeriod(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  periodEndMs: number,
  currency: string,
  activeMemberIds: Set<string>
): Promise<Map<string, number>> {
  const comps = await ctx.db
    .query("employeeCompensation")
    .withIndex("by_org", (q) => q.eq("orgId", orgId))
    .collect();
  const byUser = new Map<string, typeof comps>();
  for (const c of comps) {
    if (!activeMemberIds.has(c.userId)) continue;
    const list = byUser.get(c.userId) ?? [];
    list.push(c);
    byUser.set(c.userId, list);
  }
  const salaryByUser = new Map<string, number>();
  for (const [uid, rows] of byUser) {
    const applicable = rows
      .filter((r) => r.effectiveFrom <= periodEndMs)
      .sort((a, b) => b.effectiveFrom - a.effectiveFrom)[0];
    if (!applicable) continue; // no salary in force for this period → not paid
    assertSameCurrency(applicable.currency, currency, "a salary");
    salaryByUser.set(uid, applicable.monthlySalaryMinor);
  }
  return salaryByUser;
}

/**
 * Completed, unpaid, positive commissions grouped by salesperson (active members
 * only). A run may sweep OLDER outstanding commissions forward, but never one
 * earned AFTER the period — otherwise a retroactive run would recognize a
 * commission expense before the sale happened. `saleDate <= periodEndMs` is the
 * cutoff.
 */
async function collectUnpaidCommissions(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  currency: string,
  activeMemberIds: Set<string>,
  periodEndMs: number
): Promise<Map<string, { minor: number; saleIds: Id<"sales">[] }>> {
  const sales = await ctx.db
    .query("sales")
    .withIndex("by_org", (q) => q.eq("orgId", orgId))
    .filter((q) =>
      q.and(
        q.neq(q.field("isDeleted"), true),
        q.eq(q.field("status"), "COMPLETED"),
        q.eq(q.field("commissionPaidAt"), undefined)
      )
    )
    .collect();
  const byUser = new Map<string, { minor: number; saleIds: Id<"sales">[] }>();
  for (const s of sales) {
    // The shared "still owes a commission" rule (convex/utils/commission.ts),
    // so the sweep, the commissions page and the Commission Payable
    // reconciliation cannot disagree about what is outstanding. The two
    // conditions below it are payroll's own additions, not part of that rule.
    if (!isCommissionOwed(s)) continue;
    if (!activeMemberIds.has(s.salespersonId)) continue;
    if (s.saleDate > periodEndMs) continue; // earned after this period
    // SCRUM-693 D1: a deal being unwound is not swept into a run.
    if (await saleHasActiveDealUnwind(ctx, orgId, s._id)) continue;
    // SCRUM-968: a balance sale's commission is held until its customer invoice is settled.
    if (await commissionHeldForUnsettledBalance(ctx, s)) continue;
    const entry = byUser.get(s.salespersonId) ?? { minor: 0, saleIds: [] };
    entry.minor += toMinorUnits(s.commissionAmount, currency);
    entry.saleIds.push(s._id);
    byUser.set(s.salespersonId, entry);
  }
  return byUser;
}

/**
 * Whether an extra deal commission line is still owed through payroll: not
 * removed, not paid, on a live COMPLETED sale that is not being unwound, in the
 * run's currency. The same rule drives the sweep, approval and payment, so the
 * three cannot disagree about what a payslip carries.
 */
async function isDealLineOwed(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  line: Doc<"dealCommissionLines">,
  currency: string
): Promise<boolean> {
  if (line.orgId !== orgId || line.removedAt !== undefined || line.paidAt !== undefined) return false;
  if (line.currency !== currency || !(line.amountMinor > 0)) return false;
  const sale = await ctx.db.get(line.saleId);
  if (!sale || sale.orgId !== orgId || sale.isDeleted === true || sale.status !== "COMPLETED") return false;
  if (await saleHasActiveDealUnwind(ctx, orgId, sale._id)) return false;
  // SCRUM-968: held while the balance sale's customer invoice is unsettled.
  return !(await commissionHeldForUnsettledBalance(ctx, sale));
}

/**
 * Unpaid extra deal commission lines grouped by employee (active members only),
 * with the same `saleDate <= periodEnd` cutoff as the sale commissions.
 */
async function collectUnpaidCommissionLines(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  currency: string,
  activeMemberIds: Set<string>,
  periodEndMs: number
): Promise<Map<string, { minor: number; lineIds: Id<"dealCommissionLines">[] }>> {
  const byUser = new Map<string, { minor: number; lineIds: Id<"dealCommissionLines">[] }>();
  for (const memberId of activeMemberIds) {
    const lines = await ctx.db
      .query("dealCommissionLines")
      .withIndex("by_org_employee", (q) => q.eq("orgId", orgId).eq("employeeId", memberId as Id<"users">))
      .collect();
    for (const line of lines) {
      if (!(await isDealLineOwed(ctx, orgId, line, currency))) continue;
      const sale = await ctx.db.get(line.saleId);
      if (!sale || sale.saleDate > periodEndMs) continue;
      const entry = byUser.get(memberId) ?? { minor: 0, lineIds: [] };
      entry.minor += line.amountMinor;
      entry.lineIds.push(line._id);
      byUser.set(memberId, entry);
    }
  }
  return byUser;
}

/**
 * Every stored minor-unit amount is meaningful only in its own currency, and
 * payroll performs no conversion — mixing currencies would silently misvalue
 * pay. Reject rather than guess.
 */
function assertSameCurrency(recordCurrency: string, runCurrency: string, what: string): void {
  if (recordCurrency !== runCurrency) {
    throw new ConvexError(
      `Cannot process ${what} in ${recordCurrency} on a ${runCurrency} payroll run. Currencies must match.`
    );
  }
}

/**
 * Separation of duties: a non-owner with manage:payroll must not be the
 * beneficiary of their own payroll action (set their own salary, advance
 * themselves, or approve/pay a run that includes their own payslip). The owner
 * is the ultimate authority and is exempt so a one-person dealership still
 * works. Owner self-payment stays possible but is the explicit, audited actor.
 */
function assertNotSelfBeneficiary(authCtx: TenantAuthContext, beneficiaryUserId: Id<"users">, action: string): void {
  if (isSystemOwnerRole(authCtx.role)) return;
  if (authCtx.user._id === beneficiaryUserId) {
    throw new ConvexError(
      `Only the organization owner can ${action}. Ask an owner to perform or approve this.`
    );
  }
}

/** True while a payroll accrual for this key is still queued (not yet posted). */
async function accrualStillQueued(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  idempotencyKey: string
): Promise<boolean> {
  const pending = await ctx.db
    .query("pendingAccountingEvents")
    .withIndex("by_org_idempotency", (q) => q.eq("orgId", orgId).eq("idempotencyKey", idempotencyKey))
    .filter((q) => q.neq(q.field("status"), "POSTED"))
    .first();
  return pending !== null;
}

/** Blocks recovery until the advance's issuance debit is actually on the books. */
async function assertAdvanceIssuancePosted(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  advanceId: Id<"employeeAdvances">
): Promise<void> {
  if (await accrualStillQueued(ctx, orgId, `employee_advance_paid_${advanceId}`)) {
    throw new ConvexError(
      "This advance's issuance hasn't posted to the ledger yet (its accounting period may be closed). Open the period so the issuance posts, then record the repayment."
    );
  }
}

/**
 * Payment-path counterpart of assertAccrualsPosted for advance recovery: every
 * outstanding advance the run could recover must have its issuance POSTED before
 * a payment that posts now credits Employee Advances — otherwise the asset is
 * credited below a debit that is still queued (issuance dated to a closed
 * period), driving it negative. Checked against the same outstanding-advance
 * population recoverItemAdvances will draw from.
 */
async function assertRecoverableAdvanceBasis(
  ctx: MutationCtx,
  request: Readonly<{
    orgId: Id<"organizations">;
    advanceId: Id<"employeeAdvances">;
    ordinaryIssuanceRequired: boolean;
    effectiveDate: number;
  }>,
): Promise<void> {
  const { orgId, advanceId, ordinaryIssuanceRequired, effectiveDate } = request;
  const basis = await openingAdvanceBasis(ctx, orgId, advanceId);
  if (basis.kind === "INVALID") throw new ConvexError(basis.reason);
  if (basis.kind === "OPENING" && !(effectiveDate >= basis.basisDate)) {
    throw new ConvexError("Payroll cannot recover an advance before its posted opening date. Nothing has changed.");
  }
  if (basis.kind === "ORDINARY" && ordinaryIssuanceRequired) await assertAdvanceIssuancePosted(ctx, orgId, advanceId);
}

async function assertAdvanceIssuancesPosted(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  items: { userId: Id<"users">; currency: string }[],
  ordinaryIssuanceRequired: boolean,
  effectiveDate: number,
): Promise<void> {
  const seen = new Set<string>();
  for (const item of items) {
    const key = `${item.userId}:${item.currency}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const advances = await ctx.db
      .query("employeeAdvances")
      .withIndex("by_org_user", (q) => q.eq("orgId", orgId).eq("userId", item.userId))
      .filter((q) => q.and(q.eq(q.field("status"), "OUTSTANDING"), q.neq(q.field("isDeleted"), true)))
      .collect();
    for (const adv of advances) {
      if (adv.currency !== item.currency) continue;
      await assertRecoverableAdvanceBasis(ctx, { orgId, advanceId: adv._id, ordinaryIssuanceRequired, effectiveDate });
    }
  }
}

/**
 * Guards payment: every salary and still-settleable commission accrual for the
 * run must already be POSTED before the payment (which will post now) clears the
 * corresponding payable. A queued accrual (e.g. dated to a closed period) means
 * the payable does not yet exist in the GL — paying would drive it negative.
 */
async function assertAccrualsPosted(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  items: {
    _id: Id<"payrollItems">;
    baseSalaryMinor: number;
    commissionSaleIds: Id<"sales">[];
    commissionLineIds?: Id<"dealCommissionLines">[];
    currency: string;
  }[]
): Promise<void> {
  for (const item of items) {
    for (const lineId of item.commissionLineIds ?? []) {
      const failed = await ctx.db
        .query("pendingAccountingEvents")
        .withIndex("by_org_idempotency", (q) =>
          q.eq("orgId", orgId).eq("idempotencyKey", `commission_line_accrued_${lineId}`)
        )
        .filter((q) => q.eq(q.field("status"), "FAILED"))
        .first();
      if (failed) {
        throw new ConvexError(
          "A ledger entry for a commission line in this run has failed and needs to be retried before you can pay. Ask an administrator to retry it from Accounting → Setup."
        );
      }
      if (await accrualStillQueued(ctx, orgId, `commission_line_accrued_${lineId}`)) {
        throw new ConvexError(
          "A commission line in this run hasn't posted to the ledger yet (its accounting period may be closed). Open the period so it posts, then pay."
        );
      }
    }
    if (item.baseSalaryMinor > 0 && (await accrualStillQueued(ctx, orgId, `payroll_accrued_${item._id}`))) {
      throw new ConvexError(
        "This run's salary accrual hasn't posted to the ledger yet (its accounting period may be closed). Open the period so the accrual posts, then pay."
      );
    }
    for (const saleId of item.commissionSaleIds) {
      const sale = await ctx.db.get(saleId);
      if (!sale || sale.commissionPaidAt != null || !sale.commissionAmount || sale.commissionAmount <= 0) continue;
      // Corrections credit Commission Payable exactly as the accrual does, so
      // checking the accrual alone was not enough: payment debits the full
      // CORRECTED amount (settleItemCommissions re-derives it from the live
      // sale), and a queued correction means the GL only holds the original —
      // the difference comes straight out of the payable as a negative.
      // Outstanding STATUS, not merely "is it queued". `commissionEntriesStillQueued`
      // matches any row that is not POSTED, which includes a dead-lettered FAILED
      // one — and no drain ever reads FAILED rows, so every period-based remedy
      // below is powerless against it. sales.ts:assertCommissionEntriesPosted has
      // branched on this for several rounds, with a comment warning against
      // exactly the instruction this function was still giving; payroll simply
      // was never brought in line.
      const outstanding = await commissionEntriesOutstandingStatus(ctx, orgId, sale);
      if (outstanding === "FAILED") {
        throw new ConvexError(
          "A ledger entry for a commission in this run has failed and needs to be retried before you can pay. Ask an administrator to retry it from Accounting → Setup."
        );
      }
      if (outstanding === "PENDING") {
        // Name the state rather than guessing at it. "Open the period" is the
        // wrong instruction when no period covers the sale at all — the entry is
        // then waiting on a month that has to be CREATED first, and an operator
        // told to open something that does not exist has no way forward. This is
        // the state a round-11 review reported as an inescapable deadlock; the
        // escape is real, it just was not being said.
        const saleMonth = new Date(sale.saleDate).toISOString().slice(0, 7);
        // Three different states, three different remedies. `checkPostingAllowed`
        // reports "no period" and "period exists but is FUTURE" identically as
        // waiting:true, and telling someone to CREATE a period that already
        // exists is its own dead end — they get "Period X already exists" and
        // are no better off. So the period is looked up directly.
        const period = await ctx.db
          .query("accountingPeriods")
          .withIndex("by_org_startDate", (q) => q.eq("orgId", orgId))
          .filter((q) =>
            q.and(
              q.lte(q.field("startDate"), sale.saleDate),
              q.gte(q.field("endDate"), sale.saleDate)
            )
          )
          .first();
        if (!period) {
          throw new ConvexError(
            `A commission in this run is dated ${saleMonth}, which no accounting period covers, so it cannot post. Create and open a period covering ${saleMonth}, then pay this run.`
          );
        }
        if (period.status === "CLOSED" || period.status === "LOCKED") {
          throw new ConvexError(
            `A commission in this run is dated ${saleMonth}, whose accounting period is ${period.status}, so it cannot post. Reopen that period, then pay this run.`
          );
        }
        if (period.status === "FUTURE") {
          throw new ConvexError(
            `A commission in this run is dated ${saleMonth}, whose accounting period has not been opened yet. Open it, then pay this run.`
          );
        }
        // The period is OPEN, so nothing about the calendar is blocking this —
        // the entry simply has not drained yet, or has dead-lettered. Sending
        // the user to open a period that is already open would be one more
        // instruction that changes nothing.
        throw new ConvexError(
          "A commission entry for this run hasn't posted to the ledger yet. If it does not clear shortly, ask an administrator to retry it from Accounting → Setup, then pay."
        );
      }
      // Payment debits the payable by the sale's amount while the GL carries
      // what the entries recognized. Normally identical, because every change
      // posts a matching delta — but not if the row was written outside those
      // paths. Paying across the gap drives Commission Payable negative.
      const recognized = await recognizedCommissionMinor(ctx, orgId, sale, item.currency);
      if (recognized === null) {
        // `safeAdjustmentSeq`, not `Number.isSafeInteger`. recognizedCommissionMinor
        // returns null for a counter that is negative or past the ceiling too, and
        // both of those ARE safe integers — so a raw-JSON `commissionAdjustmentSeq:
        // -3` sent accounting to reconcile a currency that was never the problem.
        // sales.ts:assertCommissionRecognitionMatches already uses the right test.
        throw new ConvexError(
          safeAdjustmentSeq(sale.commissionAdjustmentSeq) !== null
            ? "A commission on this run has a recognized total that cannot be read — either it was recognized in a different currency than the run pays, or a posted entry carries an unreadable amount. Have accounting reconcile it before paying."
            : "A commission on this run has an unreadable correction history. Have accounting review it before paying."
        );
      }
      if (recognized !== toMinorUnits(sale.commissionAmount, item.currency)) {
        throw new ConvexError(
          "A commission on this run does not match what the ledger recognized for it, so the run cannot be paid. Have accounting review it."
        );
      }
    }
  }
}

/**
 * Re-derives the commission actually payable for a payslip from CURRENT sale
 * state, not the draft snapshot: a sale paid by another period's run, cancelled,
 * or deleted since drafting is skipped, so a commission is never paid twice and
 * a dead sale never clears a payable that no longer exists.
 */
async function settleItemCommissions(
  ctx: MutationCtx,
  item: Doc<"payrollItems">
): Promise<{ commissionMinor: number; saleIdsToSettle: Id<"sales">[]; lineIdsToSettle: Id<"dealCommissionLines">[] }> {
  let commissionMinor = 0;
  const saleIdsToSettle: Id<"sales">[] = [];
  const lineIdsToSettle: Id<"dealCommissionLines">[] = [];
  for (const lineId of item.commissionLineIds ?? []) {
    const line = await ctx.db.get(lineId);
    if (!line || line.employeeId !== item.userId || !(await isDealLineOwed(ctx, item.orgId, line, item.currency))) continue;
    commissionMinor += line.amountMinor;
    lineIdsToSettle.push(lineId);
  }
  for (const saleId of item.commissionSaleIds) {
    const sale = await ctx.db.get(saleId);
    // The same shared rule the sweep uses. These two paths decide what is
    // accrued and what is paid, so an inline copy here is where a future change
    // to the rule would silently produce the disagreement the shared predicate
    // exists to prevent.
    if (!sale || !isCommissionOwed(sale)) continue;
    // SCRUM-693 D1: nor paid while it is being unwound. The live payable then
    // differs from the approved snapshot, so payRun's drift check sends the run
    // back for re-approval instead of silently dropping the line.
    if (await saleHasActiveDealUnwind(ctx, sale.orgId, sale._id)) continue;
    // SCRUM-968: nor paid while the balance sale's customer invoice is unsettled; same drift handling as an unwind.
    if (await commissionHeldForUnsettledBalance(ctx, sale)) continue;
    commissionMinor += toMinorUnits(sale.commissionAmount, item.currency);
    saleIdsToSettle.push(saleId);
  }
  return { commissionMinor, saleIdsToSettle, lineIdsToSettle };
}

/**
 * Read-only preview of what a payslip WOULD pay right now (same figures payItem
 * derives, without mutating): salary is the frozen accrued amount, commission is
 * re-derived from live sales, and the advance deduction is capped at gross. Used
 * by payRun's drift check to compare the live payable against the approved
 * snapshot before any money moves.
 */
async function computeCurrentPayable(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  item: Doc<"payrollItems">,
  openingReader: OpeningSettlementReader
): Promise<{ grossMinor: number; netMinor: number }> {
  const { commissionMinor } = await settleItemCommissions(ctx, item);
  const opening = await openingCommissionsForItem(ctx, { ...item, orgId }, openingReader);
  const grossMinor = item.baseSalaryMinor + commissionMinor + opening.minor;
  const advanceDeductionMinor = Math.min(
    await outstandingAdvanceMinor(ctx, orgId, item.userId, item.currency),
    grossMinor
  );
  return { grossMinor, netMinor: grossMinor - advanceDeductionMinor };
}

/**
 * Recovers outstanding advances oldest-first, up to `cap`, from CURRENT advance
 * balances (one may have been repaid or soft-deleted since drafting). Returns
 * the amount ACTUALLY recovered so the GL credit to Employee Advances can never
 * exceed reality.
 */
async function recoverItemAdvances(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  userId: Id<"users">,
  currency: string,
  cap: number,
  itemId: Id<"payrollItems">,
  actorId: Id<"users">,
  now: number
): Promise<number> {
  let toRecover = Math.min(await outstandingAdvanceMinor(ctx, orgId, userId, currency), cap);
  if (toRecover <= 0) return 0;
  const advances = (
    await ctx.db
      .query("employeeAdvances")
      .withIndex("by_org_user", (q) => q.eq("orgId", orgId).eq("userId", userId))
      .filter((q) => q.and(q.eq(q.field("status"), "OUTSTANDING"), q.neq(q.field("isDeleted"), true)))
      .collect()
  ).sort((a, b) => a.date - b.date);
  let recovered = 0;
  for (const adv of advances) {
    if (toRecover <= 0) break;
    const remaining = adv.amountMinor - adv.recoveredMinor;
    const take = Math.min(remaining, toRecover);
    const newRecovered = adv.recoveredMinor + take;
    await ctx.db.patch(adv._id, {
      recoveredMinor: newRecovered,
      status: newRecovered >= adv.amountMinor ? "RECOVERED" : "OUTSTANDING",
      updatedAt: now,
    });
    // Allocation audit row (the GL credit itself rides on the single PAYROLL_PAID
    // event, so this posts no separate accounting event).
    await ctx.db.insert("employeeAdvanceRecoveries", {
      orgId,
      advanceId: adv._id,
      userId,
      amountMinor: take,
      currency,
      source: "PAYROLL",
      payrollItemId: itemId,
      recoveredAt: now,
      recoveredBy: actorId,
    });
    recovered += take;
    toRecover -= take;
  }
  return recovered;
}

/**
 * Pays one payslip: settles its still-valid commissions, recovers advances,
 * posts the GL payment (skipping an all-zero payslip), marks the commissions
 * paid, and rewrites the item to what was ACTUALLY paid. Returns the paid gross
 * and net for the run totals.
 */
async function payItem(
  ctx: MutationCtx,
  payment: Readonly<{
    orgId: Id<"organizations">;
    item: Doc<"payrollItems">;
    method: PaymentMethod;
    bankAccountId: Id<"bankAccounts"> | undefined;
    actorId: Id<"users">;
    now: number;
    openingReader: OpeningSettlementReader;
  }>,
): Promise<{ grossMinor: number; netMinor: number }> {
  const { orgId, item, method, bankAccountId, actorId, now, openingReader } = payment;
  const { commissionMinor, saleIdsToSettle, lineIdsToSettle } = await settleItemCommissions(ctx, item);
  const opening = await openingCommissionsForItem(ctx, { ...item, orgId }, openingReader);
  const salaryMinor = item.baseSalaryMinor;
  const grossMinor = salaryMinor + commissionMinor + opening.minor;
  const advanceRecoveredMinor = await recoverItemAdvances(
    ctx,
    orgId,
    item.userId,
    item.currency,
    grossMinor,
    item._id,
    actorId,
    now,
  );
  const netMinor = grossMinor - advanceRecoveredMinor;

  // Nothing left to pay (e.g. the only commission was settled by another run and
  // there's no salary) → skip the GL post (an all-zero entry) but still zero the
  // item below so reports don't show a phantom.
  for (const settlement of opening.settlements) {
    await ctx.db.patch(settlement.liabilityId, {
      paidMinor: settlement.amountMinor,
      paidAt: now,
      paidBy: actorId,
      paidPayrollItemId: item._id,
    });
  }
  if (grossMinor > 0) {
    await hookPayrollPaid(
      ctx,
      {
        orgId,
        itemId: item._id,
        userId: item.userId,
        salaryMinor,
        commissionMinor,
        ...(opening.settlements.length ? { openingCommissionSettlements: opening.settlements } : {}),
        advanceRecoveredMinor,
        netMinor,
        currency: item.currency,
        paymentMethod: method,
        bankAccountId,
        actorId,
        occurredAt: now,
      },
      openingReader,
    );
  }

  for (const saleId of saleIdsToSettle) {
    await ctx.db.patch(saleId, {
      commissionPaidAt: now,
      commissionPaidBy: actorId,
      commissionPaymentMethod: method,
      commissionBankAccountId: bankAccountId,
    });
  }

  for (const lineId of lineIdsToSettle) {
    await ctx.db.patch(lineId, { paidAt: now, paidBy: actorId, payrollItemId: item._id });
  }

  await ctx.db.patch(item._id, {
    commissionMinor,
    ...(item.openingCommissionLiabilityIds !== undefined
      ? {
          openingCommissionMinor: opening.minor,
          openingCommissionLiabilityIds: opening.settlements.map((row) => row.liabilityId),
        }
      : {}),
    advanceDeductionMinor: advanceRecoveredMinor,
    grossMinor,
    netMinor,
    commissionSaleIds: saleIdsToSettle,
    commissionLineIds: lineIdsToSettle,
  });
  return { grossMinor, netMinor };
}

/**
 * Builds a DRAFT payroll run for a period: one payslip item per active employee
 * who has a salary and/or unpaid commissions. Advances are deducted up to gross.
 * Nothing posts to the GL yet — that happens on approve (accrue) and pay.
 */
export const createRun = mutation({
  args: {
    orgId: v.id("organizations"),
    periodYear: v.number(),
    periodMonth: v.number(),
  },
  handler: async (ctx, args) => {
    try {
      const { user } = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_PAYROLL]);
      // Integer + range validation: NaN/fractional values slip past a bare
      // `< 1 || > 12` (NaN comparisons are false) and would then poison
      // Date.UTC below and persist a run under a different period than it
      // computed its cutoff for.
      if (!Number.isInteger(args.periodMonth) || args.periodMonth < 1 || args.periodMonth > 12) {
        throw new ConvexError("Month must be a whole number between 1 and 12.");
      }
      if (!Number.isInteger(args.periodYear) || args.periodYear < 2000 || args.periodYear > 2200) {
        throw new ConvexError("Year must be a valid whole number.");
      }
      // Reject a period that lies entirely in the future: salary is earned by
      // working the month, so a run cannot be drafted before the month has begun
      // (there is no advance-payroll workflow). The current, in-progress month is
      // allowed (dealerships commonly run payroll before month-end).
      if (Date.UTC(args.periodYear, args.periodMonth - 1, 1) > Date.now()) {
        throw new ConvexError("Cannot create a payroll run for a future period.");
      }

      const clash = await ctx.db
        .query("payrollRuns")
        .withIndex("by_org_period", (q) =>
          q.eq("orgId", args.orgId).eq("periodYear", args.periodYear).eq("periodMonth", args.periodMonth)
        )
        .filter((q) => q.neq(q.field("status"), "CANCELLED"))
        .first();
      if (clash) {
        throw new ConvexError("A payroll run already exists for this period.");
      }

      const currency = await getOrgCurrency(ctx, args.orgId);
      const now = Date.now();
      // Last millisecond of the payroll month (UTC): both the salary cutoff and
      // the accrual accounting date, so a retroactive run recognizes its expense
      // in the period worked, not the month it happens to be approved in.
      const periodEndMs = Date.UTC(args.periodYear, args.periodMonth, 1) - 1;

      // Only members with a still-active membership are on payroll — a deleted
      // or offboarding membership must NOT keep drawing salary. A former
      // employee's final settlement for a period they worked is a separate
      // manual adjustment, not an automatic monthly sweep.
      const activeMemberIds = new Set(
        (
          await ctx.db
            .query("memberships")
            .withIndex("by_org", (q) => q.eq("orgId", args.orgId))
            .collect()
        )
          .filter((m) => !m.offboardingStatus)
          .map((m) => m.userId)
      );

      const salaryByUser = await resolveSalariesForPeriod(ctx, args.orgId, periodEndMs, currency, activeMemberIds);
      const commissionByUser = await collectUnpaidCommissions(ctx, args.orgId, currency, activeMemberIds, periodEndMs);

      const lineCommissionByUser = await collectUnpaidCommissionLines(
        ctx, args.orgId, currency, activeMemberIds, periodEndMs
      );

      const openingByUser = await collectOpeningCommissions(ctx, args.orgId, currency, activeMemberIds, periodEndMs);
      const userIds = new Set<string>([
        ...openingByUser.keys(),
        ...salaryByUser.keys(),
        ...commissionByUser.keys(),
        ...lineCommissionByUser.keys(),
      ]);

      // Build every payslip BEFORE inserting the run, so an empty period (no
      // salaries, no commissions) is rejected instead of leaving a zero-item
      // draft that blocks the period until someone cancels it.
      let totalGross = 0;
      let totalNet = 0;
      const itemPayloads: {
        userId: Id<"users">;
        baseSalaryMinor: number;
        commissionMinor: number;
        advanceDeductionMinor: number;
        grossMinor: number;
        netMinor: number;
        commissionSaleIds: Id<"sales">[];
        commissionLineIds: Id<"dealCommissionLines">[];
        openingCommissionMinor: number;
        openingCommissionLiabilityIds: Id<"openingCommissionLiabilities">[];
      }[] = [];
      for (const uid of userIds) {
        const userId = uid as Id<"users">;
        const baseSalaryMinor = salaryByUser.get(uid) ?? 0;
        const commission = commissionByUser.get(uid) ?? { minor: 0, saleIds: [] };
        const lineCommission = lineCommissionByUser.get(uid) ?? { minor: 0, lineIds: [] };
        const commissionTotalMinor = commission.minor + lineCommission.minor;
        const opening = openingByUser.get(uid) ?? { minor: 0, liabilityIds: [] };
        const grossMinor = baseSalaryMinor + commissionTotalMinor + opening.minor;
        if (grossMinor <= 0) continue;

        const outstanding = await outstandingAdvanceMinor(ctx, args.orgId, userId, currency);
        const advanceDeductionMinor = Math.min(outstanding, grossMinor);
        const netMinor = grossMinor - advanceDeductionMinor;
        itemPayloads.push({
          userId,
          baseSalaryMinor,
          commissionMinor: commissionTotalMinor,
          advanceDeductionMinor,
          grossMinor,
          netMinor,
          commissionSaleIds: commission.saleIds,
          commissionLineIds: lineCommission.lineIds,
          openingCommissionMinor: opening.minor,
          openingCommissionLiabilityIds: opening.liabilityIds,
        });
        totalGross += grossMinor;
        totalNet += netMinor;
      }
      if (itemPayloads.length === 0) {
        throw new ConvexError(
          "Nothing to pay for this period: no member has a salary or an unpaid commission."
        );
      }

      const runId = await ctx.db.insert("payrollRuns", {
        orgId: args.orgId,
        periodYear: args.periodYear,
        periodMonth: args.periodMonth,
        currency,
        status: "DRAFT",
        totalGrossMinor: totalGross,
        totalNetMinor: totalNet,
        accountingDate: periodEndMs,
        createdBy: user._id,
        createdAt: now,
        updatedAt: now,
      });
      for (const p of itemPayloads) {
        await ctx.db.insert("payrollItems", {
          orgId: args.orgId,
          runId,
          userId: p.userId,
          baseSalaryMinor: p.baseSalaryMinor,
          commissionMinor: p.commissionMinor,
          otherEarningsMinor: 0,
          advanceDeductionMinor: p.advanceDeductionMinor,
          otherDeductionMinor: 0,
          grossMinor: p.grossMinor,
          netMinor: p.netMinor,
          currency,
          commissionSaleIds: p.commissionSaleIds,
          commissionLineIds: p.commissionLineIds,
          ...(p.openingCommissionLiabilityIds.length ? { openingCommissionMinor: p.openingCommissionMinor, openingCommissionLiabilityIds: p.openingCommissionLiabilityIds } : {}),
          createdAt: now,
        });
      }
      return runId;
    } catch (error) {
      if (error instanceof ConvexError) throw error;
      console.error("payroll.createRun failed", error);
      throw new ConvexError("An unexpected error occurred. Please try again later.");
    }
  },
});

/**
 * Cancels a DRAFT run. Only drafts: nothing has posted to the GL yet, so
 * cancellation is purely operational and frees the period for a fresh run
 * (the createRun clash check ignores CANCELLED runs). Reversing an APPROVED
 * or PAID run requires offsetting journal entries and is deliberately NOT
 * offered here — that's a manual accounting correction until a dedicated
 * reversal flow ships.
 */
export const cancelRun = mutation({
  args: { orgId: v.id("organizations"), runId: v.id("payrollRuns") },
  handler: async (ctx, args) => {
    try {
      const { user } = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_PAYROLL]);
      const run = await ctx.db.get(args.runId);
      if (!run || run.orgId !== args.orgId) throw new ConvexError("Payroll run not found.");
      if (run.status !== "DRAFT") {
        throw new ConvexError(
          "Only a draft payroll run can be cancelled. Approved or paid runs need an accounting reversal."
        );
      }
      const now = Date.now();
      await ctx.db.patch(args.runId, {
        status: "CANCELLED",
        cancelledBy: user._id,
        cancelledAt: now,
        updatedAt: now,
      });
    } catch (error) {
      if (error instanceof ConvexError) throw error;
      console.error("payroll.cancelRun failed", error);
      throw new ConvexError("An unexpected error occurred. Please try again later.");
    }
  },
});

/**
 * Approves a DRAFT run: accrues each payslip's salary (Dr Salaries Expense /
 * Cr Salaries Payable) and ensures each consumed commission is accrued (Dr
 * Commission Expense / Cr Commission Payable — idempotent for AUTO, first-time
 * for MANUAL), so the payable exists before the payment clears it.
 */
export const approveRun = mutation({
  args: { orgId: v.id("organizations"), runId: v.id("payrollRuns") },
  handler: async (ctx, args) => {
    try {
      const authCtx = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_PAYROLL]);
      const { user } = authCtx;
      const run = await ctx.db.get(args.runId);
      if (!run || run.orgId !== args.orgId) throw new ConvexError("Payroll run not found.");
      // A DRAFT is approved for the first time; a NEEDS_REAPPROVAL run (payment
      // found its payable drifted from the approved figures) is re-approved.
      const isReapproval = run.status === "NEEDS_REAPPROVAL";
      if (run.status !== "DRAFT" && !isReapproval) {
        throw new ConvexError("Only a draft or re-approval-pending payroll run can be approved.");
      }

      const now = Date.now();
      // Recognize the accrual in the period worked, not the approval month.
      const accrualDate = run.accountingDate ?? now;
      const items = await ctx.db
        .query("payrollItems")
        .withIndex("by_run", (q) => q.eq("runId", args.runId))
        .collect();

      // Separation of duties: a non-owner cannot approve a run that pays them.
      for (const item of items) assertNotSelfBeneficiary(authCtx, item.userId, "approve a payroll run that pays you");

      // A draft is NOT a frozen authorization. Revalidate membership and
      // re-derive salary from live compensation at approval time:
      //  - an employee offboarded/removed after drafting must not be accrued or
      //    paid (their period settlement is a separate manual adjustment), and
      //  - a salary corrected (up, down, or to zero) between draft and approval
      //    must be the amount that actually accrues and is approved — the draft's
      //    baseSalaryMinor snapshot is not trusted.
      const activeMemberIds = new Set(
        (
          await ctx.db
            .query("memberships")
            .withIndex("by_org", (q) => q.eq("orgId", args.orgId))
            .collect()
        )
          .filter((m) => !m.offboardingStatus)
          .map((m) => m.userId)
      );
      for (const item of items) {
        if (!activeMemberIds.has(item.userId)) {
          throw new ConvexError(
            "An employee on this draft is no longer an active member. Cancel this draft and create a fresh run for the period."
          );
        }
      }
      const salaryByUser = await resolveSalariesForPeriod(
        ctx,
        args.orgId,
        accrualDate,
        run.currency,
        activeMemberIds
      );

      // Approval RE-DERIVES each item from live state and freezes it, so the
      // amount accrued to the GL, the amount stored on the payslip, and the
      // approved run total can never disagree — e.g. a MANUAL commission edited
      // between draft and approval accrues, and is approved, at its live value.
      const openingReader = createOpeningSettlementReader(ctx, args.orgId);
      const openingByItem = new Map<Id<"payrollItems">, Awaited<ReturnType<typeof openingCommissionsForItem>>>();
      // Validate every opening source before the first salary/commission accrual or item write.
      for (const item of items) {
        if (item.orgId !== args.orgId) throw new ConvexError("Payroll item is unavailable in this organization.");
        openingByItem.set(item._id, await openingCommissionsForItem(ctx, item, openingReader));
      }
      let approvedGross = 0;
      let approvedNet = 0;
      // Sales dropped from this run because their commission cannot be
      // recognized yet. Reported back rather than only logged: approval silently
      // paying less than the draft showed is exactly the kind of change an
      // approver must be told about.
      const skippedCommissionSaleIds: Id<"sales">[] = [];
      for (const item of items) {
        // On re-approval the salary was already accrued at the first approval —
        // keep that frozen amount (its accrual key is idempotent, so re-resolving
        // a since-changed salary here could not update the posted accrual and
        // would desync the payable). Only a first DRAFT approval resolves salary.
        const baseSalaryMinor = isReapproval ? item.baseSalaryMinor : (salaryByUser.get(item.userId) ?? 0);
        if (baseSalaryMinor > 0) {
          await hookPayrollAccrued(ctx, {
            orgId: args.orgId,
            itemId: item._id,
            runId: args.runId,
            userId: item.userId,
            amountMinor: baseSalaryMinor,
            currency: item.currency,
            actorId: user._id,
            occurredAt: accrualDate,
          });
        }
        let commissionMinor = 0;
        const liveSaleIds: Id<"sales">[] = [];
        for (const saleId of item.commissionSaleIds) {
          const sale = await ctx.db.get(saleId);
          // A sale can leave the payable population between draft and approval:
          // cancelled/voided sales get their accrual REVERSED by the void hook,
          // so accruing (or later paying) them here would corrupt the payable.
          // Same shared rule as the sweep and the settlement path.
          if (!sale || !isCommissionOwed(sale)) continue;
          // SCRUM-968: a balance sale whose customer invoice is no longer settled is dropped, not accrued or paid here.
          if (await commissionHeldForUnsettledBalance(ctx, sale)) continue;
          // The last accrual path that dated itself independently. For a sale
          // that already accrued this is a no-op on the shared key — but for a
          // BACKLOG sale that never did, this creates the first accrual, and
          // dating it at the payroll period rather than the sale defeats the
          // whole point of earned-time recognition for exactly the population
          // the backfill exists to fix. Whichever runs first wins the key, so
          // approval racing the backfill decided the date.
          // A backlog sale that never accrued, whose own period is CLOSED or
          // LOCKED, cannot be recognized at all: the entry below would queue,
          // burn every retry and dead-letter into a row that blocks payment and
          // every future close. So it is skipped, exactly like the cancelled
          // sale above — dropped from commissionMinor and liveSaleIds, so this
          // run neither accrues nor pays it.
          //
          // Skipped, NOT refused. Throwing here aborts approveRun for every
          // payslip in the run, and the sweep that builds a run
          // (collectUnpaidCommissions) filters on isCommissionOwed, active
          // membership and saleDate only — it has no period filter — so the same
          // stranded sale returns in every future draft. Cancelling the draft
          // does not break that loop. One sale in a LOCKED period, which cannot
          // be reopened, would have held the whole organization's salaries
          // hostage with no in-product way out.
          //
          // The commission is not lost or hidden: the sale still reads as owed
          // on the commissions page, and the recognition-divergence control
          // counts it under unrecognizedCount at every period close.
          //
          // Already-accrued sales are unaffected — the hook is a no-op for them,
          // and so is this check.
          const strandedReason = await commissionAccrualStrandedReason(
            ctx,
            args.orgId,
            saleId,
            sale.saleDate
          );
          if (strandedReason !== null) {
            console.warn(
              `[payroll] org ${args.orgId}: skipping sale ${saleId} — ${strandedReason}`
            );
            skippedCommissionSaleIds.push(saleId);
            continue;
          }
          await hookCommissionAccrued(ctx, {
            orgId: args.orgId,
            saleId,
            salespersonId: sale.salespersonId,
            amountMinor: toMinorUnits(sale.commissionAmount, item.currency),
            currency: item.currency,
            actorId: user._id,
            occurredAt: await commissionAccountingDate(ctx, args.orgId, saleId, sale.saleDate),
          });
          commissionMinor += toMinorUnits(sale.commissionAmount, item.currency);
          liveSaleIds.push(saleId);
        }

        // Extra deal commission lines were accrued when they were registered;
        // approval only keeps the ones that are still owed.
        const liveLineIds: Id<"dealCommissionLines">[] = [];
        for (const lineId of item.commissionLineIds ?? []) {
          const line = await ctx.db.get(lineId);
          if (!line || line.employeeId !== item.userId || !(await isDealLineOwed(ctx, args.orgId, line, item.currency))) continue;
          commissionMinor += line.amountMinor;
          liveLineIds.push(lineId);
        }

        const opening = openingByItem.get(item._id);
        if (!opening) throw new ConvexError("Opening commission approval proof is unavailable.");
        const grossMinor = baseSalaryMinor + commissionMinor + opening.minor;
        const advanceDeductionMinor = Math.min(
          await outstandingAdvanceMinor(ctx, args.orgId, item.userId, item.currency),
          grossMinor
        );
        const netMinor = grossMinor - advanceDeductionMinor;
        await ctx.db.patch(item._id, {
          baseSalaryMinor,
          commissionMinor,
          commissionSaleIds: liveSaleIds,
          commissionLineIds: liveLineIds,
          ...(item.openingCommissionLiabilityIds !== undefined ? { openingCommissionMinor: opening.minor, openingCommissionLiabilityIds: opening.settlements.map(row => row.liabilityId) } : {}),
          advanceDeductionMinor,
          grossMinor,
          netMinor,
          // Immutable authorization snapshot (payment overwrites grossMinor/
          // netMinor with the paid figures; these stay put for the drift check).
          approvedGrossMinor: grossMinor,
          approvedNetMinor: netMinor,
        });
        approvedGross += grossMinor;
        approvedNet += netMinor;
      }

      // Reject a meaningless zero-value FIRST approval — nothing to pay, so the
      // user should cancel and rebuild (a DRAFT is still cancellable, so this is
      // not a dead end). A re-approval is allowed to settle to zero (its accruals
      // already posted and it can no longer be cancelled), and payment safely
      // skips the all-zero journal.
      if (!isReapproval && approvedGross <= 0) {
        // "Cancel and rebuild" is only honest advice when rebuilding could
        // produce a different draft. If the run came to zero because every
        // commission in it was skipped, the sweep will select those same sales
        // again and the next draft is identical — so the instruction has to name
        // the actual blocker instead of sending the user round a closed loop.
        throw new ConvexError(
          skippedCommissionSaleIds.length > 0
            ? `Nothing to approve: the only pay in this run is ${skippedCommissionSaleIds.length} commission(s) whose accounting period is closed or locked, so they cannot be recognized. Reopen that period (a locked one needs the break-glass process) — rebuilding this run will produce the same draft.`
            : "Nothing to approve: no payslip has a positive gross. Cancel this draft and create a fresh run."
        );
      }

      await ctx.db.patch(args.runId, {
        status: "APPROVED",
        approvedBy: user._id,
        approvedAt: now,
        // Freeze the re-derived totals: approved == accrued == item snapshots.
        totalGrossMinor: approvedGross,
        totalNetMinor: approvedNet,
        approvedGrossMinor: approvedGross,
        approvedNetMinor: approvedNet,
        reapprovalReason: undefined,
        updatedAt: now,
      });

      // The caller is told what was left out, so a run that approves for less
      // than the draft displayed does not do so silently.
      return { skippedCommissionSaleIds };
    } catch (error) {
      if (error instanceof ConvexError) throw error;
      console.error("payroll.approveRun failed", error);
      throw new ConvexError("An unexpected error occurred. Please try again later.");
    }
  },
});

/**
 * Pays an APPROVED run: for each payslip, recovers advances (oldest first),
 * posts the payslip payment (clears salary + commission payables, credits
 * Employee Advances, pays net cash), and marks the consumed commissions paid.
 * The commission payable is cleared by the payroll payment itself, so
 * hookCommissionPaid is NOT called (that would double-clear it).
 */
export const payRun = mutation({
  args: {
    orgId: v.id("organizations"),
    runId: v.id("payrollRuns"),
    method: v.optional(paymentMethodValidator),
    bankAccountId: v.optional(v.id("bankAccounts")),
  },
  handler: async (ctx, args) => {
    try {
      const authCtx = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_PAYROLL]);
      const { user } = authCtx;
      const run = await requireOwnedRow(ctx, args.orgId, "payrollRuns", args.runId, "Payroll run not found.");
      if (run.status !== "APPROVED") throw new ConvexError("Only an approved payroll run can be paid.");

      const openingReader = createOpeningSettlementReader(ctx, args.orgId);
      const now = Date.now();
      const method = normalizePaymentMethod(args.method);
      const items = await ctx.db
        .query("payrollItems")
        .withIndex("by_run", (q) => q.eq("runId", args.runId))
        .collect();

      // Separation of duties: a non-owner cannot pay a run that pays them.
      for (const item of items) assertNotSelfBeneficiary(authCtx, item.userId, "pay a payroll run that pays you");

      // Reapproval-on-drift: payment recomputes each payslip from live state to
      // avoid double-paying, but that means the cash actually paid could differ
      // from what was approved (a new advance issued, a commission paid/cancelled
      // elsewhere, an advance repaid directly). Paying a different amount than was
      // authorized is a control failure, so if any payslip's live payable differs
      // from its immutable approved snapshot, send the run back for re-approval
      // instead of paying. Returning (not throwing) so the transition persists.
      let drifted = false;
      for (const item of items) {
        const cur = await computeCurrentPayable(ctx, args.orgId, item, openingReader);
        const approvedGross = item.approvedGrossMinor ?? item.grossMinor;
        const approvedNet = item.approvedNetMinor ?? item.netMinor;
        if (cur.grossMinor !== approvedGross || cur.netMinor !== approvedNet) {
          drifted = true;
          break;
        }
      }
      if (drifted) {
        await ctx.db.patch(args.runId, {
          status: "NEEDS_REAPPROVAL",
          reapprovalReason:
            "A payslip's pay changed after approval (a commission or advance moved). Re-approve to authorize the current amounts before paying.",
          updatedAt: now,
        });
        return { status: "NEEDS_REAPPROVAL" as const };
      }

      if (method !== "CASH") {
        await requireActiveBankInCurrency(ctx, {
          orgId: args.orgId, bankAccountId: args.bankAccountId, currency: run.currency,
          missingMessage: "Select the physical bank account used to pay this payroll run.",
          currencySubject: "payroll payment", errorCode: AppErrorCode.PAYROLL_BANK_INVALID,
        });
      } else if (args.bankAccountId) {
        throwAppError(AppErrorCode.PAYROLL_BANK_NOT_APPLICABLE, "A cash payroll run cannot name a bank account.");
      }

      // Accrual-before-payment: if the payment itself will hit the ledger now,
      // every prerequisite accrual must already be POSTED — otherwise the
      // payment debits a payable that is still queued (e.g. the accrual is dated
      // to a closed period), driving Salaries/Commission Payable negative until
      // the old period is opened. When the payment would itself queue (no open
      // period now), it drains after the accrual, so no guard is needed.
      // ...but "would itself queue" is only harmless when NO period covers today
      // yet: that entry waits, burns no attempts, and posts when the month opens.
      // A CLOSED or LOCKED current period is the opposite — the payment burns
      // every retry and dead-letters, leaving the run marked PAID with the
      // payable never cleared and a FAILED row blocking every future close.
      // Refuse before anything is written rather than pay into a ledger that can
      // never record it.
      const todayCheck = await checkPostingAllowed(ctx, args.orgId, now);
      if (!todayCheck.ok && !todayCheck.waiting) {
        // CLOSED and LOCKED both land here and need different actions: a
        // locked period cannot be reopened through the normal mutation at all
        // (accountingPeriods.reopen refuses it). Listing both remedies and
        // leaving the operator to work out which applies is only half the fix —
        // checkPostingAllowed does not report the status, so read the period.
        const todayPeriod = await ctx.db
          .query("accountingPeriods")
          .withIndex("by_org_startDate", (q) => q.eq("orgId", args.orgId))
          .filter((q) =>
            q.and(q.lte(q.field("startDate"), now), q.gte(q.field("endDate"), now))
          )
          .first();
        throw new ConvexError(
          todayPeriod?.status === "LOCKED"
            ? "Today's accounting period is LOCKED, so this payroll payment could never post. A locked period cannot be reopened normally — use the authorized break-glass process before paying this run."
            : "Today's accounting period is CLOSED, so this payroll payment could never post. Reopen it before paying this run."
        );
      }
      const postableNow = await isPostableNow(ctx, args.orgId, now);
      if (postableNow) {
        await assertAccrualsPosted(ctx, args.orgId, items);
      }
      await assertAdvanceIssuancesPosted(ctx, args.orgId, items, postableNow, now);

      let paidGrossMinor = 0;
      let paidNetMinor = 0;
      for (const item of items) {
        const paid = await payItem(ctx, { orgId: args.orgId, item, method, bankAccountId: args.bankAccountId, actorId: user._id, now, openingReader });
        paidGrossMinor += paid.grossMinor;
        paidNetMinor += paid.netMinor;
      }

      await ctx.db.patch(args.runId, {
        status: "PAID",
        paidBy: user._id,
        paidAt: now,
        paidMethod: method,
        paidBankAccountId: args.bankAccountId,
        totalGrossMinor: paidGrossMinor,
        totalNetMinor: paidNetMinor,
        updatedAt: now,
      });
      return { status: "PAID" as const };
    } catch (error) {
      if (error instanceof ConvexError) throw error;
      console.error("payroll.payRun failed", error);
      throw new ConvexError("An unexpected error occurred. Please try again later.");
    }
  },
});

/** Lists payroll runs (newest first) with their item counts. */
export const listRuns = query({
  args: { orgId: v.id("organizations") },
  handler: async (ctx, args) => {
    await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.VIEW_PAYROLL]);
    const runs = await ctx.db
      .query("payrollRuns")
      .withIndex("by_org", (q) => q.eq("orgId", args.orgId))
      .order("desc")
      .collect();
    return runs.map((r) => ({
      ...r,
      totalGross: fromMinorUnits(r.totalGrossMinor, r.currency),
      totalNet: fromMinorUnits(r.totalNetMinor, r.currency),
    }));
  },
});

/** Lists the payslip items of one run (amounts in major units). */
export const listRunItems = query({
  args: { orgId: v.id("organizations"), runId: v.id("payrollRuns") },
  handler: async (ctx, args) => {
    await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.VIEW_PAYROLL]);
    const run = await ctx.db.get(args.runId);
    if (!run || run.orgId !== args.orgId) throw new ConvexError("Payroll run not found.");
    const items = await ctx.db
      .query("payrollItems")
      .withIndex("by_run", (q) => q.eq("runId", args.runId))
      .collect();
    return await Promise.all(
      items.map(async (i) => {
        const u = await ctx.db.get(i.userId);
        return {
          ...i,
          userName: u?.name ?? u?.email ?? "Unknown",
          baseSalary: fromMinorUnits(i.baseSalaryMinor, i.currency),
          commission: fromMinorUnits(i.commissionMinor + (i.openingCommissionMinor ?? 0), i.currency),
          openingCommission: fromMinorUnits(i.openingCommissionMinor ?? 0, i.currency),
          advanceDeduction: fromMinorUnits(i.advanceDeductionMinor, i.currency),
          gross: fromMinorUnits(i.grossMinor, i.currency),
          net: fromMinorUnits(i.netMinor, i.currency),
        };
      })
    );
  },
});
