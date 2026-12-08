/**
 * SCRUM-1068 (ADR 2026-12-08) - taking a set-off back (D7), the unwind refusal (D8), the purge and reset registries
 * (D9), the version cap, the audit trail and the red-team self-attack: every one of these is a way the set-off could
 * silently leave the books and the sub-ledger disagreeing.
 *
 * Evidence boundary: convex-test only - repository behaviour, not the Convex runtime (no OCC) and not production data.
 */
import { describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import { dbSnapshot } from "../test-utils/dbSnapshot";
import { refusalDataOf } from "../test-utils/financedDealFixture";
import {
  FORWARD, G, RECEIPT, activeAllocationsOf, approveSetOff, approvedSetOffDeal, closeEveryPeriod, dueSetOffDeal, financeReceivableOf,
  forwardRowsOf, glNet, openEveryPeriod, paymentByKey, putFinanceCheque, receiveFromFinanceCompany, requestSetOff, voidForward,
} from "../test-utils/financeSetOffFixture";
import { deriveForwardState, forwardPostKey } from "./utils/financeCompanyForward";
import { setOffPaymentKey, setOffPaymentKeyPrefix } from "./utils/financeSetOffKeys";
import { RESET_TABLES } from "./utils/orgFinancialReset/resetTables";
import { PURGE_IMPACT_MAP } from "./utils/purgeImpactMap";
import { ownPayments } from "./utils/purgePaymentOwnership";
import { PurgeSet, TokenIndex, type Row } from "./utils/purgeSurvivors";

vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }), check: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

const MODULES = import.meta.glob("./**/*.ts");

const refusalCode = async (promise: Promise<unknown>) => (await refusalDataOf(promise))?.code ?? null;
const refused = (promise: Promise<unknown>) => promise.then(() => false, () => true);
const WRITES = [
  "financeCompanyForwards", "financeCompanyForwardSetOffRequests", "canonicalPayments", "paymentAllocations", "receivableDocuments",
  "accountingEvents", "journalEntries", "journalLines", "pendingAccountingEvents", "financialAuditLog", "financeApplications",
] as const;

const proofOf = (d: Awaited<ReturnType<typeof approvedSetOffDeal>>) =>
  d.s.t.run(async (ctx) => deriveForwardState(ctx, (await ctx.db.get(d.applicationId))!));

describe("SCRUM-1068 D7 - VOID of a set-off is one person, one transaction, and proven", () => {
  test("VOID reverses the journal and the allocation, the payment is VOIDED, and the books and sub-ledger agree again", async () => {
    const d = await approvedSetOffDeal("v1", MODULES);
    const onBooks = await glNet(d.s);
    expect(onBooks.ACCOUNTS_PAYABLE_FINANCE_COMPANIES ?? 0).toBe(0); // the sale's -F owed onward is cleared by the set-off
    expect(onBooks.ACCOUNTS_RECEIVABLE_FINANCE_COMPANIES).toBe(RECEIPT);

    await voidForward(d.s, d.applicationId, d.approved.forwardId, d.s.second.as); // a non-owner holding the door's permissions
    expect(await glNet(d.s)).toMatchObject({ ACCOUNTS_PAYABLE_FINANCE_COMPANIES: -FORWARD, ACCOUNTS_RECEIVABLE_FINANCE_COMPANIES: G });
    const receivable = (await financeReceivableOf(d.s, d.applicationId))!;
    expect(receivable.status).toBe("OPEN");
    expect(await activeAllocationsOf(d.s, receivable._id)).toHaveLength(0);
    expect((await paymentByKey(d.s, setOffPaymentKey(d.applicationId, 2)))?.status).toBe("VOIDED");
    const row = (await forwardRowsOf(d.s, d.applicationId)).find((r) => r.version === 2)!;
    expect(row).toMatchObject({ reversalKind: "VOID", reversalActorId: d.s.second.userId });
    expect(row.reversedAt).toBeDefined();
    const proof = await proofOf(d);
    expect(proof.state).toBe("DUE");
    expect(proof.versions.find((v) => v.version === 2)?.state).toBe("REVERSED");
    const audit = await d.s.t.run(async (ctx) =>
      (await ctx.db.query("financialAuditLog").collect()).filter((r) => r.actionType === "VOID_FINANCE_FORWARD_SET_OFF")
    );
    expect(audit).toHaveLength(1);
    expect(audit[0].actorId).toBe(d.s.second.userId);
    expect((await d.s.owner.as.query(api.accountingReports.subledgerReconciliation, { orgId: d.s.orgId })).isReconciled).toBe(true);
  });

  test("with no open period the reversal cannot be proven: VOID is refused and NOTHING changes, nothing is queued", async () => {
    const d = await approvedSetOffDeal("v2", MODULES);
    await closeEveryPeriod(d.s);
    const before = await dbSnapshot(d.s.t, [...WRITES, "accountingPeriods"]);
    expect(await refusalCode(voidForward(d.s, d.applicationId, d.approved.forwardId))).toBe("FORWARD_SET_OFF_REVERSAL_UNPROVEN");
    expect(await dbSnapshot(d.s.t, [...WRITES, "accountingPeriods"])).toEqual(before);
    // The books can then be corrected: reopen the period and the same VOID succeeds.
    await openEveryPeriod(d.s);
    await voidForward(d.s, d.applicationId, d.approved.forwardId);
    expect((await proofOf(d)).state).toBe("DUE");
  });

  test("VOID after the finance company's receipt is confirmed is refused and changes nothing", async () => {
    const d = await approvedSetOffDeal("v3", MODULES);
    await receiveFromFinanceCompany(d.s, d.applicationId, RECEIPT);
    const before = await dbSnapshot(d.s.t, WRITES);
    expect(await refused(voidForward(d.s, d.applicationId, d.approved.forwardId))).toBe(true);
    expect(await dbSnapshot(d.s.t, WRITES)).toEqual(before);
  });

  test("a VOID whose payment or allocation is not exactly the set-off's own is refused with the named code before any write", async () => {
    const d = await approvedSetOffDeal("v3b", MODULES);
    const key = setOffPaymentKey(d.applicationId, 2);
    const receivable = (await financeReceivableOf(d.s, d.applicationId))!;
    const [allocation] = await activeAllocationsOf(d.s, receivable._id);
    const before = await dbSnapshot(d.s.t, WRITES);
    // 1. the payment is not settled any more
    const payment = (await paymentByKey(d.s, key))!;
    await d.s.t.run((ctx) => ctx.db.patch(payment._id, { status: "VOIDED" }));
    const voided = await dbSnapshot(d.s.t, WRITES);
    expect(await refusalCode(voidForward(d.s, d.applicationId, d.approved.forwardId))).toBe("FORWARD_SET_OFF_REVERSAL_UNPROVEN");
    expect(await dbSnapshot(d.s.t, WRITES)).toEqual(voided);
    // 2. the payment is right but its allocation is already reversed
    await d.s.t.run(async (ctx) => {
      await ctx.db.patch(payment._id, { status: "SETTLED" });
      await ctx.db.patch(allocation._id, { status: "REVERSED" });
    });
    const reversed = await dbSnapshot(d.s.t, WRITES);
    expect(await refusalCode(voidForward(d.s, d.applicationId, d.approved.forwardId))).toBe("FORWARD_SET_OFF_REVERSAL_UNPROVEN");
    expect(await dbSnapshot(d.s.t, WRITES)).toEqual(reversed);
    expect(reversed).not.toEqual(before); // the tampering itself is what the two snapshots differ by
  });
  test("a set-off is never 'returned': refused through the report-returned door, the state unchanged", async () => {
    const d = await approvedSetOffDeal("v4", MODULES);
    const before = await dbSnapshot(d.s.t, WRITES);
    const door = d.s.owner.as.mutation(api.financeCompanyForward.reportFinanceCompanyForwardReturned, {
      orgId: d.s.orgId, applicationId: d.applicationId, forwardId: d.approved.forwardId, reason: "Returned", idempotencyKey: crypto.randomUUID(),
    });
    expect(await refusalCode(door)).toBe("FORWARD_SET_OFF_NOT_RETURNABLE");
    expect(await dbSnapshot(d.s.t, WRITES)).toEqual(before);
  });

  test("a set-off is never 'returned' by a deal unwind's forward step either", async () => {
    const d = await approvedSetOffDeal("v5", MODULES);
    const unwindId = await d.s.t.run(async (ctx) => {
      const app = (await ctx.db.get(d.applicationId))!;
      return await ctx.db.insert("dealUnwinds", {
        orgId: d.s.orgId, applicationId: d.applicationId, saleId: app.finalizedSaleId!, status: "ACTIVE", reason: "Fixture", startedBy: d.s.owner.userId,
        startedAt: Date.now(), remittanceVersion: 1, remittanceMinor: RECEIPT, remittanceMethod: "BANK_TRANSFER", forwardDueMinor: FORWARD,
        createdAt: Date.now(), updatedAt: Date.now(),
      });
    });
    const before = await dbSnapshot(d.s.t, WRITES);
    const step = d.s.owner.as.mutation(api.dealUnwind.recordDealUnwindForwardReturn, {
      orgId: d.s.orgId, unwindId, returnedAt: Date.now() - 1_000, reference: "FC-RET-1", idempotencyKey: crypto.randomUUID(),
    });
    expect(await refusalCode(step)).toBe("FORWARD_SET_OFF_NOT_RETURNABLE");
    expect(await dbSnapshot(d.s.t, WRITES)).toEqual(before);
  });

  test("VOID twice: the second is refused, and a replay of the first key returns the first result", async () => {
    const d = await approvedSetOffDeal("v6", MODULES);
    const key = crypto.randomUUID();
    const args = { orgId: d.s.orgId, applicationId: d.applicationId, forwardId: d.approved.forwardId, reason: "Set off in error.", idempotencyKey: key };
    const first = await d.s.owner.as.mutation(api.financeCompanyForward.reverseFinanceCompanyForward, args);
    const settled = await dbSnapshot(d.s.t, WRITES);
    expect(await d.s.owner.as.mutation(api.financeCompanyForward.reverseFinanceCompanyForward, args)).toEqual(first);
    expect(await refused(voidForward(d.s, d.applicationId, d.approved.forwardId))).toBe(true);
    expect(await dbSnapshot(d.s.t, WRITES)).toEqual(settled);
  });

  test("the version-1 CASH forward still reverses exactly as before (the cash path is not a set-off)", async () => {
    const d = await dueSetOffDeal("v7", MODULES);
    const [cash] = await forwardRowsOf(d.s, d.applicationId);
    expect(cash).toMatchObject({ method: "BANK_TRANSFER", reversalKind: "VOID" });
    expect(await d.s.t.run((ctx) => ctx.db.query("canonicalPayments").collect())).toHaveLength(0);
  });
});

describe("SCRUM-1068 D3/D7 - VOID then re-approve, the version cap, and the red-team self-attack", () => {
  test("VOID then re-approve takes version 3 under a NEW payment key; the VOIDED payment is never reused", async () => {
    const d = await approvedSetOffDeal("w1", MODULES);
    await voidForward(d.s, d.applicationId, d.approved.forwardId);
    const requestId = await requestSetOff(d.s, d.applicationId);
    const again = await approveSetOff(d.s, requestId);
    expect(again.version).toBe(3);
    expect((await paymentByKey(d.s, setOffPaymentKey(d.applicationId, 2)))?.status).toBe("VOIDED");
    expect((await paymentByKey(d.s, setOffPaymentKey(d.applicationId, 3)))?.status).toBe("SETTLED");
    const events = await d.s.t.run(async (ctx) =>
      (await ctx.db.query("accountingEvents").collect()).filter((e) => e.eventType === "FINANCE_COMPANY_FORWARD_SET_OFF").map((e) => [e.idempotencyKey, e.status])
    );
    expect(events).toEqual(expect.arrayContaining([[forwardPostKey(d.applicationId, 2), "REVERSED"], [forwardPostKey(d.applicationId, 3), "POSTED"]]));
    expect((await proofOf(d)).state).toBe("SETTLED");
    await receiveFromFinanceCompany(d.s, d.applicationId, RECEIPT);
    expect((await financeReceivableOf(d.s, d.applicationId))?.status).toBe("PAID");
  });

  test("a stale payment already sitting under the next version's key refuses the approval and rolls everything back", async () => {
    const d = await dueSetOffDeal("w2", MODULES);
    const requestId = await requestSetOff(d.s, d.applicationId);
    await d.s.t.run((ctx) =>
      ctx.db.insert("canonicalPayments", {
        orgId: d.s.orgId, direction: "IN", method: "FINANCE_SET_OFF", amountMinor: FORWARD, currency: "JOD", scale: 1_000, status: "VOIDED",
        idempotencyKey: setOffPaymentKey(d.applicationId, 2), createdBy: d.s.owner.userId, createdAt: Date.now(),
      })
    );
    const before = await dbSnapshot(d.s.t, WRITES);
    expect(await refusalCode(approveSetOff(d.s, requestId))).toBe("FORWARD_SET_OFF_NOT_POSTED");
    expect(await dbSnapshot(d.s.t, WRITES)).toEqual(before);
  });

  test("the version cap: after ten versions no eleventh set-off is requested, and the cap is a named refusal", async () => {
    const d = await dueSetOffDeal("w3", MODULES); // version 1: the cash payment, taken back
    for (let version = 2; version <= 10; version += 1) {
      const approved = await approveSetOff(d.s, await requestSetOff(d.s, d.applicationId));
      expect(approved.version).toBe(version);
      await voidForward(d.s, d.applicationId, approved.forwardId);
    }
    expect((await forwardRowsOf(d.s, d.applicationId)).map((r) => r.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(await refusalCode(requestSetOff(d.s, d.applicationId))).toBe("FORWARD_SET_OFF_VERSION_LIMIT");
  });

  test("zero versus undefined: a missing forward due or a missing recognised figure is refused, not treated as zero", async () => {
    const noDue = await dueSetOffDeal("w4", MODULES);
    await noDue.s.t.run((ctx) => ctx.db.patch(noDue.applicationId, { financeCompanyForwardDueMinor: undefined }));
    expect(await refusalCode(requestSetOff(noDue.s, noDue.applicationId, { expected: 0 }))).toBe("FORWARD_SET_OFF_NOT_DUE");
    const noG = await dueSetOffDeal("w4b", MODULES);
    await noG.s.t.run((ctx) => ctx.db.patch(noG.applicationId, { financedSaleNetReceivableMinor: undefined }));
    expect(await refusalCode(requestSetOff(noG.s, noG.applicationId))).toBe("FORWARD_SET_OFF_AMOUNT_TOO_LARGE");
  });

  test("a request that was valid when made is judged again at approval: the receivable was touched in between", async () => {
    const d = await dueSetOffDeal("w5", MODULES);
    const requestId = await requestSetOff(d.s, d.applicationId);
    const receivable = (await financeReceivableOf(d.s, d.applicationId))!;
    await d.s.t.run((ctx) => ctx.db.patch(receivable._id, { status: "PARTIALLY_PAID" }));
    expect(await refusalCode(approveSetOff(d.s, requestId))).toBe("FORWARD_SET_OFF_RECEIVABLE_NOT_OPEN");
    expect((await d.s.t.run((ctx) => ctx.db.get(requestId)))?.status).toBe("PENDING");
  });
});

describe("SCRUM-1068 D8 - a deal with a live set-off cannot be unwound yet", () => {
  test("startDealUnwind and unwindStatus.canStart refuse it with the named error", async () => {
    const d = await approvedSetOffDeal("x1", MODULES);
    await receiveFromFinanceCompany(d.s, d.applicationId, RECEIPT);
    const status = await d.s.owner.as.query(api.dealUnwind.unwindStatus, { orgId: d.s.orgId, applicationId: d.applicationId });
    expect(status?.eligibility.canStart).toBe(false);
    expect(status?.refusals.start?.code).toBe("DEAL_UNWIND_SET_OFF_UNSUPPORTED");
    const start = d.s.owner.as.mutation(api.dealUnwind.startDealUnwind, {
      orgId: d.s.orgId, applicationId: d.applicationId, reason: "Customer returned the car", idempotencyKey: crypto.randomUUID(),
    });
    expect(await refusalCode(start)).toBe("DEAL_UNWIND_SET_OFF_UNSUPPORTED");
    expect(await d.s.t.run((ctx) => ctx.db.query("dealUnwinds").collect())).toHaveLength(0);
  });
});

describe("SCRUM-1068 D4 - the registered cheque cannot be corrected away under a live set-off", () => {
  test("correctExpectedPayment is refused while the set-off allocation exists, the cheque stays held, and it works after the VOID", async () => {
    const d = await dueSetOffDeal("x2", MODULES);
    const chequeId = await putFinanceCheque(d.s, d.applicationId, RECEIPT);
    const requestId = await requestSetOff(d.s, d.applicationId);
    const approved = await approveSetOff(d.s, requestId);
    const before = await dbSnapshot(d.s.t, [...WRITES, "postDatedCheques"]);
    const correct = () =>
      d.s.owner.as.mutation(api.applications.correctExpectedPayment, { orgId: d.s.orgId, applicationId: d.applicationId, reason: "Wrong cheque" });
    expect(await refused(correct())).toBe(true);
    expect(await dbSnapshot(d.s.t, [...WRITES, "postDatedCheques"])).toEqual(before);
    expect((await d.s.t.run((ctx) => ctx.db.get(chequeId)))?.status).toBe("HELD");
    await voidForward(d.s, d.applicationId, approved.forwardId);
    await correct();
    expect((await d.s.t.run((ctx) => ctx.db.get(chequeId)))?.status).toBe("CANCELLED");
  });
});

describe("SCRUM-1068 D9 - purge ownership and the reset registries", () => {
  const A = "application00001";
  const owned = (payment: Row): number => {
    const set = new PurgeSet();
    set.addRoot("financeApplications", A);
    set.add("canonicalPayments", payment._id);
    const rows = new Map<string, Row[]>([["financeApplications", [{ _id: A, customerId: "customer00000001" }]], ["canonicalPayments", [payment]]]);
    return ownPayments(set, rows, new TokenIndex()).refused;
  };
  const setOffPayment = (over: Record<string, unknown> = {}): Row => ({
    _id: "payment000000001", direction: "IN", method: "FINANCE_SET_OFF", externalReference: "FC-ADVICE", idempotencyKey: `${setOffPaymentKeyPrefix(A)}2`, ...over,
  });

  test("the purge claims a set-off payment by its versioned key, and only by the exact shape", () => {
    expect(owned(setOffPayment())).toBe(0);
    expect(owned(setOffPayment({ idempotencyKey: `${setOffPaymentKeyPrefix(A)}10` }))).toBe(0);
    expect(owned(setOffPayment({ idempotencyKey: `finance_set_off_${A}` }))).toBe(1); // not versioned
    expect(owned(setOffPayment({ idempotencyKey: `finance_set_off_other00000000_v2` }))).toBe(1); // another application's
    expect(owned(setOffPayment({ method: "CASH" }))).toBe(1);
    expect(owned(setOffPayment({ direction: "OUT" }))).toBe(1);
  });

  test("the request table is registered in the reset registries, children before their parent", () => {
    const names = RESET_TABLES as readonly string[];
    expect(names).toContain("financeCompanyForwardSetOffRequests");
    expect(names.indexOf("financeCompanyForwardSetOffRequests")).toBeLessThan(names.indexOf("financeApplications"));
    expect(Object.keys(PURGE_IMPACT_MAP)).toContain("financeCompanyForwardSetOffRequests");
  });
});
