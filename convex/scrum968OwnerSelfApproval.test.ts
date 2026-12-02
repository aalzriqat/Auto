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
import { confirmedCashNoCostReadback } from "./utils/dealCostReadiness";

vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }), check: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

const MODULES = import.meta.glob("./**/*.*s");
type Deal = SeededCashApplicationDeal;
type Actor = Deal["owner"];

/** An application the salesperson is about to see approved: UNDER_REVIEW, salesperson = the given actor. */
async function reviewDeal(tag: string, salesperson: "owner" | "manager", opts: { depositJod?: number } = {}) {
  const s = await seedCashApplicationDeal(tag, MODULES, { salespersonIsOwner: salesperson === "owner", ...opts });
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

  test("a later approval by someone else clears a stale self-approval flag", async () => {
    const s = await reviewDeal("own_stale", "owner");
    await toUnderReview(s);
    await s.t.run((ctx) => ctx.db.patch(s.applicationId, {
      approvedAsOwnerSelf: true, salespersonId: s.salesperson.userId === s.owner.userId ? s.approver.userId : s.salesperson.userId,
    }));
    await approve(s, s.owner);
    expect(await app(s)).toMatchObject({ status: "APPROVED", approvedBy: s.owner.userId });
    expect((await app(s))?.approvedAsOwnerSelf).toBeUndefined();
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

  test("the owner cannot confirm his own no-cost closeout on a FINANCED deal: the closeout is a cash-deal door", async () => {
    const s = await reviewDeal("nc_fin", "owner");
    await declare(s, s.owner);
    await s.t.run((ctx) => ctx.db.patch(s.applicationId, { quoteModeAtSubmission: "CONFIGURED_FINANCE_COMPANY" }));
    await expect(confirm(s, s.owner, 1)).rejects.toThrow(/independent approver must confirm/i);
    expect((await app(s))?.cashNoCostCloseout?.confirmation).toBeUndefined();
  });

  // The population the `=== "CASH"` clause really protects: an application (and quote) with NO recorded mode. The closeout
  // treats it as a cash closeout (cashCloseoutApplies), so only the owner clause in confirmNoCosts keeps the owner out.
  // The mode is cleared BEFORE the declaration, because changing it afterwards invalidates the declaration.
  const modeless = async (tag: string) => {
    const s = await reviewDeal(tag, "owner");
    await s.t.run(async (ctx) => {
      await ctx.db.patch(s.applicationId, { quoteModeAtSubmission: undefined });
      expect((await ctx.db.get(s.quoteId))?.mode).toBeUndefined();
    });
    return s;
  };

  test("an application with NO recorded mode does not qualify: the owner cannot confirm his own no-cost closeout", async () => {
    const s = await modeless("nc_modeless");
    const version = await declare(s, s.owner);
    await expect(confirm(s, s.owner, version)).rejects.toThrow(/independent approver/i);
    expect((await app(s))?.cashNoCostCloseout?.confirmation).toBeUndefined();
    expect(await audits(s, "CONFIRM_OWN_CASH_DEAL_NO_COSTS")).toHaveLength(0);
  });

  test("an application with NO recorded mode does not qualify: the owner cannot approve his own application", async () => {
    const s = await modeless("own_modeless");
    await toUnderReview(s);
    await expect(approve(s, s.owner)).rejects.toThrow(/cannot approve your own application/i);
    expect((await app(s))?.status).toBe("UNDER_REVIEW");
    expect(await audits(s, "APPROVE_OWN_CASH_APPLICATION")).toHaveLength(0);
  });

  // dealModeOf (the one resolver every reader uses: applicationReads, expectedPayment, finalizeDeal, cashBalanceApproval,
  // reportDealFigures, vehicleOwnership) reads `quoteModeAtSubmission ?? quote.mode`. So an application with no mode of its own
  // whose QUOTE says CASH has a recorded mode. Pinned as the current behaviour, reported to the coordinator for the ADR wording.
  test("an application with no mode of its own whose quote is CASH is a cash deal everywhere, so the owner door follows the same resolver", async () => {
    const s = await reviewDeal("own_quote_cash", "owner");
    await s.t.run(async (ctx) => {
      await ctx.db.patch(s.applicationId, { quoteModeAtSubmission: undefined });
      await ctx.db.patch(s.quoteId, { mode: "CASH" });
    });
    await toUnderReview(s);
    await approve(s, s.owner);
    expect((await app(s))?.approvedAsOwnerSelf).toBe(true);
  });

  test("an impersonated owner cannot confirm his own no-cost closeout", async () => {
    const s = await reviewDeal("nc_imp", "owner");
    const version = await declare(s, s.owner);
    await impersonate(s, s.owner);
    await expect(confirm(s, s.owner, version)).rejects.toThrow(/independent approver/i);
    expect((await app(s))?.cashNoCostCloseout?.confirmation).toBeUndefined();
  });
});

/**
 * B1 (review round): a self-confirmation that is WRITTEN must be HONOURED by every reader that decides whether the deal can
 * proceed. A fully paid CASH application is closed through the real finalizeDeal with the shipped switches
 * (pay-first on, balance switch disabled).
 */
describe("SCRUM-968 owner self-confirmation is honoured by closing readiness and by finalizeDeal", () => {
  const args = (s: Deal) => ({ orgId: s.orgId, applicationId: s.applicationId });
  const costsCheck = async (s: Deal) =>
    (await s.owner.as.query(api.applications.getClosingReadiness, args(s))).checks.find((check) => check.key === "COSTS_CLOSABLE")?.status;
  const finalize = (s: Deal) =>
    s.owner.as.mutation(api.applications.finalizeDeal, { ...args(s), idempotencyKey: crypto.randomUUID() });
  async function paidDeal(tag: string, salesperson: "owner" | "manager") {
    const s = await reviewDeal(tag, salesperson, { depositJod: 20000 });
    await s.t.run((ctx) => ctx.db.patch(s.applicationId, { vehicleHandoverAt: Date.now(), expectedPaymentMethod: "CASH", expectedPaymentDate: Date.now() }));
    return s;
  }

  test("owner is the salesperson: declare, self-confirm, COSTS_CLOSABLE is READY, and finalizeDeal closes the deal", async () => {
    const s = await paidDeal("close_own", "owner");
    const version = await s.owner.as.mutation(api.cashDealCloseout.declareNoCosts, args(s));
    expect(await costsCheck(s)).toBe("BLOCKED");
    await s.owner.as.mutation(api.cashDealCloseout.confirmNoCosts, { ...args(s), expectedVersion: version });
    expect(await costsCheck(s)).toBe("READY");

    const saleId = await finalize(s);
    const closed = await app(s);
    expect(closed).toMatchObject({ status: "CLOSED", finalizedSaleId: saleId });
    expect(await s.t.run((ctx) => ctx.db.get(saleId))).toMatchObject({ status: "COMPLETED" });
    // The readback every overview and settlement figure uses sees the confirmation as well.
    expect(confirmedCashNoCostReadback(closed!, [])).toBe(true);
  });

  test("after an owner self-confirmation no independent approver is asked: nothing is pending for the approver", async () => {
    const s = await paidDeal("close_nopending", "owner");
    const version = await s.owner.as.mutation(api.cashDealCloseout.declareNoCosts, args(s));
    expect(await s.approver.as.query(api.cashDealCloseout.getNoCostCloseout, args(s))).toMatchObject({ confirmVersion: version });
    await s.owner.as.mutation(api.cashDealCloseout.confirmNoCosts, { ...args(s), expectedVersion: version });
    expect(await s.approver.as.query(api.cashDealCloseout.getNoCostCloseout, args(s))).toBeNull();
    expect(await costsCheck(s)).toBe("READY");
  });

  test("control: a salesperson who is not the owner still closes through an independent approver", async () => {
    const s = await seedCashApplicationDeal("close_ctrl", MODULES, { depositJod: 20000 });
    await s.t.run((ctx) => ctx.db.patch(s.applicationId, { vehicleHandoverAt: Date.now(), expectedPaymentMethod: "CASH", expectedPaymentDate: Date.now() }));
    const version = await s.salesperson.as.mutation(api.cashDealCloseout.declareNoCosts, args(s));
    expect(await costsCheck(s)).toBe("BLOCKED");
    await s.approver.as.mutation(api.cashDealCloseout.confirmNoCosts, { ...args(s), expectedVersion: version });
    expect(await costsCheck(s)).toBe("READY");
    await finalize(s);
    expect((await app(s))?.status).toBe("CLOSED");
  });

  // B3 (Seat 2, mutant R4): the owner who is the salesperson AND holds the deal's money is not independent of it, so his
  // self-confirmation is refused. Two ways to be the custodian: the planned custodian on the application, and an actual
  // custody record. The custody is seeded BEFORE the declaration (changing it afterwards would invalidate the declaration).
  const SELF_REFUSAL = /An independent approver must confirm this deal's costs\./;
  const plannedCustodian = (s: Deal) => s.t.run((ctx) => ctx.db.patch(s.applicationId, {
    plannedCustody: { userId: s.owner.userId, plannedBy: s.owner.userId, plannedAt: Date.now() },
  }));
  const custodyRecordHolder = (s: Deal) => s.t.run((ctx) => ctx.db.insert("financeDealCustody", {
    orgId: s.orgId, applicationId: s.applicationId, userId: s.owner.userId, currency: "JOD",
    issuedMinor: 0, returnedMinor: 0, reimbursedMinor: 0, status: "RECONCILED", ledgerPosting: "CANONICAL",
    createdBy: s.owner.userId, createdAt: Date.now(), updatedAt: Date.now(),
  }));
  async function custodianCannotSelfConfirm(tag: string, seed: (s: Deal) => Promise<unknown>) {
    const s = await paidDeal(tag, "owner");
    await seed(s);
    const version = await s.owner.as.mutation(api.cashDealCloseout.declareNoCosts, args(s));

    await expect(s.owner.as.mutation(api.cashDealCloseout.confirmNoCosts, { ...args(s), expectedVersion: version }))
      .rejects.toThrow(SELF_REFUSAL);
    expect((await app(s))?.cashNoCostCloseout?.confirmation).toBeUndefined();
    expect(await audits(s, "CONFIRM_OWN_CASH_DEAL_NO_COSTS")).toHaveLength(0);
    expect(await audits(s, "CONFIRM_CASH_DEAL_NO_COSTS")).toHaveLength(0);
    expect(await costsCheck(s)).toBe("BLOCKED");

    await s.approver.as.mutation(api.cashDealCloseout.confirmNoCosts, { ...args(s), expectedVersion: version });
    expect((await app(s))?.cashNoCostCloseout?.confirmation).toMatchObject({ by: s.approver.userId });
    expect((await app(s))?.cashNoCostCloseout?.confirmation?.selfConfirmedAsOwner).toBeUndefined();
    expect(await audits(s, "CONFIRM_CASH_DEAL_NO_COSTS")).toHaveLength(1);
    expect(await costsCheck(s)).toBe("READY");
    await finalize(s);
    expect((await app(s))?.status).toBe("CLOSED");
  }

  test("his self-confirmation is refused with the specific text; nothing is written; an independent approver still confirms and the deal finalizes", async () => {
    await custodianCannotSelfConfirm("close_custodian_planned", plannedCustodian);
  });

  test("the owner who holds an actual custody record is refused the same way, and an independent approver still finalizes the deal", async () => {
    await custodianCannotSelfConfirm("close_custodian_record", custodyRecordHolder);
  });

  // R3 (reader side): a confirmation row that names the planned custodian as the confirmer never counts at closing readiness,
  // whoever wrote it. The row is hand-written here (the door refuses a custodian), so the reader is the only guard left.
  // The custody is planned BEFORE the declaration: a later change would invalidate it, which would block for another reason.
  async function handWrittenConfirmation(tag: string, plannedCustodianIsConfirmer: boolean) {
    const s = await paidDeal(tag, "owner");
    if (plannedCustodianIsConfirmer) {
      await s.t.run((ctx) => ctx.db.patch(s.applicationId, {
        plannedCustody: { userId: s.approver.userId, plannedBy: s.owner.userId, plannedAt: Date.now() },
      }));
    }
    const version = await s.owner.as.mutation(api.cashDealCloseout.declareNoCosts, args(s));
    await s.t.run(async (ctx) => {
      const current = (await ctx.db.get(s.applicationId))!;
      await ctx.db.patch(s.applicationId, {
        cashNoCostCloseout: { ...current.cashNoCostCloseout!, version, confirmation: { by: s.approver.userId, at: Date.now() } },
      });
    });
    const row = (await app(s))!;
    expect(row.cashNoCostCloseout).toMatchObject({ version, confirmation: { by: s.approver.userId } });
    expect(row.cashNoCostCloseout?.invalidated).toBeFalsy();
    return s;
  }

  test("closing readiness does not count a confirmation by the planned custodian, even on a hand-written row", async () => {
    expect(await costsCheck(await handWrittenConfirmation("close_reader_planned", true))).toBe("BLOCKED");
  });

  test("control: the same hand-written confirmation with nobody planned as custodian counts", async () => {
    expect(await costsCheck(await handWrittenConfirmation("close_reader_none", false))).toBe("READY");
  });
  test("a hand-written self-confirmation row WITHOUT the owner flag does not count: the flag, not the actor, is the proof", async () => {
    // A manager-salesperson cannot write the flag; a hand-written row without it must not count (the flag, not the actor, is the proof).
    const s = await paidDeal("close_noflag", "owner");
    const version = await s.owner.as.mutation(api.cashDealCloseout.declareNoCosts, args(s));
    await s.t.run(async (ctx) => {
      const current = (await ctx.db.get(s.applicationId))!;
      await ctx.db.patch(s.applicationId, {
        cashNoCostCloseout: { ...current.cashNoCostCloseout!, version, confirmation: { by: s.owner.userId, at: Date.now() } },
      });
    });
    expect(await costsCheck(s)).toBe("BLOCKED");
  });
});
