// NON-PILOT-CERTIFYING: turns the balance switch off through test-utils/pilotSwitchMock.ts to exercise the dark path; every other switch keeps its shipped value.
/**
 * SCRUM-968 PR 2 round 2: the two read-only cash-balance queries the screens are wired to.
 *   G1 cashBalanceViews.cashBalanceApplicationView   one application's server terms, latest approval, verdict, caller's actions
 *   G2 cashBalanceViews.listCashBalancePendingApprovals   the approver's paginated inbox with the caller's decision mode
 *
 * Money literals are minor units (JOD, 3 decimals). Evidence boundary: convex-test (serialized; proves rules, not OCC).
 * Ruling: SCRUM-968#c26604.
 */
import { beforeEach, describe, expect, test, vi } from "vitest";
import { seedCashApplicationDeal, type SeededCashApplicationDeal } from "../test-utils/cashApplicationDealFixture";
import { refusalDataOf } from "../test-utils/financedDealFixture";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { PERMISSIONS } from "./utils/permissions";

const pilot = vi.hoisted(() => ({ balanceDisabled: false }));
vi.mock("./utils/saleDebtContainment", async (importOriginal) =>
  (await import("../test-utils/pilotSwitchMock")).saleDebtSwitchModule(await importOriginal(), pilot));
vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }), check: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

const MODULES = import.meta.glob("./**/*.*s");
const DAY = 86_400_000;
let counter = 0;
const key = () => `k968w-${++counter}`;
beforeEach(() => { pilot.balanceDisabled = false; });

type Deal = SeededCashApplicationDeal;
const deal = (tag: string, opts: { salespersonIsOwner?: boolean } = {}) => seedCashApplicationDeal(tag, MODULES, opts);
const setDate = (s: Deal, date = Date.now() + 14 * DAY) =>
  s.t.run((ctx) => ctx.db.patch(s.applicationId, { expectedPaymentDate: date, expectedPaymentMethod: "CASH" }));
const view = (s: Deal, as: Deal["owner"] = s.salesperson) =>
  as.as.query(api.cashBalanceViews.cashBalanceApplicationView, { orgId: s.orgId, applicationId: s.applicationId });
const inbox = (s: Deal, as: Deal["owner"] = s.approver, numItems = 25) =>
  as.as.query(api.cashBalanceViews.listCashBalancePendingApprovals, { orgId: s.orgId, paginationOpts: { numItems, cursor: null } });
const request = (s: Deal, as: Deal["owner"] = s.salesperson) =>
  as.as.mutation(api.cashSaleBalanceApprovals.requestBalanceApproval, {
    orgId: s.orgId, applicationId: s.applicationId, reason: "Customer pays the balance on delivery", idempotencyKey: key(),
  });
const decide = (s: Deal, approvalId: Id<"cashSaleBalanceApprovals">, status: "APPROVED" | "REJECTED" = "APPROVED") =>
  s.approver.as.mutation(api.cashSaleBalanceApprovals.decideBalanceApproval, { orgId: s.orgId, approvalId, status, idempotencyKey: key() });
const handover = async (s: Deal) => {
  const economicsStamp = await s.owner.as.query(api.applications.handoverStamp, { orgId: s.orgId, applicationId: s.applicationId });
  return s.salesperson.as.mutation(api.applications.registerVehicleHandover, {
    orgId: s.orgId, applicationId: s.applicationId, economicsStamp: economicsStamp ?? undefined,
  });
};
const refused = async (p: Promise<unknown>) => { await expect(p).rejects.toThrow(); };
async function otherOrgMember(s: Deal, as: Deal["owner"], permissions: string[]) {
  return await s.t.run(async (ctx) => {
    const orgId = await ctx.db.insert("organizations", { name: "Other org", createdAt: Date.now() });
    const roleId = await ctx.db.insert("roles", { orgId, name: "R", permissions });
    await ctx.db.insert("memberships", { orgId, userId: as.userId, roleId });
    return orgId;
  });
}

describe("G1: cashBalanceApplicationView", () => {
  test("needs view:sales: a member without it and a stranger are refused", async () => {
    const s = await deal("g1_auth");
    await s.t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", { clerkId: "g1_bare", email: "b@e.com", name: "Bare" });
      const roleId = await ctx.db.insert("roles", { orgId: s.orgId, name: "Bare", permissions: [] });
      await ctx.db.insert("memberships", { orgId: s.orgId, userId, roleId });
    });
    const bare = s.t.withIdentity({ subject: "g1_bare", clerkId: "g1_bare" });
    await refused(bare.query(api.cashBalanceViews.cashBalanceApplicationView, { orgId: s.orgId, applicationId: s.applicationId }));
    await refused(s.t.withIdentity({ subject: "stranger" }).query(api.cashBalanceViews.cashBalanceApplicationView, { orgId: s.orgId, applicationId: s.applicationId }));
  });

  test("the terms are the server's own: invoice, deposits applied and balance, with nothing recomputed by the caller", async () => {
    const s = await deal("g1_terms");
    await setDate(s);
    const result = await view(s);
    expect(result).toMatchObject({
      applicationId: s.applicationId, approvalAvailable: true, handedOver: false, latest: null, canCancel: false,
      terms: { currency: "JOD", invoiceMinor: s.priceJod * 1000, appliedMinor: s.depositJod * 1000, balanceMinor: (s.priceJod - s.depositJod) * 1000 },
    });
    expect(result?.promisedDate).not.toBeNull();
    expect(JSON.stringify(result)).not.toMatch(/purchasePrice|costPrice|"cost/i);
  });

  test("the salesperson may request, the approver (no create:finance_application) may not, and nothing may while the date is missing", async () => {
    const s = await deal("g1_can_request");
    expect((await view(s))?.canRequest).toBe(false);
    await setDate(s);
    expect((await view(s))?.canRequest).toBe(true);
    expect((await view(s, s.approver))?.canRequest).toBe(false);
  });

  test("with the balance switch on its shipped value the view says unavailable and offers no request", async () => {
    const s = await deal("g1_dark");
    await setDate(s);
    pilot.balanceDisabled = true;
    expect(await view(s)).toMatchObject({ approvalAvailable: false, canRequest: false });
  });

  test("a PENDING request shows its row and verdict, the requester may cancel, and an approval shows who decided", async () => {
    const s = await deal("g1_latest");
    await setDate(s);
    const id = await request(s);
    const pending = await view(s);
    expect(pending).toMatchObject({ canRequest: true, canCancel: true });
    expect(pending?.latest).toMatchObject({
      approvalId: id, status: "PENDING", validity: "VALID", decidedAt: null, selfApprovedAsOwner: false,
      balanceMinor: (s.priceJod - s.depositJod) * 1000, reason: "Customer pays the balance on delivery",
    });
    expect(pending?.latest?.requestedByName).toEqual(expect.any(String));
    await decide(s, id);
    const approved = await view(s);
    expect(approved?.latest).toMatchObject({ status: "APPROVED", validity: "VALID" });
    expect(approved?.latest?.decidedByName).toEqual(expect.any(String));
    expect(approved?.latest?.decidedAt).not.toBeNull();
    // A person with no part in the request who may not approve cannot cancel; the approver may.
    expect((await view(s, s.accountant))?.canCancel).toBe(false);
    expect((await view(s, s.approver))?.canCancel).toBe(true);
  });

  test("a changed promised date makes the live approval say DATE_CHANGED", async () => {
    const s = await deal("g1_verdict");
    await setDate(s);
    await decide(s, await request(s));
    await setDate(s, Date.now() + 40 * DAY);
    expect((await view(s))?.latest?.validity).toBe("DATE_CHANGED");
  });

  test("after handover the live approval can no longer be cancelled from the screen", async () => {
    const s = await deal("g1_handover");
    await setDate(s);
    await decide(s, await request(s));
    await handover(s);
    expect(await view(s)).toMatchObject({ handedOver: true, canCancel: false, canRequest: false });
  });

  test("an application of another organisation is null", async () => {
    const s = await deal("g1_cross");
    const orgB = await otherOrgMember(s, s.salesperson, [PERMISSIONS.VIEW_SALES]);
    expect(await s.salesperson.as.query(api.cashBalanceViews.cashBalanceApplicationView, { orgId: orgB, applicationId: s.applicationId })).toBeNull();
  });
});

describe("G2: listCashBalancePendingApprovals", () => {
  test("needs approve:requests: the salesperson, the accountant and a stranger are refused", async () => {
    const s = await deal("g2_auth");
    await refused(inbox(s, s.salesperson));
    await refused(inbox(s, s.accountant));
    await refused(s.t.withIdentity({ subject: "stranger" }).query(api.cashBalanceViews.listCashBalancePendingApprovals, { orgId: s.orgId, paginationOpts: { numItems: 5, cursor: null } }));
  });

  test("an independent approver sees the pending request with its terms and may decide it; a decided one leaves the inbox", async () => {
    const s = await deal("g2_rows");
    await setDate(s);
    expect((await inbox(s)).page).toEqual([]);
    const id = await request(s);
    const result = await inbox(s);
    expect(result.page).toHaveLength(1);
    expect(result.page[0]).toMatchObject({
      approvalId: id, decisionMode: "MAY_DECIDE", approvalAvailable: true, currency: "JOD",
      invoiceMinor: s.priceJod * 1000, appliedMinor: s.depositJod * 1000, balanceMinor: (s.priceJod - s.depositJod) * 1000,
      reason: "Customer pays the balance on delivery",
    });
    expect(result.page[0].customerName).toEqual(expect.any(String));
    expect(result.page[0].vehicleLabel).toEqual(expect.any(String));
    expect(result.page[0].requestedByName).toEqual(expect.any(String));
    expect(JSON.stringify(result)).not.toMatch(/purchasePrice|costPrice|"cost/i);
    await decide(s, id);
    expect((await inbox(s)).page).toEqual([]);
  });

  test("the owner on his own deal is OWNER_SELF, and an approver who is the requester is OWN_REQUEST", async () => {
    const own = await deal("g2_owner", { salespersonIsOwner: true });
    await setDate(own);
    await request(own, own.owner);
    expect((await inbox(own, own.owner)).page[0].decisionMode).toBe("OWNER_SELF");
    // The same row seen by an independent approver is an ordinary decision.
    expect((await inbox(own, own.approver)).page[0].decisionMode).toBe("MAY_DECIDE");

    const s = await deal("g2_own_request");
    await setDate(s);
    const id = await request(s);
    await s.t.run((ctx) => ctx.db.patch(id, { requestedBy: s.approver.userId }));
    expect((await inbox(s)).page[0].decisionMode).toBe("OWN_REQUEST");
  });

  test("with the switch on its shipped value the inbox still lists the request but marks approval unavailable", async () => {
    const s = await deal("g2_dark");
    await setDate(s);
    await request(s);
    pilot.balanceDisabled = true;
    expect((await inbox(s)).page[0]).toMatchObject({ approvalAvailable: false });
  });

  test("another organisation's inbox never shows this organisation's request", async () => {
    const s = await deal("g2_cross");
    await setDate(s);
    await request(s);
    const orgB = await otherOrgMember(s, s.approver, [PERMISSIONS.APPROVE_REQUESTS]);
    const result = await s.approver.as.query(api.cashBalanceViews.listCashBalancePendingApprovals, { orgId: orgB, paginationOpts: { numItems: 25, cursor: null } });
    expect(result.page).toEqual([]);
    expect((await inbox(s)).page).toHaveLength(1);
  });

  // SCRUM-968 flip blocker 4 (SCRUM-968#c26604): the screen may not offer what the server refuses, nor hide what it admits.
  test("an impersonated approver is shown SESSION_REFUSED on every row, as the decision refuses that session", async () => {
    const s = await deal("g2_imp");
    await setDate(s);
    await request(s);
    expect((await inbox(s)).page[0].decisionMode).toBe("MAY_DECIDE");
    await s.t.run(async (ctx) => {
      const grantId = await ctx.db.insert("impersonationGrants", {
        actorUserId: s.approver.userId, targetUserId: s.approver.userId, orgId: s.orgId, membershipId: s.approver.membershipId,
        reason: "SCRUM-968 regression", grantedAt: Date.now(), expiresAt: Date.now() + 60_000,
      });
      await ctx.db.patch(s.approver.membershipId, { impersonationGrantId: grantId });
    });
    expect((await inbox(s)).page.every((row) => row.decisionMode === "SESSION_REFUSED")).toBe(true);
  });

  test("the system owner is offered the request without create:finance_application on his role, as the door admits him", async () => {
    const s = await deal("g1_owner_request", { salespersonIsOwner: true });
    await setDate(s);
    await s.t.run(async (ctx) => {
      const membership = (await ctx.db.query("memberships").collect()).find((m) => m._id === s.owner.membershipId)!;
      await ctx.db.patch(membership.roleId, { permissions: [PERMISSIONS.VIEW_SALES] });
    });
    expect((await view(s, s.owner))?.canRequest).toBe(true);
  });

  test("the page size is clamped to the cap and a bad size does not throw", async () => {
    const s = await deal("g2_page");
    await setDate(s);
    await request(s);
    expect((await inbox(s, s.approver, 1_000_000)).page).toHaveLength(1);
    expect((await inbox(s, s.approver, Number.NaN)).page).toHaveLength(1);
    expect((await inbox(s, s.approver, 1)).isDone).toBe(true);
  });
});
