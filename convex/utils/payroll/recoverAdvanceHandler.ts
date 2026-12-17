import { ConvexError } from "convex/values";
import type { Id } from "../../_generated/dataModel";
import type { MutationCtx } from "../../_generated/server";
import { requireOwnedRow, requireTenantAuth } from "../tenancy";
import { PERMISSIONS } from "../permissions";
import { assertFiniteNumber, toMinorUnits } from "../money";
import { assertValidAccountingDate } from "../accountingDate";
import { SCRUM1083_CLOSE_INSTANT } from "../scrum1083CloseEntryPayload";
import { normalizePaymentMethod, type PaymentMethod } from "../paymentMethods";
import { runWithIdempotency } from "../idempotency";
import { AppErrorCode, throwAppError } from "../errors";
import { requireActiveBankInCurrency } from "../bankAccountGuards";
import { openingAdvanceBasis } from "../openingAdvanceBasis";
import { hookEmployeeAdvanceRecovered, isPostableNow } from "../../accounting/workflowHooks";
import { assertAdvanceIssuancePosted } from "./advanceBalances";
import { assertNotSelfBeneficiary } from "./selfBeneficiary";

export async function recoverAdvanceHandler(
  ctx: MutationCtx,
  args: {
    orgId: Id<"organizations">;
    advanceId: Id<"employeeAdvances">;
    date?: number;
    method?: PaymentMethod;
    bankAccountId?: Id<"bankAccounts">;
    amount?: number;
    idempotencyKey: string;
  }
) {
  try {
    const authCtx = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_PAYROLL]);
    const { user } = authCtx;
    const now = Date.now();
    if (args.date !== undefined) {
      assertValidAccountingDate(args.date, "Repayment date");
      if (args.date > now) {
        throw new ConvexError("Repayment date cannot be in the future.");
      }
      // The November 2026 close marks its own recoveries by recoveredAt === SCRUM1083_CLOSE_INSTANT
      // (scrum1083CloseOccurrence.ts), so an ordinary repayment must never carry that exact instant.
      if (args.date === SCRUM1083_CLOSE_INSTANT) {
        throw new ConvexError("Choose a different time for this repayment date; this exact moment is reserved for the November 2026 close. Nothing has changed.");
      }
    }
    const recoveryDate = args.date ?? now;
    const advance = await requireOwnedRow(ctx, args.orgId, "employeeAdvances", args.advanceId, "Advance not found.");
    if (advance.isDeleted) {
      throw new ConvexError("Advance not found.");
    }
    // Separation of duties: a non-owner payroll admin must not clear the record
    // of their OWN debt — an independent actor has to record the repayment.
    assertNotSelfBeneficiary(authCtx, advance.userId, "record repayment of your own advance");
    // A repayment cannot be dated before the advance it repays: the GL would
    // credit Employee Advances on a date when nothing had been debited yet.
    // Checked only for an explicit date, so the no-date path stays unchanged.
    if (args.date !== undefined && args.date < advance.date) {
      throw new ConvexError("A repayment cannot be dated before its advance. Nothing has changed.");
    }
    const openingBasis = await openingAdvanceBasis(ctx, args.orgId, args.advanceId);
    if (openingBasis.kind === "INVALID") throw new ConvexError(openingBasis.reason);
    if (openingBasis.kind === "OPENING" && !(recoveryDate >= openingBasis.basisDate)) {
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
          ...(args.date !== undefined ? { date: args.date } : {}),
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

        // Don't credit Employee Advances before the issuance that debited it has
        // actually posted — otherwise the asset goes negative (issuance queued in
        // a closed period, recovery posts now). Only enforced when the recovery
        // would post now; if it too would queue, it drains after the issuance.
        if (openingBasis.kind === "ORDINARY" && await isPostableNow(ctx, args.orgId, recoveryDate)) {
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
          recoveredAt: recoveryDate,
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
          occurredAt: recoveryDate,
        });

        return recoveryId;
      }
    );
  } catch (error) {
    if (error instanceof ConvexError) throw error;
    console.error("payroll.recoverAdvance failed", error);
    throw new ConvexError("An unexpected error occurred. Please try again later.");
  }
}
