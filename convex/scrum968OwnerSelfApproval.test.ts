/**
 * SCRUM-968 PR 1 (owner ruling c26609): for CASH deals only, the system OWNER, on a normal (not impersonated) session,
 * may approve his own application and confirm his own no-cost closeout; each self-approval is recorded on the row and in
 * a distinct audit action. A manager keeps the four-eyes rule on cash deals; a financed deal keeps it for everyone.
 *
 * Evidence boundary: convex-test (serializes everything), so this proves the rules, not OCC.
 */
import { describe, expect, test, vi } from "vitest";
import { seedCashApplicationDeal, type SeededCashApplicationDeal } from "../test-utils/cashApplicationDealFixture";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { PERMISSIONS } from "./utils/permissions";

vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }), check: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

const MODULES = import.meta.glob("./**/*.*s");
type Deal = SeededCashApplicationDeal;
type Actor = Deal["owner"];

/** An application the salesperson is about to see approved: UNDER_REVIEW, salesperson = the given actor. */
async function reviewDeal(tag: string, salesperson: "owner" | "manager") {
  const s = await seedCashApplicationDeal(tag, MODULES, { salespersonIsOwner: salesperson === "owner" });
  if (salesperson === "manager") {
    await s.t.run(async (ctx) => {
      await ctx.db.patch(s.approver.roleId, {
        permissions: [PERMISSIONS.VIEW_SALES, PERMISSIONS.APPROVE_REQUESTS, PERMISSIONS.VIEW_FINANCE,
          PERMISSIONS.CREATE_FINANCE_APPLICATION, PERMISSIONS.VIEW_FINANCE_APPLICATIONS, PERMISSIONS.APPROVE_FINANCE_APPLICATION],
      });
      await ctx.db.patch(s.applicationId, { salespersonId: s.approver.userId });
    });
  }
  return s;
}
const toUnderReview = (s: Deal) => s.t.run((ctx) => ctx.db.patch(s.applicationId, { status: "UNDER_REVIEW" }));
const approve = (s: Deal, as: Actor) =>
  as.as.mutation(api.applications.updateStatus, { orgId: s.orgId, applicationId: s.applicationId, status: "APPROVED" });
const app = (s: Deal) => s.t.run((ctx) => ctx.db.get(s.applicationId));
const audits = (s: Deal, action: string) =>
  s.t.run(async (ctx) => (await ctx.db.query("adminAuditLog").collect()).filter((a) => a.action === action));
async function impersonate(s: Deal, actor: { membershipId: Id<"memberships">; userId: Id<"users"> }) {
  await s.t.run(async (ctx) => {
    const grantId = await ctx.db.insert("impersonationGrants", {
      actorUserId: actor.userId, targetUserId: actor.userId, orgId: s.orgId, membershipId: actor.membershipId,
      reason: "SCRUM-968 regression", grantedAt: Date.now(), expiresAt: Date.now() + 60_000,
    });
    await ctx.db.patch(actor.membershipId, { impersonationGrantId: grantId });
  });
}

describe("SCRUM-968 owner self-approval: application approval", () => {
  test("the owner may approve his own cash application: recorded on the row and in the audit log", async () => {
    const s = await reviewDeal("own_ok", "owner");
    await toUnderReview(s);
    await approve(s, s.owner);
    expect(await app(s)).toMatchObject({ status: "APPROVED", approvedBy: s.owner.userId, approvedAsOwnerSelf: true });
    expect(await audits(s, "APPROVE_OWN_CASH_APPLICATION")).toHaveLength(1);
  });

  test("an approval by someone else is not marked as a self-approval", async () => {
    const s = await reviewDeal("own_other", "owner");
    await toUnderReview(s);
    await s.t.run((ctx) => ctx.db.patch(s.applicationId, { salespersonId: s.salesperson.userId === s.owner.userId ? s.approver.userId : s.salesperson.userId }));
    await approve(s, s.owner);
    expect((await app(s))?.approvedAsOwnerSelf).toBeUndefined();
    expect(await audits(s, "APPROVE_OWN_CASH_APPLICATION")).toHaveLength(0);
  });

  test("a manager still cannot approve his own cash application", async () => {
    const s = await reviewDeal("mgr_cash", "manager");
    await toUnderReview(s);
    await expect(approve(s, s.approver)).rejects.toThrow(/cannot approve your own application/i);
    expect((await app(s))?.status).toBe("UNDER_REVIEW");
  });

  test("the owner cannot approve his own FINANCED application", async () => {
    const s = await reviewDeal("own_fin", "owner");
    await toUnderReview(s);
    await s.t.run((ctx) => ctx.db.patch(s.applicationId, { quoteModeAtSubmission: "CONFIGURED_FINANCE_COMPANY" }));
    await expect(approve(s, s.owner)).rejects.toThrow(/cannot approve your own application/i);
    expect((await app(s))?.status).toBe("UNDER_REVIEW");
  });

  test("an impersonated owner cannot approve his own application", async () => {
    const s = await reviewDeal("own_imp", "owner");
    await toUnderReview(s);
    await impersonate(s, s.owner);
    await expect(approve(s, s.owner)).rejects.toThrow();
    expect((await app(s))?.status).toBe("UNDER_REVIEW");
    expect(await audits(s, "APPROVE_OWN_CASH_APPLICATION")).toHaveLength(0);
  });
});

describe("SCRUM-968 owner self-approval: no-cost closeout confirmation", () => {
  const declare = (s: Deal, as: Actor) => as.as.mutation(api.cashDealCloseout.declareNoCosts, { orgId: s.orgId, applicationId: s.applicationId });
  const confirm = (s: Deal, as: Actor, expectedVersion: number) =>
    as.as.mutation(api.cashDealCloseout.confirmNoCosts, { orgId: s.orgId, applicationId: s.applicationId, expectedVersion });

  test("the owner may confirm his own no-cost closeout: recorded on the row and in the audit log", async () => {
    const s = await reviewDeal("nc_own", "owner");
    const version = await declare(s, s.owner);
    await confirm(s, s.owner, version);
    expect((await app(s))?.cashNoCostCloseout?.confirmation).toMatchObject({ by: s.owner.userId, selfConfirmedAsOwner: true });
    expect(await audits(s, "CONFIRM_OWN_CASH_DEAL_NO_COSTS")).toHaveLength(1);
    expect(await audits(s, "CONFIRM_CASH_DEAL_NO_COSTS")).toHaveLength(0);
  });

  test("a manager still cannot confirm his own no-cost closeout", async () => {
    const s = await reviewDeal("nc_mgr", "manager");
    const version = await declare(s, s.approver);
    await expect(confirm(s, s.approver, version)).rejects.toThrow(/independent approver/i);
    expect((await app(s))?.cashNoCostCloseout?.confirmation).toBeUndefined();
  });

  test("the owner cannot confirm his own no-cost closeout on a FINANCED deal", async () => {
    const s = await reviewDeal("nc_fin", "owner");
    const version = await declare(s, s.owner);
    await s.t.run((ctx) => ctx.db.patch(s.applicationId, { quoteModeAtSubmission: "CONFIGURED_FINANCE_COMPANY" }));
    await expect(confirm(s, s.owner, version)).rejects.toThrow();
    expect((await app(s))?.cashNoCostCloseout?.confirmation).toBeUndefined();
  });

  test("an impersonated owner cannot confirm his own no-cost closeout", async () => {
    const s = await reviewDeal("nc_imp", "owner");
    const version = await declare(s, s.owner);
    await impersonate(s, s.owner);
    await expect(confirm(s, s.owner, version)).rejects.toThrow(/independent approver/i);
    expect((await app(s))?.cashNoCostCloseout?.confirmation).toBeUndefined();
  });
});
