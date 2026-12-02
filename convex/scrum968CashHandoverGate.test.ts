// NON-PILOT-CERTIFYING: turns the balance switch off through test-utils/pilotSwitchMock.ts to exercise the post-pilot path; every other switch keeps its shipped value.
/**
 * SCRUM-968 PR 1: the handover gate (LIVE), the expected-payment relaxation (switch off only) and the readiness check.
 *
 * Invariants (ADR 2026-12-02):
 *  - a car does not leave on a cash application deal that still owes money no one approved (`CASH_HANDOVER_BALANCE_UNAPPROVED`),
 *    whatever the switch says: the gate is containment and ships live;
 *  - a promised date that passed voids the approval only BEFORE handover;
 *  - the promised date may be named before handover on a cash application only while the switch is off;
 *  - readiness states the unmet balance in full to a caller with finance access and as a WITHHELD code, with no params, below it.
 *
 * Money literals are minor units (JOD, 3 decimals). Evidence boundary: convex-test (serialized; proves rules, not OCC).
 */
import { beforeEach, describe, expect, test, vi } from "vitest";
import { seedCashApplicationDeal, type SeededCashApplicationDeal } from "../test-utils/cashApplicationDealFixture";
import { refusalDataOf } from "../test-utils/financedDealFixture";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { PERMISSIONS } from "./utils/permissions";

const pilot = vi.hoisted(() => ({ balanceDisabled: true }));
vi.mock("./utils/saleDebtContainment", async (importOriginal) =>
  (await import("../test-utils/pilotSwitchMock")).saleDebtSwitchModule(await importOriginal(), pilot));
vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }), check: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

const MODULES = import.meta.glob("./**/*.*s");
const DAY = 86_400_000;
let counter = 0;
const key = () => `k968h-${++counter}`;

beforeEach(() => { pilot.balanceDisabled = true; });

async function deal(tag: string, opts: Parameters<typeof seedCashApplicationDeal>[2] = {}) {
  return seedCashApplicationDeal(tag, MODULES, opts);
}
const appOf = (s: SeededCashApplicationDeal) => s.t.run((ctx) => ctx.db.get(s.applicationId));
const setDate = (s: SeededCashApplicationDeal, expectedPaymentDate: number) =>
  s.t.run((ctx) => ctx.db.patch(s.applicationId, { expectedPaymentDate }));
const request = (s: SeededCashApplicationDeal) =>
  s.salesperson.as.mutation(api.cashSaleBalanceApprovals.requestBalanceApproval, {
    orgId: s.orgId, applicationId: s.applicationId, reason: "Customer pays the balance on delivery", idempotencyKey: key(),
  });
const decide = (s: SeededCashApplicationDeal, approvalId: Id<"cashSaleBalanceApprovals">) =>
  s.approver.as.mutation(api.cashSaleBalanceApprovals.decideBalanceApproval, { orgId: s.orgId, approvalId, status: "APPROVED", idempotencyKey: key() });
/** Approved while the switch is off, then the switch goes back to the state the test needs. */
async function approvedDeal(tag: string) {
  pilot.balanceDisabled = false;
  const s = await deal(tag);
  await setDate(s, Date.now() + 14 * DAY);
  const id = await request(s);
  await decide(s, id);
  return { s, id };
}
async function handover(s: SeededCashApplicationDeal) {
  const economicsStamp = await s.owner.as.query(api.applications.handoverStamp, { orgId: s.orgId, applicationId: s.applicationId });
  return s.salesperson.as.mutation(api.applications.registerVehicleHandover, {
    orgId: s.orgId, applicationId: s.applicationId, economicsStamp: economicsStamp ?? undefined,
  });
}
const handoverCode = async (s: SeededCashApplicationDeal) => (await refusalDataOf(handover(s)))?.code;

describe("SCRUM-968 handover gate (live)", () => {
  test("with the switch on (shipped), a cash deal with an unpaid balance cannot be handed over, and nothing is written", async () => {
    const s = await deal("ho_dark");
    expect(await handoverCode(s)).toBe("CASH_HANDOVER_BALANCE_UNAPPROVED");
    expect((await appOf(s))?.vehicleHandoverAt).toBeUndefined();
  });

  test("the refusal carries EN and AR text (the gate ships live, so its copy must)", async () => {
    // Read through the merged dictionaries, so a domain file that is not wired into them fails here.
    const { dictionaries } = await import("../lib/i18n/dictionaries");
    const key = "ServerError_CASH_HANDOVER_BALANCE_UNAPPROVED";
    expect((dictionaries.en as Record<string, string>)[key]).toMatch(/unpaid balance/i);
    expect((dictionaries.ar as Record<string, string>)[key]).toMatch(/[؀-ۿ]/);
  });

  test("a fully paid cash deal is handed over exactly as before, switch on", async () => {
    const s = await deal("ho_paid", { depositJod: 20000 });
    await handover(s);
    expect((await appOf(s))?.vehicleHandoverAt).toBeTypeOf("number");
  });

  test("with the switch off, no approval still refuses, and a valid approval lets the car go", async () => {
    pilot.balanceDisabled = false;
    const s = await deal("ho_off");
    await setDate(s, Date.now() + 14 * DAY);
    expect(await handoverCode(s)).toBe("CASH_HANDOVER_BALANCE_UNAPPROVED");
    const id = await request(s);
    expect(await handoverCode(s), "a PENDING request covers nothing").toBe("CASH_HANDOVER_BALANCE_UNAPPROVED");
    await decide(s, id);
    await handover(s);
    expect((await appOf(s))?.vehicleHandoverAt).toBeTypeOf("number");
  });

  test("F2: a valid APPROVED row does not let the car go while the balance switch is disabled (rollback)", async () => {
    const { s } = await approvedDeal("ho_rollback");
    pilot.balanceDisabled = true;
    expect(await handoverCode(s)).toBe("CASH_HANDOVER_BALANCE_UNAPPROVED");
    expect((await appOf(s))?.vehicleHandoverAt).toBeUndefined();
    pilot.balanceDisabled = false;
    await handover(s);
    expect((await appOf(s))?.vehicleHandoverAt).toBeTypeOf("number");
  });

  test("an approval whose terms changed after it was granted no longer covers the handover", async () => {
    const { s } = await approvedDeal("ho_stale");
    await s.owner.as.mutation(api.deposits.create, { orgId: s.orgId, quoteId: s.quoteId, amount: 1000, method: "CASH", idempotencyKey: key() });
    expect(await handoverCode(s)).toBe("CASH_HANDOVER_BALANCE_UNAPPROVED");
  });

  test("a promised date that passed BEFORE handover voids the approval", async () => {
    const { s, id } = await approvedDeal("ho_expired");
    const yesterday = Date.now() - 2 * DAY;
    await s.t.run(async (ctx) => {
      await ctx.db.patch(s.applicationId, { expectedPaymentDate: yesterday });
      await ctx.db.patch(id, { promisedDate: yesterday });
    });
    expect(await handoverCode(s)).toBe("CASH_HANDOVER_BALANCE_UNAPPROVED");
  });

  test("a non-cash application is not judged by the balance gate", async () => {
    const s = await deal("ho_noncash");
    await s.t.run((ctx) => ctx.db.patch(s.applicationId, { quoteModeAtSubmission: "CONFIGURED_FINANCE_COMPANY" }));
    expect(await handoverCode(s)).not.toBe("CASH_HANDOVER_BALANCE_UNAPPROVED");
  });
});

describe("SCRUM-968 expected payment before handover (cash application, switch off only)", () => {
  const register = (s: SeededCashApplicationDeal) =>
    s.salesperson.as.mutation(api.applications.registerExpectedPayment, {
      orgId: s.orgId, applicationId: s.applicationId, method: "CASH", expectedDate: Date.now() + 10 * DAY,
    });

  test("switch off: the promised date can be named before handover, which breaks the date-handover-approval cycle", async () => {
    pilot.balanceDisabled = false;
    const s = await deal("ep_off");
    await register(s);
    expect(await appOf(s)).toMatchObject({ expectedPaymentMethod: "CASH" });
    expect((await appOf(s))?.vehicleHandoverAt).toBeUndefined();
  });

  test("switch on (shipped): still refused before handover, exactly as today", async () => {
    const s = await deal("ep_on");
    await expect(register(s)).rejects.toThrow(/Register the vehicle handover before the expected payment/);
  });

  test("switch off, but not a cash application: still refused before handover", async () => {
    pilot.balanceDisabled = false;
    const s = await deal("ep_noncash");
    await s.t.run((ctx) => ctx.db.patch(s.applicationId, { quoteModeAtSubmission: "CONFIGURED_FINANCE_COMPANY" }));
    await expect(register(s)).rejects.toThrow(/Register the vehicle handover before the expected payment/);
  });
});

describe("SCRUM-968 readiness check CUSTOMER_BALANCE_COVERED", () => {
  async function actorWith(s: SeededCashApplicationDeal, name: string, permissions: string[]) {
    const subject = `s968_${name}_${s.orgId}`;
    await s.t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", { clerkId: subject, email: `${name}@example.com`, name });
      const roleId = await ctx.db.insert("roles", { orgId: s.orgId, name, permissions });
      await ctx.db.insert("memberships", { orgId: s.orgId, userId, roleId });
    });
    return s.t.withIdentity({ subject, clerkId: subject });
  }
  const check = async (as: Awaited<ReturnType<typeof actorWith>>, s: SeededCashApplicationDeal) => {
    const readiness = await as.query(api.applications.getClosingReadiness, { orgId: s.orgId, applicationId: s.applicationId });
    return readiness.checks.find((c) => c.key === "CUSTOMER_BALANCE_COVERED");
  };

  test("an unpaid balance with no approval is BLOCKED and stated in full to a caller with finance access", async () => {
    const s = await deal("rd_blocked");
    const finance = await actorWith(s, "fin", [PERMISSIONS.VIEW_FINANCE_APPLICATIONS, PERMISSIONS.VIEW_FINANCE]);
    expect(await check(finance, s)).toMatchObject({ status: "BLOCKED", reasonCode: "CUSTOMER_BALANCE_NOT_COVERED" });
  });

  test("F7: the server's English reason is word for word the dictionary's", async () => {
    const s = await deal("rd_text");
    const finance = await actorWith(s, "fin_text", [PERMISSIONS.VIEW_FINANCE_APPLICATIONS, PERMISSIONS.VIEW_FINANCE]);
    const { dictionaries } = await import("../lib/i18n/dictionaries");
    const verdict = await check(finance, s);
    expect(verdict?.reason).toBe((dictionaries.en as Record<string, string>).ClosingReason_CUSTOMER_BALANCE_NOT_COVERED);
  });

  test("below the finance tier the same verdict is a WITHHELD code with no params and none of the detail", async () => {
    const s = await deal("rd_withheld");
    const plain = await actorWith(s, "plain", [PERMISSIONS.VIEW_FINANCE_APPLICATIONS]);
    const verdict = await check(plain, s);
    expect(verdict).toMatchObject({ status: "BLOCKED", reasonCode: "WITHHELD_CUSTOMER_BALANCE_COVERED" });
    expect(JSON.stringify(verdict)).not.toMatch(/15000|15,000|balance with no valid approval/i);
    expect(verdict).not.toHaveProperty("reasonParams");
  });

  test("a valid approval makes it READY; a fully paid deal is READY without one", async () => {
    const { s } = await approvedDeal("rd_ready");
    const finance = await actorWith(s, "fin2", [PERMISSIONS.VIEW_FINANCE_APPLICATIONS, PERMISSIONS.VIEW_FINANCE]);
    expect(await check(finance, s)).toMatchObject({ status: "READY", reason: null, reasonCode: null });
    const paid = await deal("rd_paid", { depositJod: 20000 });
    const finance2 = await actorWith(paid, "fin3", [PERMISSIONS.VIEW_FINANCE_APPLICATIONS, PERMISSIONS.VIEW_FINANCE]);
    expect(await check(finance2, paid)).toMatchObject({ status: "READY" });
  });

  test("with the switch on, an approval row never makes the check READY", async () => {
    const { s } = await approvedDeal("rd_dark");
    pilot.balanceDisabled = true;
    const finance = await actorWith(s, "fin4", [PERMISSIONS.VIEW_FINANCE_APPLICATIONS, PERMISSIONS.VIEW_FINANCE]);
    expect(await check(finance, s)).toMatchObject({ status: "BLOCKED" });
  });

  test("a deal that is not a cash closing has no such check, so its checks list is unchanged", async () => {
    const s = await deal("rd_noncash");
    await s.t.run((ctx) => ctx.db.patch(s.applicationId, { quoteModeAtSubmission: "CONFIGURED_FINANCE_COMPANY" }));
    const finance = await actorWith(s, "fin5", [PERMISSIONS.VIEW_FINANCE_APPLICATIONS, PERMISSIONS.VIEW_FINANCE]);
    expect(await check(finance, s)).toBeUndefined();
  });
});
