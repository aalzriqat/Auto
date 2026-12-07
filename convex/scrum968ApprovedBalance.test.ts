// NON-PILOT-CERTIFYING: turns the balance switch off through test-utils/pilotSwitchMock.ts to exercise the dark path; every other switch keeps its shipped value.
/**
 * SCRUM-968 PR 1: the cash balance approval (request / decide / cancel).
 *
 * Invariant (ADR 2026-12-02): a cash APPLICATION deal may carry an unpaid balance at completion only under exactly one
 * APPROVED, unconsumed approval whose terms equal the terms recomputed inside the completing mutation. Role policy:
 * the approver differs from the requester and the salesperson, except the system OWNER (recorded on the row and in the
 * audit log); impersonated sessions never request, approve or cancel; every id is proven to belong to the caller's org.
 *
 * Money literals are minor units (JOD, 3 decimals): 20,000 JOD = 20_000_000. Evidence boundary: convex-test, which
 * serializes everything, so it proves the rules and not OCC; the PENDING/APPROVED uniqueness rests on an index range read
 * inside one mutation.
 */
import { beforeEach, describe, expect, test, vi } from "vitest";
import { seedCashApplicationDeal, type SeededCashApplicationDeal } from "../test-utils/cashApplicationDealFixture";
import { refusalDataOf } from "../test-utils/financedDealFixture";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { PERMISSIONS } from "./utils/permissions";

const pilot = vi.hoisted(() => ({ balanceDisabled: true }));
/** Readiness judges the same terms as the completion gates and hides them; gate tests set `skipReadiness` to reach the gate itself. */
const readiness = vi.hoisted(() => ({ skipReadiness: false }));
vi.mock("./utils/saleDebtContainment", async (importOriginal) =>
  (await import("../test-utils/pilotSwitchMock")).saleDebtSwitchModule(await importOriginal(), pilot));
vi.mock("./utils/cashBalanceReadiness", async (importOriginal) => {
  const real = await importOriginal<typeof import("./utils/cashBalanceReadiness")>();
  return {
    ...real,
    cashBalanceReadiness: (...args: Parameters<typeof real.cashBalanceReadiness>) =>
      readiness.skipReadiness ? Promise.resolve({ status: "READY" as const, reason: null }) : real.cashBalanceReadiness(...args),
  };
});
vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }), check: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

const MODULES = import.meta.glob("./**/*.*s");
const DAY = 86_400_000;
let counter = 0;
const key = () => `k968-${++counter}`;

beforeEach(() => { pilot.balanceDisabled = false; readiness.skipReadiness = false; });

async function deal(tag: string, opts: Parameters<typeof seedCashApplicationDeal>[2] = {}) {
  const s = await seedCashApplicationDeal(tag, MODULES, opts);
  await s.t.run((ctx) => ctx.db.patch(s.applicationId, { expectedPaymentDate: Date.now() + 14 * DAY }));
  return s;
}
const request = (s: SeededCashApplicationDeal, as = s.salesperson.as) =>
  as.mutation(api.cashSaleBalanceApprovals.requestBalanceApproval, {
    orgId: s.orgId, applicationId: s.applicationId, reason: "Customer pays the balance on delivery", idempotencyKey: key(),
  });
const decide = (s: SeededCashApplicationDeal, approvalId: Id<"cashSaleBalanceApprovals">, as = s.approver.as, status: "APPROVED" | "REJECTED" = "APPROVED") =>
  as.mutation(api.cashSaleBalanceApprovals.decideBalanceApproval, { orgId: s.orgId, approvalId, status, idempotencyKey: key() });
const row = (s: SeededCashApplicationDeal, id: Id<"cashSaleBalanceApprovals">) => s.t.run((ctx) => ctx.db.get(id));
async function impersonate(s: SeededCashApplicationDeal, actor: { membershipId: Id<"memberships">; userId: Id<"users"> }) {
  await s.t.run(async (ctx) => {
    const grantId = await ctx.db.insert("impersonationGrants", {
      actorUserId: actor.userId, targetUserId: actor.userId, orgId: s.orgId, membershipId: actor.membershipId,
      reason: "SCRUM-968 regression", grantedAt: Date.now(), expiresAt: Date.now() + 60_000,
    });
    await ctx.db.patch(actor.membershipId, { impersonationGrantId: grantId });
  });
}

describe("SCRUM-968 balance approval: request", () => {
  test("the switch ships on, so a request is refused before it reads or writes anything", async () => {
    pilot.balanceDisabled = true;
    const s = await deal("req_dark");
    expect((await refusalDataOf(request(s)))?.code).toBe("CASH_BALANCE_APPROVAL_UNAVAILABLE");
    expect(await s.t.run((ctx) => ctx.db.query("cashSaleBalanceApprovals").collect())).toHaveLength(0);
  });

  test("a salesperson's request stores the server-derived terms: 5,000 deposit on 20,000 leaves a 15,000 balance", async () => {
    const s = await deal("req_ok");
    const id = await request(s);
    expect(await row(s, id)).toMatchObject({
      status: "PENDING", subjectKind: "APPLICATION", applicationId: s.applicationId, quoteId: s.quoteId,
      customerId: s.customerId, vehicleId: s.vehicleId, currency: "JOD", invoiceMinor: 20_000_000, quoteDepositMinor: 5_000_000,
      openingDepositMinor: 0, appliedMinor: 5_000_000, balanceMinor: 15_000_000, requestedBy: s.salesperson.userId,
      termsFingerprint: "cashterms:v1|JOD|20000000|5000000|0|5000000|15000000|APPLY_TO_DEALER_AMOUNT",
    });
  });

  test("a caller without create:finance_application is refused", async () => {
    const s = await deal("req_perm");
    await expect(request(s, s.accountant.as)).rejects.toThrow();
    expect(await s.t.run((ctx) => ctx.db.query("cashSaleBalanceApprovals").collect())).toHaveLength(0);
  });

  test("a fully paid deal has no balance to approve", async () => {
    const s = await deal("req_zero", { depositJod: 20000 });
    await expect(request(s)).rejects.toThrow(/no unpaid balance/i);
  });

  test("a missing or past promised date is refused", async () => {
    const s = await deal("req_date");
    await s.t.run((ctx) => ctx.db.patch(s.applicationId, { expectedPaymentDate: Date.now() - DAY }));
    await expect(request(s)).rejects.toThrow(/promised payment date/i);
    await s.t.run((ctx) => ctx.db.patch(s.applicationId, { expectedPaymentDate: undefined }));
    await expect(request(s)).rejects.toThrow(/promised payment date/i);
  });

  test("an impersonated session never requests", async () => {
    const s = await deal("req_imp");
    await impersonate(s, s.salesperson);
    await expect(request(s)).rejects.toThrow(/impersonat/i);
  });

  test("F3: a new request supersedes the live one and says so in the audit log; after handover it is refused and nothing changes", async () => {
    const s = await deal("req_supersede");
    const first = await request(s);
    const second = await request(s);
    expect((await row(s, first))?.status).toBe("SUPERSEDED");
    const audit = await s.t.run(async (ctx) => (await ctx.db.query("adminAuditLog").collect()).filter((a) => a.action === "SUPERSEDE_CASH_SALE_BALANCE"));
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ targetId: first });
    await decide(s, second);
    await s.t.run((ctx) => ctx.db.patch(s.applicationId, { vehicleHandoverAt: Date.now() }));
    expect((await refusalDataOf(request(s)))?.code).toBe("CASH_BALANCE_APPROVAL_LOCKED_AFTER_HANDOVER");
    expect((await row(s, second))?.status).toBe("APPROVED");
    expect(await s.t.run((ctx) => ctx.db.query("cashSaleBalanceApprovals").collect())).toHaveLength(2);
  });

  test("a financed application is out of scope", async () => {
    const s = await deal("req_financed");
    await s.t.run((ctx) => ctx.db.patch(s.applicationId, { quoteModeAtSubmission: "CONFIGURED_FINANCE_COMPANY" }));
    await expect(request(s)).rejects.toThrow(/cash/i);
  });

  test("a replay under the same key returns the same row; a new request supersedes the old one", async () => {
    const s = await deal("req_replay");
    const idempotencyKey = key();
    const args = { orgId: s.orgId, applicationId: s.applicationId, reason: "Pays on delivery", idempotencyKey };
    const first = await s.salesperson.as.mutation(api.cashSaleBalanceApprovals.requestBalanceApproval, args);
    expect(await s.salesperson.as.mutation(api.cashSaleBalanceApprovals.requestBalanceApproval, args)).toBe(first);
    expect(await s.t.run((ctx) => ctx.db.query("cashSaleBalanceApprovals").collect())).toHaveLength(1);
    const second = await request(s);
    expect(second).not.toBe(first);
    expect((await row(s, first))?.status).toBe("SUPERSEDED");
    expect((await row(s, second))?.status).toBe("PENDING");
  });

  test("an approved request is also superseded by a new one, so at most one live approval exists", async () => {
    const s = await deal("req_super_approved");
    const first = await request(s);
    await decide(s, first);
    const second = await request(s);
    expect((await row(s, first))?.status).toBe("SUPERSEDED");
    const live = (await s.t.run((ctx) => ctx.db.query("cashSaleBalanceApprovals").collect()))
      .filter((r) => r.status === "PENDING" || r.status === "APPROVED");
    expect(live.map((r) => r._id)).toEqual([second]);
  });
});

describe("SCRUM-968 balance approval: decide", () => {
  test("an independent approver approves; nothing is marked as an owner self-approval", async () => {
    const s = await deal("dec_ok");
    const id = await request(s);
    await decide(s, id);
    expect(await row(s, id)).toMatchObject({ status: "APPROVED", decidedBy: s.approver.userId });
    expect((await row(s, id))?.selfApprovedAsOwner).toBeUndefined();
  });

  test("a caller without approve:requests is refused", async () => {
    const s = await deal("dec_perm");
    const id = await request(s);
    await expect(decide(s, id, s.accountant.as)).rejects.toThrow();
    expect((await row(s, id))?.status).toBe("PENDING");
  });

  test("the requester cannot approve their own request", async () => {
    const s = await deal("dec_self");
    await s.t.run(async (ctx) => {
      const role = await ctx.db.get(s.approver.roleId);
      await ctx.db.patch(s.approver.roleId, { permissions: [...(role?.permissions ?? []), PERMISSIONS.CREATE_FINANCE_APPLICATION] });
    });
    const id = await request(s, s.approver.as);
    await expect(decide(s, id)).rejects.toThrow(/own/i);
    expect((await row(s, id))?.status).toBe("PENDING");
  });

  test("the application's salesperson cannot approve it", async () => {
    const s = await deal("dec_salesperson");
    const id = await request(s);
    await s.t.run((ctx) => ctx.db.patch(s.applicationId, { salespersonId: s.approver.userId }));
    await expect(decide(s, id)).rejects.toThrow(/salesperson/i);
    expect((await row(s, id))?.status).toBe("PENDING");
  });

  test("the system owner may approve his own request: recorded on the row and in the audit log", async () => {
    const s = await deal("dec_owner", { salespersonIsOwner: true });
    const id = await request(s, s.owner.as);
    await decide(s, id, s.owner.as);
    expect(await row(s, id)).toMatchObject({ status: "APPROVED", decidedBy: s.owner.userId, selfApprovedAsOwner: true });
    const audits = await s.t.run((ctx) => ctx.db.query("adminAuditLog").collect());
    const own = audits.filter((a) => a.action === "APPROVE_OWN_CASH_SALE_BALANCE");
    expect(own).toHaveLength(1);
    expect(own[0]).toMatchObject({ targetTable: "cashSaleBalanceApprovals", targetId: id, orgId: s.orgId });
  });

  test("an impersonated owner may not self-approve", async () => {
    const s = await deal("dec_owner_imp", { salespersonIsOwner: true });
    const id = await request(s, s.owner.as);
    await impersonate(s, s.owner);
    await expect(decide(s, id, s.owner.as)).rejects.toThrow(/impersonat/i);
    expect((await row(s, id))?.status).toBe("PENDING");
  });

  test("an impersonated approver is refused", async () => {
    const s = await deal("dec_imp");
    const id = await request(s);
    await impersonate(s, s.approver);
    await expect(decide(s, id)).rejects.toThrow(/impersonat/i);
  });

  test("a rejection records the decision and ends the request; a decided request cannot be decided again", async () => {
    const s = await deal("dec_reject");
    const id = await request(s);
    await decide(s, id, s.approver.as, "REJECTED");
    expect((await row(s, id))?.status).toBe("REJECTED");
    await expect(decide(s, id)).rejects.toThrow(/already/i);
  });

  test("approving is refused while the switch is on (a rejection stays available)", async () => {
    const s = await deal("dec_dark");
    const id = await request(s);
    pilot.balanceDisabled = true;
    expect((await refusalDataOf(decide(s, id)))?.code).toBe("CASH_BALANCE_APPROVAL_UNAVAILABLE");
    await decide(s, id, s.approver.as, "REJECTED");
    expect((await row(s, id))?.status).toBe("REJECTED");
  });

  test("approval is refused when the deal's terms changed after the request", async () => {
    const s = await deal("dec_stale");
    const id = await request(s);
    await s.t.run((ctx) => ctx.db.patch(s.quoteId, { vehiclePrice: 21000 }));
    await expect(decide(s, id)).rejects.toThrow(/changed/i);
    expect((await row(s, id))?.status).toBe("PENDING");
  });

  test("a replay of the same decision under the same key is harmless", async () => {
    const s = await deal("dec_replay");
    const id = await request(s);
    const idempotencyKey = key();
    const args = { orgId: s.orgId, approvalId: id, status: "APPROVED" as const, idempotencyKey };
    await s.approver.as.mutation(api.cashSaleBalanceApprovals.decideBalanceApproval, args);
    await s.approver.as.mutation(api.cashSaleBalanceApprovals.decideBalanceApproval, args);
    expect((await row(s, id))?.status).toBe("APPROVED");
  });

  test("an id from another organization is refused", async () => {
    const s = await deal("dec_tenancy");
    const id = await request(s);
    const otherOrg = await s.t.run(async (ctx) => {
      const orgId = await ctx.db.insert("organizations", { name: "Other", createdAt: Date.now() });
      const roleId = await ctx.db.insert("roles", { orgId, name: "Manager", permissions: [PERMISSIONS.APPROVE_REQUESTS] });
      await ctx.db.insert("memberships", { orgId, userId: s.approver.userId, roleId });
      return orgId;
    });
    await expect(s.approver.as.mutation(api.cashSaleBalanceApprovals.decideBalanceApproval, {
      orgId: otherOrg, approvalId: id, status: "APPROVED", idempotencyKey: key(),
    })).rejects.toThrow();
    expect((await row(s, id))?.status).toBe("PENDING");
  });
});

describe("SCRUM-968 balance approval: cancel", () => {
  const cancel = (s: SeededCashApplicationDeal, id: Id<"cashSaleBalanceApprovals">, as = s.salesperson.as, reason = "Customer paid in full") =>
    as.mutation(api.cashSaleBalanceApprovals.cancelBalanceApproval, { orgId: s.orgId, approvalId: id, reason, idempotencyKey: key() });

  test("the requester cancels a pending request, with a reason, and it is recorded", async () => {
    const s = await deal("can_ok");
    const id = await request(s);
    await cancel(s, id);
    expect(await row(s, id)).toMatchObject({ status: "CANCELLED", cancelledBy: s.salesperson.userId, cancelledReason: "Customer paid in full" });
  });

  test("an approved, unconsumed approval can be cancelled; a consumed or already cancelled one cannot", async () => {
    const s = await deal("can_approved");
    const id = await request(s);
    await decide(s, id);
    await cancel(s, id);
    expect((await row(s, id))?.status).toBe("CANCELLED");
    await expect(cancel(s, id)).rejects.toThrow(/only a pending or approved/i);
    const other = await request(s);
    await s.t.run((ctx) => ctx.db.patch(other, { status: "CONSUMED" }));
    await expect(cancel(s, other)).rejects.toThrow(/only a pending or approved/i);
  });

  test("a reason is required, and a stranger without either permission is refused", async () => {
    const s = await deal("can_guard");
    const id = await request(s);
    await expect(cancel(s, id, s.salesperson.as, "  ")).rejects.toThrow(/reason/i);
    await expect(cancel(s, id, s.accountant.as)).rejects.toThrow();
    expect((await row(s, id))?.status).toBe("PENDING");
  });

  test("an impersonated session never cancels", async () => {
    const s = await deal("can_imp");
    const id = await request(s);
    await impersonate(s, s.salesperson);
    await expect(cancel(s, id)).rejects.toThrow(/impersonat/i);
  });

  test("F3: once the vehicle is handed over the approval cannot be cancelled, so finalize stays reachable", async () => {
    const s = await deal("can_handed");
    const id = await request(s); await decide(s, id);
    await s.t.run((ctx) => ctx.db.patch(s.applicationId, { vehicleHandoverAt: Date.now() }));
    expect((await refusalDataOf(cancel(s, id)))?.code).toBe("CASH_BALANCE_APPROVAL_LOCKED_AFTER_HANDOVER");
    expect((await refusalDataOf(cancel(s, id, s.owner.as)))?.code).toBe("CASH_BALANCE_APPROVAL_LOCKED_AFTER_HANDOVER");
    expect((await row(s, id))?.status).toBe("APPROVED");
  });

  test("cancelling stays available while the switch is on, so a stranded approval can always be withdrawn", async () => {
    const s = await deal("can_dark");
    const id = await request(s);
    pilot.balanceDisabled = true;
    await cancel(s, id);
    expect((await row(s, id))?.status).toBe("CANCELLED");
  });
});

describe("SCRUM-968 balance approval: every id is proven to belong to the caller's organization (F1)", () => {
  const NOT_FOUND = /Balance approval or application not found/;
  /** A second organization in which the approver user holds both permissions, so only tenancy can refuse the call. */
  async function otherOrgOf(s: SeededCashApplicationDeal) {
    return s.t.run(async (ctx) => {
      const orgId = await ctx.db.insert("organizations", { name: "Other", createdAt: Date.now() });
      const permissions = [PERMISSIONS.APPROVE_REQUESTS, PERMISSIONS.CREATE_FINANCE_APPLICATION];
      await ctx.db.insert("memberships", { orgId, userId: s.approver.userId, roleId: await ctx.db.insert("roles", { orgId, name: "Manager", permissions }) });
      return orgId;
    });
  }

  test("request: another organization's application id is refused and no approval is written", async () => {
    const s = await deal("ten_request");
    const orgId = await otherOrgOf(s);
    await expect(s.approver.as.mutation(api.cashSaleBalanceApprovals.requestBalanceApproval, {
      orgId, applicationId: s.applicationId, reason: "Pays on delivery", idempotencyKey: key(),
    })).rejects.toThrow(NOT_FOUND);
    expect(await s.t.run((ctx) => ctx.db.query("cashSaleBalanceApprovals").collect())).toHaveLength(0);
  });


  // The application moves into the caller's organization so only the approval row's own tenancy check can refuse.
  test("decide: another organization's approval row is refused on the row's own organization", async () => {
    const s = await deal("ten_decide");
    const id = await request(s);
    const orgId = await otherOrgOf(s);
    await s.t.run((ctx) => ctx.db.patch(s.applicationId, { orgId }));
    await expect(s.approver.as.mutation(api.cashSaleBalanceApprovals.decideBalanceApproval, {
      orgId, approvalId: id, status: "APPROVED", idempotencyKey: key(),
    })).rejects.toThrow(NOT_FOUND);
    expect((await row(s, id))?.status).toBe("PENDING");
  });

  test("cancel: another organization's approval row is refused on the row's own organization", async () => {
    const s = await deal("ten_cancel");
    const id = await request(s);
    const orgId = await otherOrgOf(s);
    await s.t.run((ctx) => ctx.db.patch(s.applicationId, { orgId }));
    await expect(s.approver.as.mutation(api.cashSaleBalanceApprovals.cancelBalanceApproval, {
      orgId, approvalId: id, reason: "not mine", idempotencyKey: key(),
    })).rejects.toThrow(NOT_FOUND);
    expect((await row(s, id))?.status).toBe("PENDING");
  });
});

describe("SCRUM-968 completion gates (G1, G2, G4): a cash application closes with an approved unpaid balance", () => {
  const DEPOSIT_MINOR = 5_000_000;
  const BALANCE_MINOR = 15_000_000;
  const PRICE_MINOR = 20_000_000;

  /** The deal passes every `finalizeDeal` precondition (handover, expected payment, no-cost closeout) except the balance. */
  async function ready(s: SeededCashApplicationDeal, opts: { handover?: boolean } = {}) {
    await s.t.run((ctx) => ctx.db.patch(s.applicationId, {
      vehicleHandoverAt: opts.handover === false ? undefined : Date.now(),
      expectedPaymentMethod: "CASH",
    }));
    const args = { orgId: s.orgId, applicationId: s.applicationId };
    const expectedVersion = await s.salesperson.as.mutation(api.cashDealCloseout.declareNoCosts, args);
    await s.approver.as.mutation(api.cashDealCloseout.confirmNoCosts, { ...args, expectedVersion });
  }
  const finalize = (s: SeededCashApplicationDeal) =>
    s.owner.as.mutation(api.applications.finalizeDeal, { orgId: s.orgId, applicationId: s.applicationId, idempotencyKey: key() });
  /** Reaches the completion gate itself: only the CUSTOMER_BALANCE_COVERED check is set aside, every other readiness check runs. */
  const finalizeAtGate = (s: SeededCashApplicationDeal) => {
    readiness.skipReadiness = true;
    return finalize(s);
  };

  test("closing readiness refuses an uncovered balance first, with its own code, and writes nothing", async () => {
    // finalize needs a handover, so the code is the after-handover one (A5); the pre-handover text is in scrum968FlipBlockers.
    const s = await deal("gate_readiness_first");
    await ready(s);
    const before = await counts(s);
    expect((await refusalDataOf(finalize(s)))?.code).toBe("CUSTOMER_BALANCE_NOT_COVERED_AFTER_HANDOVER");
    expect(await counts(s)).toEqual(before);
  });
  const approved = async (s: SeededCashApplicationDeal) => {
    const id = await request(s);
    await decide(s, id);
    return id;
  };
  const counts = (s: SeededCashApplicationDeal) => s.t.run(async (ctx) => ({
    sales: (await ctx.db.query("sales").collect()).length,
    receivables: (await ctx.db.query("receivableDocuments").collect()).length,
    journals: (await ctx.db.query("journalEntries").collect()).length,
    transactions: (await ctx.db.query("transactions").collect()).length,
  }));

  test("the shipped state: an unpaid balance is refused with the SCRUM-802 code even when an approval row exists", async () => {
    const s = await deal("gate_dark");
    const id = await approved(s);
    await ready(s);
    pilot.balanceDisabled = true;
    const before = await counts(s);
    expect((await refusalDataOf(finalizeAtGate(s)))?.code).toBe("CASH_SALE_BALANCE_UNPAID_REFUSED");
    expect(await counts(s)).toEqual(before);
    expect((await row(s, id))?.status).toBe("APPROVED");
  });

  test("G1: with the switch off and no approval, an unpaid balance is refused before any write", async () => {
    const s = await deal("gate_none");
    await ready(s);
    const before = await counts(s);
    expect((await refusalDataOf(finalizeAtGate(s)))?.code).toBe("CASH_BALANCE_APPROVAL_INVALID");
    expect(await counts(s)).toEqual(before);
  });

  test("G1+G4: an approved balance closes the deal, is consumed once, and the invoice stays open for exactly the balance", async () => {
    const s = await deal("gate_ok");
    const id = await approved(s);
    await ready(s);
    await finalize(s);

    const sale = (await s.t.run((ctx) => ctx.db.query("sales").collect()))[0];
    expect(sale).toMatchObject({ status: "COMPLETED", cashBalanceApprovalId: id });
    expect(await row(s, id)).toMatchObject({ status: "CONSUMED", consumedBySaleId: sale._id });

    const invoice = await s.t.run((ctx) => ctx.db.get(sale.canonicalReceivableDocumentId!));
    expect(invoice).toMatchObject({ originalAmountMinor: PRICE_MINOR, status: "PARTIALLY_PAID" });
    // Due on the promised day, not on the sale date.
    const app = await s.t.run((ctx) => ctx.db.get(s.applicationId));
    expect(invoice?.dueDate).toBe(app?.expectedPaymentDate);
    const allocated = await s.t.run(async (ctx) =>
      (await ctx.db.query("paymentAllocations").collect()).filter((a) => a.receivableDocumentId === invoice?._id).reduce((n, a) => n + a.amountMinor, 0));
    expect(allocated).toBe(DEPOSIT_MINOR);
    expect(PRICE_MINOR - allocated).toBe(BALANCE_MINOR);
  });

  // R23: `assertApplicationOpen` keeps a request away from an application that is not an open APPROVED one; one test per disjunct.
  const rowCount = (s: SeededCashApplicationDeal) => s.t.run(async (ctx) => (await ctx.db.query("cashSaleBalanceApprovals").collect()).length);
  test("a request is refused unless the application is APPROVED: an application still under review has no balance request", async () => {
    const s = await deal("req_not_approved");
    await s.t.run((ctx) => ctx.db.patch(s.applicationId, { status: "UNDER_REVIEW" }));
    expect((await refusalDataOf(request(s)))?.code).toBe("CASH_BALANCE_APPROVAL_OUT_OF_SCOPE");
    expect(await rowCount(s)).toBe(0);
  });

  test("a request is refused once the application has been finalized, even if its status reads APPROVED", async () => {
    const s = await deal("req_finalized");
    await approved(s); await ready(s); await finalize(s);
    const rowsBefore = await rowCount(s);
    await s.t.run((ctx) => ctx.db.patch(s.applicationId, { status: "APPROVED" }));
    expect((await s.t.run((ctx) => ctx.db.get(s.applicationId)))?.finalizedSaleId).toBeDefined();
    expect((await refusalDataOf(request(s)))?.code).toBe("CASH_BALANCE_APPROVAL_OUT_OF_SCOPE");
    expect(await rowCount(s)).toBe(rowsBefore);
  });

  test("F5: the backstop demands EXACTLY the approved balance on the invoice: one minor unit above or below is refused", async () => {
    const s = await deal("gate_backstop");
    await approved(s); await ready(s); await finalize(s);
    const sale = (await s.t.run((ctx) => ctx.db.query("sales").collect()))[0];
    const receivableId = sale.canonicalReceivableDocumentId!;
    const { assertCashSaleInvoiceFullyPaid } = await import("./utils/cashSalePilotGate");
    const judge = (approvedBalanceMinor: number) =>
      s.t.run((ctx) => assertCashSaleInvoiceFullyPaid(ctx, { financingType: "CASH", saleReceivableId: receivableId, approvedBalanceMinor }));
    await judge(BALANCE_MINOR); // exact: allowed
    expect((await refusalDataOf(judge(BALANCE_MINOR + 1)))?.code).toBe("CASH_BALANCE_APPROVAL_INVALID");
    expect((await refusalDataOf(judge(BALANCE_MINOR - 1)))?.code).toBe("CASH_BALANCE_APPROVAL_INVALID");
  });

  test("F4: an approval requested with no treatment still covers a finalize that states APPLY_TO_DEALER_AMOUNT; a different treatment does not", async () => {
    const s = await deal("gate_treatment");
    const id = await approved(s); await ready(s);
    const finalizeWith = (treatment: "APPLY_TO_DEALER_AMOUNT" | "REFUND_TO_CUSTOMER") =>
      s.owner.as.mutation(api.applications.finalizeDeal, {
        orgId: s.orgId, applicationId: s.applicationId, idempotencyKey: key(), depositResolution: { treatment },
      });
    const before = await counts(s);
    await expect(finalizeWith("REFUND_TO_CUSTOMER")).rejects.toThrow();
    expect(await counts(s)).toEqual(before);
    expect((await row(s, id))?.status).toBe("APPROVED");
    await finalizeWith("APPLY_TO_DEALER_AMOUNT");
    expect((await row(s, id))?.status).toBe("CONSUMED");
  });

  test("G4: the legacy IN row records what was paid, never the approved balance", async () => {
    const s = await deal("gate_in_row");
    await approved(s); await ready(s); await finalize(s);
    const rows = await s.t.run((ctx) => ctx.db.query("transactions").collect());
    const sale = rows.find((r) => r.category === "VEHICLE_SALE");
    // 20,000 price - 5,000 already booked as the deposit's own row - 15,000 owed = nothing new received at the sale.
    expect(sale).toMatchObject({ type: "IN", amount: 0, grossTransactionValueAmount: 20000, recognizedRevenueAmount: 20000 });
  });

  test("an approval is used once: closing again returns the same sale and consumes nothing more", async () => {
    const s = await deal("gate_once");
    const id = await approved(s);
    await ready(s);
    const first = await finalize(s);
    expect(await finalize(s)).toBe(first);
    expect((await s.t.run((ctx) => ctx.db.query("sales").collect())).length).toBe(1);
    expect(await row(s, id)).toMatchObject({ status: "CONSUMED", consumedBySaleId: first });
  });

  test("G1: terms changed after approval (another deposit arrived) refuses and writes nothing", async () => {
    const s = await deal("gate_stale");
    const id = await approved(s);
    await s.owner.as.mutation(api.deposits.create, { orgId: s.orgId, quoteId: s.quoteId, amount: 1000, method: "CASH", idempotencyKey: key() });
    await ready(s);
    const before = await counts(s);
    expect((await refusalDataOf(finalizeAtGate(s)))?.code).toBe("CASH_BALANCE_APPROVAL_INVALID");
    expect(await counts(s)).toEqual(before);
    expect((await row(s, id))?.status).toBe("APPROVED");
  });

  test("G1: a changed promised date voids the approval", async () => {
    const s = await deal("gate_date");
    const id = await approved(s);
    await ready(s);
    await s.t.run((ctx) => ctx.db.patch(s.applicationId, { expectedPaymentDate: Date.now() + 30 * DAY }));
    expect((await refusalDataOf(finalizeAtGate(s)))?.code).toBe("CASH_BALANCE_APPROVAL_INVALID");
    expect((await row(s, id))?.status).toBe("APPROVED");
  });

  test("G1: a rejected, cancelled or superseded approval never covers a balance", async () => {
    for (const status of ["REJECTED", "CANCELLED", "SUPERSEDED"] as const) {
      const s = await deal(`gate_${status}`);
      const id = await approved(s);
      await ready(s);
      await s.t.run((ctx) => ctx.db.patch(id, { status }));
      expect((await refusalDataOf(finalizeAtGate(s)))?.code, status).toBe("CASH_BALANCE_APPROVAL_INVALID");
    }
  });

  test("G1: two APPROVED rows for one application (a broken invariant) honour neither", async () => {
    const s = await deal("gate_two");
    const id = await approved(s);
    await ready(s);
    await s.t.run(async (ctx) => {
      const { _id, _creationTime, ...copy } = (await ctx.db.get(id))!;
      void _id; void _creationTime;
      await ctx.db.insert("cashSaleBalanceApprovals", copy);
    });
    expect((await refusalDataOf(finalizeAtGate(s)))?.code).toBe("CASH_BALANCE_APPROVAL_INVALID");
  });

  test("validity: AFTER handover a passed promise no longer voids the approval, so the deal can still close (the handover-side voiding is pinned in the handover suite)", async () => {
    const yesterday = Date.now() - 2 * DAY;
    const after = await deal("gate_expired_after");
    const idAfter = await approved(after);
    await ready(after);
    await after.t.run(async (ctx) => {
      await ctx.db.patch(after.applicationId, { expectedPaymentDate: yesterday });
      await ctx.db.patch(idAfter, { promisedDate: yesterday });
    });
    await finalize(after);
    expect((await row(after, idAfter))?.status).toBe("CONSUMED");
  });

  test("a fully paid deal needs no approval and never consumes one", async () => {
    const s = await deal("gate_paid", { depositJod: 20000 });
    await ready(s);
    await finalize(s);
    const sale = (await s.t.run((ctx) => ctx.db.query("sales").collect()))[0];
    expect(sale?.cashBalanceApprovalId).toBeUndefined();
  });

  test("G2: a balance on any line of a several-vehicle completion is refused with its own code", async () => {
    const s = await deal("gate_multi");
    await approved(s);
    const second = await s.t.run((ctx) => ctx.db.insert("vehicles", {
      orgId: s.orgId, vin: "VIN968multi2", make: "Toyota", model: "Corolla", year: 2024, mileage: 0, color: "Black", fuelType: "Petrol",
      transmission: "Automatic", sellingPrice: 8000, status: "AVAILABLE", sourceType: "STOCK", purchasePrice: 6000, landedCostTotal: 0,
    } as never));
    const { completeSalesForLineItems } = await import("./utils/saleCompletion");
    const attempt = s.t.run((ctx) => completeSalesForLineItems(ctx, {
      orgId: s.orgId, quoteId: s.quoteId, applicationId: s.applicationId, customerId: s.customerId, salespersonId: s.salesperson.userId,
      saleDate: Date.now(), financingType: "CASH", actorId: s.owner.userId,
      vehicleItems: [{ vehicleId: s.vehicleId, unitPrice: 12000 }, { vehicleId: second, unitPrice: 8000 }],
    }));
    expect((await refusalDataOf(attempt))?.code).toBe("CASH_BALANCE_SINGLE_VEHICLE_ONLY");
    expect((await s.t.run((ctx) => ctx.db.query("sales").collect())).length).toBe(0);
  });
});