/**
 * SCRUM-1068 (ADR 2026-12-08) - the finance-company forward settled by SET-OFF: request, two-person approval,
 * the one-transaction posting, the preconditions and the receipt of G - F.
 *
 * Evidence boundary: convex-test only - repository behaviour, not the Convex runtime (no OCC) and not production data.
 */
import { describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import { dbSnapshot } from "../test-utils/dbSnapshot";
import { downgradeToV2, finalizeAsOwner, payForwardAsOwner, readyDeal, refusalDataOf } from "../test-utils/financedDealFixture";
import {
  FORWARD, G, RECEIPT, activeAllocationsOf, approveSetOff, approvedSetOffDeal, cancelSetOffRequest, dueSetOffDeal, financeReceivableOf,
  forwardRowsOf, netByAccount, paymentByKey, putFinanceCheque, receiveFromFinanceCompany, registerFinanceCheque, requestSetOff, seedSetOffDealership, voidForward,
} from "../test-utils/financeSetOffFixture";
import { postDomainEvent } from "./accounting/workflow/posting";
import { forwardPostKey, deriveForwardState } from "./utils/financeCompanyForward";
import { setOffPaymentKey } from "./utils/financeSetOffKeys";
import { FINANCE_SET_OFF_MESSAGES } from "./utils/financeSetOffMessages";

vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }), check: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

const MODULES = import.meta.glob("./**/*.ts");

const refusalCode = async (promise: Promise<unknown>) => (await refusalDataOf(promise))?.code ?? null;
/** True when the door refused (some refusals are plain sentences with no code). */
const refused = (promise: Promise<unknown>) => promise.then(() => false, () => true);
const WRITES = [
  "financeCompanyForwards", "financeCompanyForwardSetOffRequests", "canonicalPayments", "paymentAllocations", "receivableDocuments",
  "accountingEvents", "journalEntries", "journalLines", "pendingAccountingEvents", "financialAuditLog", "chartOfAccounts",
] as const;

describe("SCRUM-1068 D3 - request then approve posts one transaction", () => {
  test("the journal, the non-cash payment, the allocation and the forward version agree, and the books reconcile", async () => {
    const { s, applicationId, approved, requestId } = await approvedSetOffDeal("a1", MODULES);
    expect(approved.version).toBe(2);

    const [row] = (await forwardRowsOf(s, applicationId)).filter((r) => r.version === 2);
    expect(row.method).toBe("SET_OFF");
    expect(row.amountMinor).toBe(FORWARD);
    expect(row.bankAccountId).toBeUndefined();
    const event = await s.t.run((ctx) =>
      ctx.db.query("accountingEvents").withIndex("by_org_idempotency", (q) => q.eq("orgId", s.orgId).eq("idempotencyKey", forwardPostKey(applicationId, 2))).unique()
    );
    expect(event?.status).toBe("POSTED");
    expect(event?.eventType).toBe("FINANCE_COMPANY_FORWARD_SET_OFF");
    // Dr 2220 F / Cr 1210 F and no cash line at all.
    expect(await netByAccount(s, "FINANCE_COMPANY_FORWARD_SET_OFF")).toEqual({
      ACCOUNTS_PAYABLE_FINANCE_COMPANIES: FORWARD, ACCOUNTS_RECEIVABLE_FINANCE_COMPANIES: -FORWARD,
    });

    const payment = await paymentByKey(s, setOffPaymentKey(applicationId, 2));
    expect(payment).toMatchObject({ method: "FINANCE_SET_OFF", status: "SETTLED", direction: "IN", amountMinor: FORWARD, payerType: "FINANCE_COMPANY" });
    const receivable = (await financeReceivableOf(s, applicationId))!;
    const allocations = await activeAllocationsOf(s, receivable._id);
    expect(allocations).toHaveLength(1);
    expect(allocations[0]).toMatchObject({ paymentId: payment!._id, amountMinor: FORWARD });
    // The approval instant is ONE instant: the forward's paidAt, the journal's date and the allocation.
    expect(row.paidAt).toBe(event!.occurredAt);
    // Convex freezes `Date.now()` inside a mutation, so in production these are equal; convex-test's clock keeps ticking.
    expect(Math.abs(allocations[0].allocationDate - row.paidAt)).toBeLessThan(5_000);
    expect(receivable).toMatchObject({ status: "PARTIALLY_PAID", originalAmountMinor: G });

    const proof = await s.t.run(async (ctx) => deriveForwardState(ctx, (await ctx.db.get(applicationId))!));
    expect(proof.state).toBe("SETTLED");
    expect(proof.versions.find((v) => v.version === 2)).toMatchObject({ method: "SET_OFF", state: "ON_BOOKS" });

    const request = await s.t.run((ctx) => ctx.db.get(requestId));
    expect(request).toMatchObject({ status: "APPROVED", decidedBy: s.approver.userId, forwardId: approved.forwardId, version: 2 });
    const audit = await s.t.run(async (ctx) => (await ctx.db.query("financialAuditLog").collect()).filter((r) => r.orgId === s.orgId).map((r) => r.actionType));
    expect(audit).toEqual(expect.arrayContaining(["REQUEST_FINANCE_FORWARD_SET_OFF", "APPROVE_FINANCE_FORWARD_SET_OFF"]));

    const reconciliation = await s.owner.as.query(api.accountingReports.subledgerReconciliation, { orgId: s.orgId });
    expect(reconciliation.isReconciled).toBe(true);
  });
});

describe("SCRUM-1068 D2 - two people, one pending request, cancel and replay", () => {
  test("the requester cannot approve, a support session cannot approve, and nothing moved", async () => {
    const { s, applicationId } = await dueSetOffDeal("b1", MODULES);
    const requestId = await requestSetOff(s, applicationId);
    const before = await dbSnapshot(s.t, WRITES);
    expect(await refusalCode(approveSetOff(s, requestId, { as: s.owner.as }))).toBe("FORWARD_SET_OFF_SECOND_PERSON");
    await s.t.run(async (ctx) => {
      const membership = (await ctx.db.query("memberships").withIndex("by_org_user", (q) => q.eq("orgId", s.orgId).eq("userId", s.second.userId)).unique())!;
      const grantId = await ctx.db.insert("impersonationGrants", {
        actorUserId: s.second.userId, targetUserId: s.approver.userId, orgId: s.orgId, membershipId: membership._id,
        reason: "Support session", grantedAt: Date.now(), expiresAt: Date.now() + 60_000,
      });
      await ctx.db.patch(membership._id, { impersonationGrantId: grantId });
    });
    expect(await refusalCode(approveSetOff(s, requestId, { as: s.second.as }))).toBe("FORWARD_SET_OFF_SECOND_PERSON");
    expect(await dbSnapshot(s.t, WRITES)).toEqual(before);
  });

  test("a non-owner holding the door's permissions may approve; a user without them may not", async () => {
    const { s, applicationId } = await dueSetOffDeal("b2", MODULES);
    const requestId = await requestSetOff(s, applicationId);
    await expect(approveSetOff(s, requestId, { as: s.plain.as })).rejects.toThrow();
    expect(await activeAllocationsOf(s, (await financeReceivableOf(s, applicationId))!._id)).toHaveLength(0);
    const approved = await approveSetOff(s, requestId, { as: s.second.as });
    expect(approved.version).toBe(2);
  });

  test("a second PENDING request is refused; cancelling frees the deal; a decided request cannot be decided again", async () => {
    const { s, applicationId } = await dueSetOffDeal("b3", MODULES);
    const first = await requestSetOff(s, applicationId);
    expect(await refusalCode(requestSetOff(s, applicationId, { as: s.second.as }))).toBe("FORWARD_SET_OFF_REQUEST_PENDING");
    await cancelSetOffRequest(s, first, s.second.as); // any holder of the door's permissions
    expect((await s.t.run((ctx) => ctx.db.get(first)))?.status).toBe("CANCELLED");
    expect(await refusalCode(approveSetOff(s, first))).toBe("FORWARD_SET_OFF_REQUEST_STATE");
    expect(await refusalCode(cancelSetOffRequest(s, first))).toBe("FORWARD_SET_OFF_REQUEST_STATE");
    const second = await requestSetOff(s, applicationId);
    await approveSetOff(s, second);
    // Cancelling AFTER posting changes nothing: the request is decided.
    expect(await refusalCode(cancelSetOffRequest(s, second))).toBe("FORWARD_SET_OFF_REQUEST_STATE");
    expect((await forwardRowsOf(s, applicationId)).filter((r) => r.method === "SET_OFF")).toHaveLength(1);
  });

  test("a retried approval replays and writes nothing; a different person finds the request decided", async () => {
    const { s, approved, requestId } = await approvedSetOffDeal("b4", MODULES);
    const before = await dbSnapshot(s.t, WRITES);
    expect(await approveSetOff(s, requestId)).toEqual(approved);
    expect(await dbSnapshot(s.t, WRITES)).toEqual(before);
    expect(await refusalCode(approveSetOff(s, requestId, { as: s.second.as }))).toBe("FORWARD_SET_OFF_REQUEST_STATE");
    expect(await refusalCode(approveSetOff(s, requestId, { expected: FORWARD + 1 }))).toBe("FORWARD_SET_OFF_REQUEST_STATE");
  });

  test("a retried request replays by its key; the same key for other content is refused; blank or overlong text is refused", async () => {
    const { s, applicationId } = await dueSetOffDeal("b5", MODULES);
    const key = "set-off-key-1";
    const id = await requestSetOff(s, applicationId, { key });
    expect(await requestSetOff(s, applicationId, { key })).toBe(id);
    expect(await refusalCode(requestSetOff(s, applicationId, { key, advice: "OTHER-ADVICE" }))).toBe("FORWARD_SET_OFF_REQUEST_STATE");
    await cancelSetOffRequest(s, id);
    expect(await refusalCode(requestSetOff(s, applicationId, { advice: "   " }))).toBe("FORWARD_SET_OFF_TEXT_REQUIRED");
    expect(await refusalCode(requestSetOff(s, applicationId, { reason: "x".repeat(501) }))).toBe("FORWARD_SET_OFF_TEXT_REQUIRED");
    const count = (await s.t.run((ctx) => ctx.db.query("financeCompanyForwardSetOffRequests").collect())).length;
    expect(count).toBe(1);
  });

  test("another organization's holder of the same permissions finds neither the request nor the deal", async () => {
    // One harness: two harnesses hand out identical ids, so a cross-tenant probe must live in the same database.
    const { s, applicationId } = await dueSetOffDeal("b6", MODULES);
    const requestId = await requestSetOff(s, applicationId);
    const intruder = await s.t.run(async (ctx) => {
      const orgId = await ctx.db.insert("organizations", { name: "Other dealership", createdAt: Date.now() });
      const userId = await ctx.db.insert("users", { clerkId: "b6_intruder", email: "b6.intruder@example.com", name: "intruder" });
      const roleId = await ctx.db.insert("roles", { orgId, name: "ALL", permissions: ["view:sales", "confirm:finance_disbursement", "view:finance"] });
      await ctx.db.insert("memberships", { orgId, userId, roleId });
      await ctx.db.insert("subscriptions", { orgId, plan: "professional", status: "active", createdAt: Date.now(), updatedAt: Date.now() });
      return orgId;
    });
    const as = s.t.withIdentity({ subject: "b6_intruder", clerkId: "b6_intruder" });
    await expect(as.mutation(api.financeCompanyForwardSetOff.approveFinanceCompanyForwardSetOff, { orgId: intruder, requestId, expectedAmountMinor: FORWARD })).rejects.toThrow();
    await expect(as.mutation(api.financeCompanyForwardSetOff.cancelFinanceCompanyForwardSetOffRequest, { orgId: intruder, requestId })).rejects.toThrow();
    await expect(
      as.mutation(api.financeCompanyForwardSetOff.requestFinanceCompanyForwardSetOff, {
        orgId: intruder, applicationId, expectedAmountMinor: FORWARD, adviceReference: "A", reason: "R", idempotencyKey: "intruder-key",
      })
    ).rejects.toThrow();
    expect((await s.t.run((ctx) => ctx.db.get(requestId)))?.status).toBe("PENDING");
  });
});
describe("SCRUM-1068 D4 - every precondition is refused with its named error and writes nothing", () => {
  const request = (tag: string, arrange: (d: Awaited<ReturnType<typeof dueSetOffDeal>>) => Promise<void>) =>
    dueSetOffDeal(tag, MODULES).then(async (d) => {
      await arrange(d);
      return d;
    });

  const patchApp = (d: Awaited<ReturnType<typeof dueSetOffDeal>>, patch: Record<string, unknown>) =>
    d.s.t.run((ctx) => ctx.db.patch(d.applicationId, patch as never));

  test("not closed", async () => {
    const s = await seedSetOffDealership("c1", MODULES);
    const { applicationId } = await readyDeal(s);
    expect(await refusalCode(requestSetOff(s, applicationId))).toBe("FORWARD_SET_OFF_NOT_CLOSED");
  });

  test("not on the current plan, and not the direct route", async () => {
    const d = await request("c2", async (x) => {
      await downgradeToV2(x.s, x.applicationId);
    });
    expect(await refusalCode(requestSetOff(d.s, d.applicationId))).toBe("FORWARD_SET_OFF_PLAN_UNSUPPORTED");
  });

  test("nothing due, and F not smaller than G", async () => {
    const none = await request("c3", (x) => patchApp(x, { financeCompanyForwardDueMinor: 0 }));
    expect(await refusalCode(requestSetOff(none.s, none.applicationId, { expected: 0 }))).toBe("FORWARD_SET_OFF_NOT_DUE");
    for (const [tag, due] of [["c4", G], ["c4b", G + 1]] as const) {
      const big = await request(tag, (x) => patchApp(x, { financeCompanyForwardDueMinor: due }));
      expect(await refusalCode(requestSetOff(big.s, big.applicationId, { expected: due }))).toBe("FORWARD_SET_OFF_AMOUNT_TOO_LARGE");
    }
  });

  test("a payment already on the books, or already queued, or a set-off already settled", async () => {
    const s = await seedSetOffDealership("c5", MODULES);
    const { applicationId } = await readyDeal(s);
    await payForwardAsOwner(s, applicationId);
    await finalizeAsOwner(s, applicationId, { payForward: false });
    expect(await refusalCode(requestSetOff(s, applicationId))).toBe("FORWARD_SET_OFF_FORWARD_NOT_DUE");
    const settled = await approvedSetOffDeal("c5b", MODULES);
    expect(await refusalCode(requestSetOff(settled.s, settled.applicationId))).toBe("FORWARD_SET_OFF_FORWARD_NOT_DUE");
  });

  test("a disbursement already recorded", async () => {
    const d = await request("c6", (x) => patchApp(x, { disbursedAt: Date.now(), disbursedAmountMinor: G }));
    expect(await refusalCode(requestSetOff(d.s, d.applicationId))).toBe("FORWARD_SET_OFF_DISBURSED");
  });

  test("a receivable that is not open, or already carries an allocation", async () => {
    const paid = await request("c7", async (x) => {
      const receivable = (await financeReceivableOf(x.s, x.applicationId))!;
      await x.s.t.run((ctx) => ctx.db.patch(receivable._id, { status: "PAID" }));
    });
    expect(await refusalCode(requestSetOff(paid.s, paid.applicationId))).toBe("FORWARD_SET_OFF_RECEIVABLE_NOT_OPEN");
    const touched = await request("c7b", async (x) => {
      const receivable = (await financeReceivableOf(x.s, x.applicationId))!;
      await x.s.t.run(async (ctx) => {
        const paymentId = await ctx.db.insert("canonicalPayments", {
          orgId: x.s.orgId, direction: "IN", method: "CASH", amountMinor: 1_000, currency: "JOD", scale: 1_000, status: "SETTLED",
          idempotencyKey: "stray-1068", createdBy: x.s.owner.userId, createdAt: Date.now(),
        });
        await ctx.db.insert("paymentAllocations", {
          orgId: x.s.orgId, paymentId, receivableDocumentId: receivable._id, amountMinor: 1_000, currency: "JOD", scale: 1_000,
          allocationDate: Date.now(), status: "ACTIVE", createdBy: x.s.owner.userId, createdAt: Date.now(),
        });
      });
    });
    expect(await refusalCode(requestSetOff(touched.s, touched.applicationId))).toBe("FORWARD_SET_OFF_RECEIVABLE_NOT_OPEN");
  });

  test("no open accounting period at the approval instant", async () => {
    const d = await dueSetOffDeal("c8", MODULES);
    const requestId = await requestSetOff(d.s, d.applicationId);
    await d.s.t.run(async (ctx) => {
      for (const period of await ctx.db.query("accountingPeriods").collect()) await ctx.db.patch(period._id, { status: "CLOSED" });
    });
    const before = await dbSnapshot(d.s.t, WRITES);
    expect(await refusalCode(approveSetOff(d.s, requestId))).toBe("FORWARD_SET_OFF_PERIOD_CLOSED");
    expect(await dbSnapshot(d.s.t, WRITES)).toEqual(before);
  });

  test("a cheque on file whose face is not G - F, then the right face is accepted", async () => {
    const d = await dueSetOffDeal("c9", MODULES);
    const chequeId = await putFinanceCheque(d.s, d.applicationId, G);
    expect(await refusalCode(requestSetOff(d.s, d.applicationId))).toBe("FORWARD_SET_OFF_CHEQUE_FACE");
    await d.s.t.run((ctx) => ctx.db.patch(chequeId, { amountMinor: RECEIPT }));
    const requestId = await requestSetOff(d.s, d.applicationId);
    // The cheque is corrected AFTER the request: the approval judges it again.
    await d.s.t.run((ctx) => ctx.db.patch(chequeId, { amountMinor: G }));
    expect(await refusalCode(approveSetOff(d.s, requestId))).toBe("FORWARD_SET_OFF_CHEQUE_FACE");
    await d.s.t.run((ctx) => ctx.db.patch(chequeId, { amountMinor: RECEIPT }));
    expect((await approveSetOff(d.s, requestId)).version).toBe(2);
  });

  test("a stale amount: the request, the approval's reviewed figure and a request that no longer matches the deal", async () => {
    const d = await dueSetOffDeal("c10", MODULES);
    expect(await refusalCode(requestSetOff(d.s, d.applicationId, { expected: FORWARD - 1 }))).toBe("FORWARD_SET_OFF_STALE");
    const requestId = await requestSetOff(d.s, d.applicationId);
    expect(await refusalCode(approveSetOff(d.s, requestId, { expected: FORWARD + 1 }))).toBe("FORWARD_SET_OFF_STALE");
    await d.s.t.run((ctx) => ctx.db.patch(requestId, { amountMinor: FORWARD - 1 }));
    expect(await refusalCode(approveSetOff(d.s, requestId, { expected: FORWARD - 1 }))).toBe("FORWARD_SET_OFF_STALE");
    expect((await d.s.t.run((ctx) => ctx.db.get(requestId)))?.status).toBe("PENDING");
  });

  test("books not ready: an unmapped receivable account, an uninitialised chart - nothing is written", async () => {
    const d = await dueSetOffDeal("c11", MODULES);
    const requestId = await requestSetOff(d.s, d.applicationId);
    const account = await d.s.t.run(async (ctx) =>
      (await ctx.db.query("chartOfAccounts").withIndex("by_org_systemKey", (q) => q.eq("orgId", d.s.orgId).eq("systemKey", "ACCOUNTS_RECEIVABLE_FINANCE_COMPANIES")).collect())[0]
    );
    await d.s.t.run((ctx) => ctx.db.patch(account._id, { active: false }));
    const before = await dbSnapshot(d.s.t, WRITES);
    expect(await refusalCode(approveSetOff(d.s, requestId))).toBe("FORWARD_SET_OFF_NOT_POSTABLE");
    expect(await dbSnapshot(d.s.t, WRITES)).toEqual(before);
    await d.s.t.run(async (ctx) => {
      for (const row of await ctx.db.query("chartOfAccounts").collect()) await ctx.db.delete(row._id);
    });
    const bare = await dbSnapshot(d.s.t, WRITES);
    expect(await refusalCode(approveSetOff(d.s, requestId))).toBe("FORWARD_SET_OFF_NOT_POSTABLE");
    expect(await dbSnapshot(d.s.t, WRITES)).toEqual(bare);
  });

  test("a journal that queued instead of posting is read back and refused; the forward, payment and allocation roll back", async () => {
    const d = await dueSetOffDeal("c12", MODULES);
    const requestId = await requestSetOff(d.s, d.applicationId);
    // The set-off's own key already waits in the outbox, so posting "succeeds" as a no-op: only the read-back can tell.
    await d.s.t.run(async (ctx) => {
      const app = (await ctx.db.get(d.applicationId))!;
      await postDomainEvent(ctx, {
        orgId: d.s.orgId, eventType: "FINANCE_COMPANY_FORWARD_SET_OFF", sourceType: "financeCompanyForwards", sourceId: "queued-elsewhere",
        eventVersion: 2, idempotencyKey: forwardPostKey(d.applicationId, 2), currency: "JOD", occurredAt: Date.now(), actorId: d.s.owner.userId,
        payload: { amountMinor: FORWARD, customerId: app.customerId }, queueBehind: "a predecessor",
      });
    });
    const before = await dbSnapshot(d.s.t, WRITES);
    expect(await refusalCode(approveSetOff(d.s, requestId))).toBe("FORWARD_SET_OFF_NOT_POSTED");
    expect(await dbSnapshot(d.s.t, WRITES)).toEqual(before);
  });
  test("the refusal text of every code is the server's own static sentence", async () => {
    const d = await dueSetOffDeal("c13", MODULES);
    await d.s.t.run((ctx) => ctx.db.patch(d.applicationId, { disbursedAt: Date.now(), disbursedAmountMinor: G }));
    const refusal = await refusalDataOf(requestSetOff(d.s, d.applicationId));
    expect(refusal?.message).toBe(FINANCE_SET_OFF_MESSAGES.FORWARD_SET_OFF_DISBURSED);
  });
});

describe("SCRUM-1068 D6 - the receipt after a set-off is exactly G - F", () => {
  test("G is refused, G - F is accepted and clears the receivable; originalAmount stays G", async () => {
    const { s, applicationId } = await approvedSetOffDeal("d1", MODULES);
    expect(await refused(receiveFromFinanceCompany(s, applicationId, G))).toBe(true);
    expect((await s.t.run((ctx) => ctx.db.get(applicationId)))?.disbursedAt).toBeUndefined();
    await receiveFromFinanceCompany(s, applicationId, RECEIPT);
    const receivable = (await financeReceivableOf(s, applicationId))!;
    expect(receivable).toMatchObject({ status: "PAID", originalAmountMinor: G });
    const allocated = (await activeAllocationsOf(s, receivable._id)).reduce((sum, a) => sum + a.amountMinor, 0);
    expect(allocated).toBe(G); // F by the set-off + G - F by the receipt: outstanding is 0
    expect((await s.t.run((ctx) => ctx.db.get(applicationId)))?.disbursedAmountMinor).toBe(RECEIPT);
    expect((await netByAccount(s, "FINANCE_CASH_RECEIVED")).ACCOUNTS_RECEIVABLE_FINANCE_COMPANIES).toBe(-RECEIPT);
    expect((await s.owner.as.query(api.accountingReports.subledgerReconciliation, { orgId: s.orgId })).isReconciled).toBe(true);
  });

  test("without a set-off the receipt is unchanged: G accepted, G - F refused", async () => {
    const s = await seedSetOffDealership("d2", MODULES);
    const { applicationId } = await readyDeal(s);
    await payForwardAsOwner(s, applicationId);
    await finalizeAsOwner(s, applicationId, { payForward: false });
    expect(await refused(receiveFromFinanceCompany(s, applicationId, RECEIPT))).toBe(true);
    await receiveFromFinanceCompany(s, applicationId, G);
    expect((await financeReceivableOf(s, applicationId))?.status).toBe("PAID");
  });

  test("a receivable whose allocations are not exactly the set-off is refused with the shape error", async () => {
    const { s, applicationId } = await approvedSetOffDeal("d3", MODULES);
    const receivable = (await financeReceivableOf(s, applicationId))!;
    await s.t.run(async (ctx) => {
      const [allocation] = await ctx.db.query("paymentAllocations").withIndex("by_receivable", (q) => q.eq("receivableDocumentId", receivable._id)).collect();
      await ctx.db.patch(allocation._id, { amountMinor: FORWARD - 1 });
    });
    expect(await refusalCode(receiveFromFinanceCompany(s, applicationId, RECEIPT))).toBe("FORWARD_SET_OFF_RECEIPT_SHAPE");
  });

  test("a set-off payment under a foreign key is not the set-off: the receipt is refused with the shape error", async () => {
    const { s, applicationId } = await approvedSetOffDeal("d3k", MODULES);
    const receivable = (await financeReceivableOf(s, applicationId))!;
    const [own] = await activeAllocationsOf(s, receivable._id);
    await s.t.run(async (ctx) => {
      // The set-off's own allocation is gone; a stranger of the same method and amount sits in its place under another key.
      await ctx.db.patch(own._id, { status: "REVERSED" });
      const strangerId = await ctx.db.insert("canonicalPayments", {
        orgId: s.orgId, direction: "IN", method: "FINANCE_SET_OFF", amountMinor: FORWARD, currency: "JOD", scale: 1_000, status: "SETTLED",
        idempotencyKey: "finance_set_off_stranger_v2", createdBy: s.owner.userId, createdAt: Date.now(),
      });
      await ctx.db.insert("paymentAllocations", {
        orgId: s.orgId, paymentId: strangerId, receivableDocumentId: receivable._id, amountMinor: FORWARD, currency: "JOD", scale: 1_000,
        allocationDate: Date.now(), status: "ACTIVE", createdBy: s.owner.userId, createdAt: Date.now(),
      });
    });
    expect(await refusalCode(receiveFromFinanceCompany(s, applicationId, RECEIPT))).toBe("FORWARD_SET_OFF_RECEIPT_SHAPE");
    expect((await s.t.run((ctx) => ctx.db.get(applicationId)))?.disbursedAt).toBeUndefined();
  });

  test("a returned cheque reverses only the receipt: the set-off survives, and the replacement goes VOID, correct, register G - F, set off again, receive", async () => {
    const d = await dueSetOffDeal("d4", MODULES);
    const chequeId = await registerFinanceCheque(d.s, d.applicationId, "CHQ-1068-1");
    const requestId = await requestSetOff(d.s, d.applicationId);
    const approved = await approveSetOff(d.s, requestId);
    await receiveFromFinanceCompany(d.s, d.applicationId, RECEIPT);
    await d.s.owner.as.mutation(api.applications.returnFinanceDisbursementCheque, {
      orgId: d.s.orgId, applicationId: d.applicationId, chequeId, returnReason: "Bank returned: insufficient funds", idempotencyKey: crypto.randomUUID(),
    });
    const receivable = (await financeReceivableOf(d.s, d.applicationId))!;
    expect((await activeAllocationsOf(d.s, receivable._id)).map((a) => a.amountMinor)).toEqual([FORWARD]);
    expect(receivable.status).toBe("PARTIALLY_PAID");
    const proof = await d.s.t.run(async (ctx) => deriveForwardState(ctx, (await ctx.db.get(d.applicationId))!));
    expect(proof.state).toBe("SETTLED");
    // The replacement cheque cannot be registered directly: the live set-off allocation refuses the correction.
    const correct = () =>
      d.s.owner.as.mutation(api.applications.correctExpectedPayment, { orgId: d.s.orgId, applicationId: d.applicationId, reason: "Replace the returned cheque" });
    expect(await refused(correct())).toBe(true);
    // The path through the real doors: VOID the set-off, correct the expected payment, register G - F, set off again, receive G - F.
    await voidForward(d.s, d.applicationId, approved.forwardId);
    await registerFinanceCheque(d.s, d.applicationId, "CHQ-1068-2");
    const again = await approveSetOff(d.s, await requestSetOff(d.s, d.applicationId));
    expect(again.version).toBeGreaterThan(approved.version);
    expect(setOffPaymentKey(d.applicationId, again.version)).not.toBe(setOffPaymentKey(d.applicationId, approved.version));
    await receiveFromFinanceCompany(d.s, d.applicationId, RECEIPT, undefined, 2);
    expect((await financeReceivableOf(d.s, d.applicationId))?.status).toBe("PAID");
  });

  test("cancelling a CLOSED deal with a live set-off is refused, and nothing changes", async () => {
    const { s, applicationId } = await approvedSetOffDeal("d5", MODULES);
    const before = await dbSnapshot(s.t, [...WRITES, "financeApplications", "sales"]);
    const cancel = s.owner.as.mutation(api.applications.cancelApplication, {
      orgId: s.orgId, applicationId, reason: "Customer withdrew.", idempotencyKey: crypto.randomUUID(),
    });
    expect(await refusalCode(cancel)).toBe("FORWARD_CANCEL_ON_BOOKS");
    expect(await dbSnapshot(s.t, [...WRITES, "financeApplications", "sales"])).toEqual(before);
    expect((await s.t.run((ctx) => ctx.db.get(applicationId)))?.status).toBe("CLOSED");
  });
});

describe("SCRUM-1068 D6 - the cockpit carries the method and the due figure", () => {
  test("G - F with a set-off on the books, G without one, withheld from a caller who may not see money", async () => {
    const { s, applicationId } = await dueSetOffDeal("e1", MODULES);
    const cockpit = () => s.owner.as.query(api.applications.dealCockpit, { orgId: s.orgId, applicationId });
    expect((await cockpit())?.forward).toMatchObject({ financeReceiptDueMinor: G });
    expect((await cockpit())?.forward).not.toHaveProperty("onBooksMethod");
    await approveSetOff(s, await requestSetOff(s, applicationId));
    expect((await cockpit())?.forward).toMatchObject({ financeReceiptDueMinor: RECEIPT, onBooksMethod: "SET_OFF" });
    const plain = await s.plain.as.query(api.applications.dealCockpit, { orgId: s.orgId, applicationId });
    expect(plain?.forward.financeReceiptDueMinor).toBeNull();
  });
});
