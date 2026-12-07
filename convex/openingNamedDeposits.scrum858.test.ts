/**
 * NON-PILOT-CERTIFYING: bank refund/return lifecycle remains tested for post-pilot
 * activation. SCRUM-956 c25206 shipped refusals are tested separately in openingRefundPilot.scrum956.test.ts.
 * SCRUM-858 S1 (owner ruling SCRUM-858#c23884, 2026-10-29): named refundable
 * security and reservation deposits, opened per customer through the existing
 * opening-balance draft and approval flow.
 *
 * Every test here drives the public mutations and queries. The harness is
 * convex-test: serial, no OCC, so these prove logic, not production concurrency.
 */
import { expect, test, vi } from "vitest";
import { convexTestWithComponents } from "../test-utils/convexTest";
import schema from "./schema";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { DEFAULT_ROLE_TEMPLATES, PERMISSIONS, type Permission } from "./utils/permissions";
import { CUSTOMER_CREDIT_PAYOUT_PILOT_DISABLED } from "./utils/customerCreditPayoutContainment";
import { SALE_INVOICE_RECEIPT_DOORS_PILOT_DISABLED } from "./utils/customerCreditPayoutContainment";
import { DEPOSIT_OTHER_TREATMENT_PILOT_DISABLED } from "./utils/depositOtherContainment";
import { selectOpeningDepositsForSale } from "./utils/openingDepositSelection";
import { applyOpeningDepositsToSale } from "./utils/openingDepositApplication";
import { payOutDepositSlice } from "./utils/depositHelpers";
import { reverseDepositApplicationsForSale } from "./utils/depositApplications";
import { computeCustomerDepositsReconciliation } from "./accountingReports";
import { DAY_MS, utcDay } from "./utils/ledgerCalendar";
import { CUSTOMER_DEPOSITS_RECON_UNAVAILABLE_WARNING } from "./utils/closeWarnings";
import { assertOpeningDepositRefundPosting } from "./utils/openingDepositRefundPosting";
import type { PostCommand } from "./accounting/postingEngine";

vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

const GLOB = import.meta.glob("./**/*.ts");

test("opening payout refusal stops before the payload candidate lookup", async () => {
  const s = await seed();
  await postNamedDeposits(s);
  await s.t.run(async ctx => {
    const deposits = await ctx.db.query("deposits").withIndex("by_org", q => q.eq("orgId", s.orgId)).collect();
    expect(deposits).toHaveLength(2);
    const command: PostCommand = {
      orgId: s.orgId, actorId: s.ownerUserId, sourceId: deposits[0]._id, sourceType: "deposits",
      payload: { depositId: deposits[1]._id }, eventType: "DEPOSIT_REFUNDED", eventVersion: 1,
      accountingDate: Date.now(), occurredAt: Date.now(), currency: "JOD", idempotencyKey: "ordinary-refund-probe",
    };
    const normalizations = vi.spyOn(ctx.db, "normalizeId");
    try {
      await expect(assertOpeningDepositRefundPosting(ctx, command)).rejects.toThrow("Opening deposit payouts must use the customer refund workflow.");
      expect(normalizations.mock.calls).toEqual([["deposits", deposits[0]._id]]);
    } finally {
      normalizations.mockRestore();
    }
  });
});

vi.mock("./utils/pilotSwitches", async importOriginal => ({
  ...await importOriginal<typeof import("./utils/pilotSwitches")>(),
  OPENING_REFUND_BANK_PILOT_DISABLED: false,
}));

async function seed() {
  const t = convexTestWithComponents(schema, GLOB);
  const ownerRole = DEFAULT_ROLE_TEMPLATES.find((role) => role.name === "OWNER");
  if (!ownerRole) throw new Error("Missing native owner template");
  const orgId = await t.run((ctx) =>
    ctx.db.insert("organizations", { name: "Opening deposits org", createdAt: Date.now() }),
  );
  await t.run((ctx) =>
    ctx.db.insert("subscriptions", {
      orgId,
      plan: "professional",
      status: "active",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }),
  );
  const ownerUserId = await t.run((ctx) =>
    ctx.db.insert("users", { clerkId: "od_owner", email: "od_owner@test.com", name: "Owner" }),
  );
  const ownerRoleId = await t.run((ctx) =>
    ctx.db.insert("roles", {
      orgId,
      name: "OWNER",
      permissions: [...ownerRole.permissions],
      isSystemOwnerRole: true,
    }),
  );
  await t.run((ctx) => ctx.db.insert("memberships", { orgId, userId: ownerUserId, roleId: ownerRoleId }));
  // The accountant who approves: a second person with finance authority.
  const accountantUserId = await t.run((ctx) =>
    ctx.db.insert("users", { clerkId: "od_accountant", email: "od_acc@test.com", name: "Accountant" }),
  );
  const accountantRoleId = await t.run((ctx) =>
    ctx.db.insert("roles", { orgId, name: "ACCOUNTANT", permissions: [...ownerRole.permissions] }),
  );
  await t.run((ctx) =>
    ctx.db.insert("memberships", { orgId, userId: accountantUserId, roleId: accountantRoleId }),
  );
  await t.run((ctx) =>
    ctx.db.insert("orgSettings", {
      orgId,
      currency: "JOD",
      currencySymbol: "JD",
      enabledPaymentTypes: ["CASH"],
    }),
  );
  const owner = t.withIdentity({ subject: "od_owner" });
  const accountant = t.withIdentity({ subject: "od_accountant" });
  await owner.mutation(api.chartOfAccounts.initialize, { orgId });
  const year = new Date().getUTCFullYear();
  await owner.mutation(api.accountingPeriods.create, {
    orgId,
    startDate: Date.UTC(year, 0, 1),
    endDate: Date.UTC(year, 11, 31, 23, 59, 59, 999),
    fiscalYear: year,
    periodNumber: 1,
  });
  const [period] = await owner.query(api.accountingPeriods.list, { orgId });
  await owner.mutation(api.accountingPeriods.open, { orgId, periodId: period._id });
  const accounts = await owner.query(api.chartOfAccounts.list, { orgId });
  const bySystemKey = (key: string) => {
    const found = accounts.find((account) => account.systemKey === key);
    if (!found) throw new Error(`Missing system account ${key}`);
    return found._id;
  };
  const customerA = await t.run((ctx) =>
    ctx.db.insert("customers", { orgId, firstName: "Layla", lastName: "Security" }),
  );
  const customerB = await t.run((ctx) =>
    ctx.db.insert("customers", { orgId, firstName: "Omar", lastName: "Reservation" }),
  );
  const vehicleId = await t.run((ctx) =>
    ctx.db.insert("vehicles", {
      orgId,
      make: "Synthetic",
      model: "Opening reservation car",
      year: 2024,
      mileage: 0,
      color: "Gray",
      fuelType: "Gas",
      transmission: "Auto",
      sellingPrice: 100,
      status: "AVAILABLE",
      vin: "OPENDEP0000000001",
    }),
  );
  const otherVehicleId = await t.run((ctx) =>
    ctx.db.insert("vehicles", {
      orgId,
      make: "Synthetic",
      model: "Other car",
      year: 2024,
      mileage: 0,
      color: "Gray",
      fuelType: "Gas",
      transmission: "Auto",
      sellingPrice: 100,
      status: "AVAILABLE",
      vin: "OPENDEP0000000002",
    }),
  );
  return {
    t,
    orgId,
    owner,
    accountant,
    ownerUserId,
    cash: bySystemKey("CASH_ON_HAND"),
    deposits: bySystemKey("CUSTOMER_DEPOSITS_LIABILITY"),
    customerA,
    customerB,
    vehicleId,
    otherVehicleId,
  };
}
type Seed = Awaited<ReturnType<typeof seed>>;

function securityRow(s: Seed, over: Record<string, unknown> = {}) {
  return {
    kind: "CUSTOMER_DEPOSIT" as const,
    rowKey: "dep-security-1",
    accountId: s.deposits,
    customerId: s.customerA,
    amountMinor: 100_000,
    depositKind: "SECURITY" as const,
    title: "Security deposit",
    ...over,
  };
}
function reservationRow(s: Seed, over: Record<string, unknown> = {}) {
  return {
    kind: "CUSTOMER_DEPOSIT" as const,
    rowKey: "opening-deposit-row-1",
    accountId: s.deposits,
    customerId: s.customerB,
    amountMinor: 50_000,
    depositKind: "RESERVATION" as const,
    vehicleId: s.vehicleId,
    title: "Reservation deposit",
    ...over,
  };
}
function linesFor(s: Seed, totalMinor: number) {
  return [
    { accountId: s.cash, debitMinor: totalMinor, creditMinor: 0 },
    { accountId: s.deposits, debitMinor: 0, creditMinor: totalMinor },
  ];
}
async function refundOperator(s: Seed, permissions: Permission[]) {
  const roleId = await s.t.run(async ctx => {
    const userId = await ctx.db.insert("users", { clerkId: "od_refund_operator", email: "refund@example.test" });
    const id = await ctx.db.insert("roles", { orgId: s.orgId, name: "Refund operator", permissions });
    await ctx.db.insert("memberships", { orgId: s.orgId, userId, roleId: id });
    return id;
  });
  return {
    actor: s.t.withIdentity({ subject: "od_refund_operator" }),
    setPermissions: (next: Permission[]) => s.t.run(async ctx => ctx.db.patch(roleId, { permissions: next })),
  };
}

async function counts(s: Seed) {
  return s.t.run(async (ctx) => ({
    deposits: (await ctx.db.query("deposits").collect()).length,
    drafts: (await ctx.db.query("openingBalanceDrafts").collect()).length,
    journals: (await ctx.db.query("journalEntries").collect()).length,
    lines: (await ctx.db.query("journalLines").collect()).length,
    transactions: (await ctx.db.query("transactions").collect()).length,
    canonicalPayments: (await ctx.db.query("canonicalPayments").collect()).length,
    collectionPayments: (await ctx.db.query("collectionPayments").collect()).length,
    holds: (await ctx.db.query("depositVehicleHolds").collect()).length,
    applications: (await ctx.db.query("depositApplications").collect()).length,
    events: (await ctx.db.query("accountingEvents").collect()).length,
  }));
}
async function draftAndApprove(s: Seed, allocations: unknown[], totalMinor: number) {
  const { draftId } = await s.owner.mutation(api.accountingCutover.draftOpeningBalance, {
    orgId: s.orgId,
    expectedCurrency: "JOD",
    asOfDate: Date.now(),
    lines: linesFor(s, totalMinor),
    allocations: allocations as never,
  });
  return draftId;
}
function draftCall(s: Seed, allocations: unknown[], totalMinor: number) {
  return s.owner.mutation(api.accountingCutover.draftOpeningBalance, {
    orgId: s.orgId,
    expectedCurrency: "JOD",
    asOfDate: Date.now(),
    lines: linesFor(s, totalMinor),
    allocations: allocations as never,
  });
}
async function postNamedDeposits(s: Seed) {
  const draftId = await draftAndApprove(s, [securityRow(s), reservationRow(s)], 150_000);
  const before = await counts(s);
  expect(before.deposits).toBe(0);
  await s.accountant.mutation(api.accountingCutover.approveOpeningBalance, { expectedVersion: 0,
    orgId: s.orgId,
    draftId: draftId as Id<"openingBalanceDrafts">,
  });
  return draftId;
}

test("reserving an opening deposit removes it from cash-sale selection until an unpaid cancellation", async () => {
  const s = await seed();
  await postOne(s, reservationRow(s, { amountMinor: 100_000 }), 100_000);
  const deposit = await s.t.run((ctx) => ctx.db.query("deposits")
    .withIndex("by_org_customer", q => q.eq("orgId", s.orgId).eq("customerId", s.customerB)).unique());
  if (!deposit) throw new Error("Missing opening reservation deposit");
  const choices = () => s.t.run(ctx => selectOpeningDepositsForSale(ctx, {
    orgId: s.orgId, customerId: s.customerB, vehicleId: s.vehicleId, currency: "JOD", capMinor: 100_000,
  }));
  expect(await choices()).toHaveLength(1);
  const before = await counts(s);
  const args = { orgId: s.orgId, depositId: deposit._id, method: "CASH" as const, idempotencyKey: "reserve-001" };
  const result = await s.owner.mutation(api.openingDepositRefunds.reserveOpeningRefund, args);
  expect(await s.owner.mutation(api.openingDepositRefunds.reserveOpeningRefund, args)).toEqual(result);
  expect(await choices()).toHaveLength(0);
  await expect(sell(s, s.vehicleId, s.customerB, "reserved-sale")).rejects.toThrow(REFUSED_UNPAID);
  await expect(s.owner.mutation(api.customers.softDelete, { orgId: s.orgId, customerId: s.customerB }))
    .rejects.toThrow(/held opening deposits/i);
  expect(await counts(s)).toEqual(before);
  await expect(s.owner.mutation(api.openingDepositRefunds.reserveOpeningRefund, { ...args, idempotencyKey: "reserve-002" }))
    .rejects.toThrow(/already reserved/i);
  await s.owner.mutation(api.openingDepositRefunds.cancelOpeningRefundReservation, {
    orgId: s.orgId, depositId: deposit._id, reservationKey: result.reservationKey,
    confirmedUnpaid: true, reason: "Customer chose to use the deposit",
  });
  expect(await choices()).toHaveLength(1);
  expect(await counts(s)).toEqual(before);
  await expect(s.owner.mutation(api.openingDepositRefunds.reserveOpeningRefund, args)).rejects.toThrow(/no longer active/i);
  const saleId = await sell(s, s.vehicleId, s.customerB, "sale-after-unpaid-cancellation");
  expect(await s.t.run(ctx => ctx.db.get(deposit._id))).toMatchObject({ status: "APPLIED", resolutionSaleId: saleId });
});

test("an opening refund requires current approval permission to reserve, inspect, cancel, or pay", async () => {
  const s = await seed();
  await postNamedDeposits(s);
  const deposit = await s.t.run(ctx => ctx.db.query("deposits").withIndex("by_org_customer",
    q => q.eq("orgId", s.orgId).eq("customerId", s.customerA)).unique());
  if (!deposit) throw new Error("Missing opening deposit");
  const { actor, setPermissions } = await refundOperator(s, [PERMISSIONS.MANAGE_FINANCE]);
  const row = { orgId: s.orgId, depositId: deposit._id };
  const request = { ...row, method: "CASH" as const, idempotencyKey: "approval-required-reserve" };
  const before = await counts(s);
  await expect(actor.mutation(api.openingDepositRefunds.reserveOpeningRefund, request))
    .rejects.toThrow("Missing required permissions: " + PERMISSIONS.APPROVE_REQUESTS);
  expect(await s.t.run(ctx => ctx.db.get(deposit._id))).toEqual(deposit);

  await setPermissions([PERMISSIONS.APPROVE_REQUESTS]);
  const reservation = await actor.mutation(api.openingDepositRefunds.reserveOpeningRefund, request);
  expect(await actor.query(api.openingRefundCustody.openingRefundReservation, row)).toMatchObject(reservation);
  const reserved = await s.t.run(ctx => ctx.db.get(deposit._id));
  const cancel = { ...row, ...reservation, confirmedUnpaid: true as const, reason: "Customer kept deposit" };
  const payout = { ...row, ...reservation, payoutAt: Date.now(),
    payoutReference: "Synthetic cash refund", idempotencyKey: "approval-required-payout" };

  await setPermissions([PERMISSIONS.MANAGE_FINANCE]);
  await expect(actor.query(api.openingRefundCustody.openingRefundReservation, row))
    .rejects.toThrow("Missing required permissions: " + PERMISSIONS.APPROVE_REQUESTS);
  await expect(actor.mutation(api.openingDepositRefunds.cancelOpeningRefundReservation, cancel))
    .rejects.toThrow("Missing required permissions: " + PERMISSIONS.APPROVE_REQUESTS);
  await expect(actor.mutation(api.openingDepositRefunds.recordOpeningRefund, payout))
    .rejects.toThrow("Missing required permissions: " + PERMISSIONS.APPROVE_REQUESTS);
  expect(await s.t.run(ctx => ctx.db.get(deposit._id))).toEqual(reserved);
  expect(await counts(s)).toEqual(before);

  await setPermissions([PERMISSIONS.APPROVE_REQUESTS]);
  await actor.mutation(api.openingDepositRefunds.cancelOpeningRefundReservation, cancel);
  expect(await actor.query(api.openingRefundCustody.openingRefundReservation, row)).toBeNull();
});

test("the owner can recover a refund from an offboarded approver without releasing the deposit", async () => {
  const s = await seed();
  await postNamedDeposits(s);
  const prior = await s.t.run(async ctx => {
    const userId = await ctx.db.insert("users", { clerkId: "od_prior", email: "prior@example.test" });
    const roleId = await ctx.db.insert("roles", { orgId: s.orgId, name: "Refund approver", permissions: [PERMISSIONS.APPROVE_REQUESTS] });
    return ctx.db.insert("memberships", { orgId: s.orgId, userId, roleId });
  });
  const approver = s.t.withIdentity({ subject: "od_prior" });
  const deposit = await s.t.run(async ctx => ctx.db.query("deposits").withIndex("by_org_customer",
    q => q.eq("orgId", s.orgId).eq("customerId", s.customerB)).unique());
  if (!deposit) throw new Error("Missing test deposit");
  const base = { orgId: s.orgId, depositId: deposit._id };
  const { reservationKey } = await approver.mutation(api.openingDepositRefunds.reserveOpeningRefund, {
    ...base, method: "CASH", idempotencyKey: "prior-reservation",
  });
  const args = { ...base, expectedReservationKey: reservationKey, idempotencyKey: "owner-recovery",
    confirmedPaymentControlTransferred: true as const, reason: "Verified cash custody with Finance" };
  const before = await counts(s);
  await expect(s.owner.mutation(api.openingRefundCustody.recoverOpeningRefundCustody, args))
    .rejects.toThrow(/still has refund authority/i);
  await s.t.run(async ctx => ctx.db.patch(prior, { offboardingStatus: "PENDING_EXTERNAL_REMOVAL" }));
  expect(await s.owner.query(api.openingRefundCustody.openingRefundReservation, base))
    .toMatchObject({ reservationKey, canRecover: true });
  await expect(s.accountant.mutation(api.openingRefundCustody.recoverOpeningRefundCustody, args))
    .rejects.toThrow(/only the organization owner/i);
  const recovery = await s.owner.mutation(api.openingRefundCustody.recoverOpeningRefundCustody, args);
  expect(recovery.reservationKey).not.toBe(reservationKey);
  expect(await s.owner.mutation(api.openingRefundCustody.recoverOpeningRefundCustody, args)).toEqual(recovery);
  const updated = await s.t.run(async ctx => ctx.db.get(deposit._id));
  expect(updated).toMatchObject({ status: "HELD", openingRefundReservation: { key: recovery.reservationKey, reservedBy: s.ownerUserId, method: "CASH" } });
  expect(await counts(s)).toEqual(before);
  await expect(s.owner.mutation(api.openingDepositRefunds.cancelOpeningRefundReservation, {
    ...base, reservationKey, confirmedUnpaid: true, reason: "Stale authority",
  })).rejects.toThrow(/active opening refund reservation/i);
});

test("recording the full opening security refund settles the original liability exactly once", async () => {
  const s = await seed();
  await postNamedDeposits(s);
  const deposit = await s.t.run((ctx) => ctx.db.query("deposits")
    .withIndex("by_org_customer", q => q.eq("orgId", s.orgId).eq("customerId", s.customerA)).unique());
  if (!deposit) throw new Error("Missing approved opening deposit");
  const request = { orgId: s.orgId, depositId: deposit._id, method: "CASH" as const, idempotencyKey: "reserve-cash" };
  const { reservationKey } = await s.owner.mutation(api.openingDepositRefunds.reserveOpeningRefund, request);
  const args = { orgId: s.orgId, depositId: deposit._id, reservationKey,
    payoutReference: "Refund receipt 001", payoutAt: Date.now(), idempotencyKey: "opening-refund-001" };
  await expect(s.owner.mutation(api.openingDepositRefunds.recordOpeningRefund, { ...args, reservationKey: "wrong" }))
    .rejects.toThrow(/active opening refund reservation/i);
  const result = await s.owner.mutation(api.openingDepositRefunds.recordOpeningRefund, args);
  expect(await s.owner.mutation(api.openingDepositRefunds.recordOpeningRefund, args)).toEqual(result);
  await expect(s.owner.mutation(api.openingDepositRefunds.reserveOpeningRefund, request)).rejects.toThrow(/no longer active/i);
  const otherDeposit = await s.t.run((ctx) => ctx.db.query("deposits")
    .withIndex("by_org_customer", q => q.eq("orgId", s.orgId).eq("customerId", s.customerB)).unique());
  if (!otherDeposit) throw new Error("Missing second opening deposit");
  const other = await s.owner.mutation(api.openingDepositRefunds.reserveOpeningRefund, {
    ...request, depositId: otherDeposit._id, idempotencyKey: "reserve-other-cash",
  });
  await expect(s.owner.mutation(api.openingDepositRefunds.recordOpeningRefund, {
    ...args, depositId: otherDeposit._id, reservationKey: other.reservationKey, payoutAt: Date.now(),
    payoutReference: "refund receipt 001", idempotencyKey: "other-opening-refund",
  })).rejects.toThrow(/reference is already recorded/i);

  const after = await counts(s);
  expect(after).toMatchObject({ deposits: 2, journals: 2, lines: 4, transactions: 1,
    canonicalPayments: 1, collectionPayments: 1, holds: 0, applications: 0, events: 1 });
  const refund = await s.t.run(async (ctx) => ({
    row: await ctx.db.get(deposit._id),
    lines: await ctx.db.query("journalLines").withIndex("by_journal_entry", q => q.eq("journalEntryId", result.journalEntryId)).collect(),
    payment: await ctx.db.get(result.paymentId),
  }));
  expect(refund.row).toMatchObject({ status: "REFUNDED", releasedAmountMinor: 100_000, refundedAmountMinor: 100_000 });
  expect(refund.lines).toEqual(expect.arrayContaining([
    expect.objectContaining({ accountId: s.deposits, debitMinor: 100_000, creditMinor: 0 }),
    expect.objectContaining({ accountId: s.cash, debitMinor: 0, creditMinor: 100_000 }),
  ]));
  expect(refund.payment).toMatchObject({ direction: "OUT", method: "CASH", status: "SETTLED",
    customerId: s.customerA, amountMinor: 100_000, externalReference: "Refund receipt 001" });
  const reconciliation = await s.owner.query(api.accountingReports.customerDepositsReconciliation, { orgId: s.orgId });
  expect(reconciliation.isReconciled).toBe(true);
  expect(reconciliation.byCurrency.JOD).toMatchObject({
    glBalanceMinor: 50_000,
    subledgerBalanceMinor: 50_000,
    discrepancyMinor: 0,
  });
});



test("a same-day refund posts after its intraday opening and reservation", async () => {
  const s = await seed();
  const openedAt = Date.now();
  const { draftId } = await s.owner.mutation(api.accountingCutover.draftOpeningBalance, {
    orgId: s.orgId, expectedCurrency: "JOD", asOfDate: openedAt,
    lines: linesFor(s, 100_000), allocations: [securityRow(s)] as never,
  });
  const openingDraftId = await s.t.run(async ctx => ctx.db.normalizeId("openingBalanceDrafts", draftId));
  if (!openingDraftId) throw new Error("Missing opening draft identity");
  await s.accountant.mutation(api.accountingCutover.approveOpeningBalance, {
    orgId: s.orgId, draftId: openingDraftId, expectedVersion: 0,
  });
  const deposit = await s.t.run(ctx => ctx.db.query("deposits").withIndex("by_org_customer",
    q => q.eq("orgId", s.orgId).eq("customerId", s.customerA)).unique());
  if (!deposit) throw new Error("Missing opening deposit");
  const { reservationKey } = await s.owner.mutation(api.openingDepositRefunds.reserveOpeningRefund, {
    orgId: s.orgId, depositId: deposit._id, method: "CASH", idempotencyKey: "intraday-reserve",
  });
  const held = await s.t.run(ctx => ctx.db.get(deposit._id));
  if (!held?.openingRefundReservation) throw new Error("Missing refund reservation");
  const result = await s.owner.mutation(api.openingDepositRefunds.recordOpeningRefund, {
    orgId: s.orgId, depositId: deposit._id, reservationKey, payoutAt: Date.now(),
    payoutReference: "intraday receipt", idempotencyKey: "intraday-refund",
  });
  const journal = await s.t.run(ctx => ctx.db.get(result.journalEntryId));
  expect(journal?.accountingDate).toBeGreaterThanOrEqual(held.openingRefundReservation.reservedAt);
  expect(journal?.periodId).toBe(held.openingRefundReservation.periodId);
});

test("an active impersonation session cannot reserve, cancel, or post an opening refund", async () => {
  const s = await seed();
  await postNamedDeposits(s);
  const deposits = await s.t.run(ctx => ctx.db.query("deposits").withIndex("by_org", q => q.eq("orgId", s.orgId)).take(2));
  if (deposits.length !== 2) throw new Error("Missing opening deposits");
  const held = { orgId: s.orgId, depositId: deposits[0]._id };
  const reservation = await s.owner.mutation(api.openingDepositRefunds.reserveOpeningRefund, {
    ...held, method: "CASH", idempotencyKey: "real-reservation",
  });
  await s.t.run(async ctx => {
    const membership = await ctx.db.query("memberships").withIndex("by_org_user",
      q => q.eq("orgId", s.orgId).eq("userId", s.ownerUserId)).unique();
    const target = await ctx.db.query("memberships").withIndex("by_org_user", q => q.eq("orgId", s.orgId))
      .take(2).then(rows => rows.find(row => row.userId !== s.ownerUserId));
    if (!membership || !target) throw new Error("Missing impersonation fixture");
    const now = Date.now();
    const impersonationGrantId = await ctx.db.insert("impersonationGrants", {
      orgId: s.orgId, membershipId: membership._id, actorUserId: s.ownerUserId, targetUserId: target.userId,
      reason: "Synthetic active support grant", grantedAt: now, expiresAt: now + 60_000,
    });
    await ctx.db.patch(membership._id, { impersonationGrantId });
  });
  const before = await counts(s);
  await expect(s.owner.mutation(api.openingDepositRefunds.reserveOpeningRefund, {
    orgId: s.orgId, depositId: deposits[1]._id, method: "CASH", idempotencyKey: "impersonated-reserve",
  })).rejects.toThrow(/unavailable in impersonation sessions/i);
  await expect(s.owner.mutation(api.openingDepositRefunds.cancelOpeningRefundReservation, {
    ...held, ...reservation, confirmedUnpaid: true, reason: "Synthetic cancellation",
  })).rejects.toThrow(/unavailable in impersonation sessions/i);
  await expect(s.owner.mutation(api.openingDepositRefunds.recordOpeningRefund, {
    ...held, ...reservation, payoutAt: Date.now(),
    payoutReference: "Impersonated payout", idempotencyKey: "impersonated-payout",
  })).rejects.toThrow(/unavailable in impersonation sessions/i);
  expect(await counts(s)).toEqual(before);
});

test("a verified returned bank transfer restores the opening liability once and keeps the original payout", async () => {
  const s = await seed();
  await postNamedDeposits(s);
  const deposit = await s.t.run(async ctx => ctx.db.query("deposits").withIndex("by_org_customer",
    q => q.eq("orgId", s.orgId).eq("customerId", s.customerA)).unique());
  if (!deposit) throw new Error("Missing security deposit");
  const payoutDate = utcDay(Date.now()) * DAY_MS;
  const bankAccountId = await s.t.run(ctx => ctx.db.insert("bankAccounts", {
    orgId: s.orgId, name: "Synthetic refund bank", currency: "JOD", openingBalanceMinor: 0,
    openingBalanceDate: payoutDate, isActive: true, isReconciliationTarget: true,
    createdBy: s.ownerUserId, createdAt: Date.now(), updatedAt: Date.now(),
  }));
  const rowArgs = { orgId: s.orgId, depositId: deposit._id };
  const reservation = await s.owner.mutation(api.openingDepositRefunds.reserveOpeningRefund, {
    ...rowArgs, method: "BANK_TRANSFER", bankAccountId, idempotencyKey: "return-reserve",
  });
  const refund = await s.owner.mutation(api.openingDepositRefunds.recordOpeningRefund, {
    ...rowArgs, ...reservation, payoutAt: Date.now(), payoutReference: "Transfer/B125", idempotencyKey: "return-refund",
  });
  await s.accountant.mutation(api.bankReconciliation.uploadStatementLines, {
    orgId: s.orgId, bankAccountId,
    rows: [{ statementDate: payoutDate, amountMinor: 100_000, description: "Returned Transfer/B125. Bank credit Return/471." }],
  });
  const [statement] = await s.owner.query(api.bankReconciliation.listStatementLines, { orgId: s.orgId, bankAccountId });
  const args = { orgId: s.orgId, originalRefundReference: "Transfer/B125", statementLineId: statement._id,
    bankReturnReference: "Return/471", confirmedIndependentBankEvidence: true as const, bankEvidenceReference: "BANK-VAULT-47", idempotencyKey: "return-confirm" };
  await expect(s.accountant.mutation(api.openingRefundReturns.recordBankReturn, args))
    .rejects.toThrow(/different approver/i);
  await expect(s.owner.mutation(api.openingRefundReturns.recordBankReturn, {
    ...args, bankEvidenceReference: args.bankReturnReference,
  })).rejects.toThrow(/independently checked bank evidence/i);
  const { actor, setPermissions } = await refundOperator(s, [PERMISSIONS.APPROVE_REQUESTS]);
  const beforeDeniedReturns = await counts(s);
  const beforeReturnRows = () => s.t.run(async ctx => ({
    deposit: await ctx.db.get(deposit._id), statement: await ctx.db.get(statement._id),
  }));
  const unmatched = await beforeReturnRows();
  const { foreignOrgId, foreignBankId } = await s.t.run(async ctx => {
    const orgId = await ctx.db.insert("organizations", { name: "Other refund org", createdAt: Date.now() });
    const roleId = await ctx.db.insert("roles", {
      orgId, name: "Finance approver", permissions: [PERMISSIONS.MANAGE_FINANCE, PERMISSIONS.APPROVE_REQUESTS],
    });
    await ctx.db.insert("memberships", { orgId, userId: s.ownerUserId, roleId });
    const foreignBankId = await ctx.db.insert("bankAccounts", {
      orgId, name: "Other refund bank", currency: "JOD", openingBalanceMinor: 0,
      openingBalanceDate: payoutDate, isActive: true, isReconciliationTarget: true,
      createdBy: s.ownerUserId, createdAt: Date.now(), updatedAt: Date.now(),
    });
    return { foreignOrgId: orgId, foreignBankId };
  });
  await expect(s.owner.mutation(api.openingRefundReturns.recordBankReturn, { ...args, orgId: foreignOrgId }))
    .rejects.toThrow(/record not found in this organization/i);
  await expect(s.owner.query(api.openingRefundReturns.archivedRefundRecovery, { orgId: foreignOrgId, statementLineId: statement._id }))
    .rejects.toThrow(/record not found in this organization/i);
  await expect(s.owner.mutation(api.openingDepositRefunds.reserveOpeningRefund, {
    orgId: foreignOrgId, depositId: deposit._id, method: "CASH", idempotencyKey: "foreign-refund-reservation",
  })).rejects.toThrow(/deposit not found/i);
  await expect(actor.mutation(api.openingRefundReturns.recordBankReturn, args))
    .rejects.toThrow("Missing required permissions: " + PERMISSIONS.MANAGE_FINANCE);
  await setPermissions([PERMISSIONS.MANAGE_FINANCE]);
  await expect(actor.mutation(api.openingRefundReturns.recordBankReturn, args))
    .rejects.toThrow("Missing required permissions: " + PERMISSIONS.APPROVE_REQUESTS);
  expect(await beforeReturnRows()).toEqual(unmatched);
  expect(await counts(s)).toEqual(beforeDeniedReturns);
  const restored = await s.owner.mutation(api.openingRefundReturns.recordBankReturn, args);
  await expect(s.owner.mutation(api.bankReconciliation.unmatch, { orgId: s.orgId, statementLineId: statement._id }))
    .rejects.toThrow(/linked to a recorded opening refund return/i);
  expect(await s.owner.mutation(api.openingRefundReturns.recordBankReturn, args)).toEqual(restored);
  await expect(s.owner.mutation(api.openingRefundReturns.recordBankReturn, { ...args, idempotencyKey: "duplicate-return" }))
    .rejects.toThrow();
  const rows = await s.t.run(async ctx => ({
    deposit: await ctx.db.get(deposit._id),
    original: await ctx.db.get(refund.paymentId),
    statement: await ctx.db.get(statement._id),
    lines: await ctx.db.query("journalLines").withIndex("by_journal_entry",
      q => q.eq("journalEntryId", restored.journalEntryId)).collect(),
  }));
  expect(rows.deposit).toMatchObject({ status: "HELD", releasedAmountMinor: 0, refundedAmountMinor: 0, releaseCount: 1 });
  expect(rows.original).toMatchObject({ direction: "OUT", status: "SETTLED", externalReference: "Transfer/B125" });
  expect(rows.statement).toMatchObject({ status: "MATCHED", openingDepositRefundReturnEventId: expect.any(String) });
  expect(rows.lines).toEqual(expect.arrayContaining([
    expect.objectContaining({ bankAccountId, debitMinor: 100_000, creditMinor: 0 }),
    expect.objectContaining({ accountId: s.deposits, debitMinor: 0, creditMinor: 100_000 }),
  ]));
  const report = await s.owner.query(api.accountingReports.customerDepositsReconciliation, { orgId: s.orgId });
  expect(report.byCurrency.JOD).toMatchObject({ glBalanceMinor: 150_000, subledgerBalanceMinor: 150_000, discrepancyMinor: 0 });
  const afterReturn = await beforeReturnRows();
  await expect(s.owner.mutation(api.openingDepositRefunds.reserveOpeningRefund, {
    ...rowArgs, method: "BANK_TRANSFER", bankAccountId: foreignBankId, idempotencyKey: "foreign-bank-reservation",
  })).rejects.toThrow(/bank account was not found in this organization/i);
  expect(await beforeReturnRows()).toEqual(afterReturn);
  const second = await s.owner.mutation(api.openingDepositRefunds.reserveOpeningRefund, {
    ...rowArgs, method: "BANK_TRANSFER", bankAccountId, idempotencyKey: "return-rereserve",
  });
  const secondRefund = await s.owner.mutation(api.openingDepositRefunds.recordOpeningRefund, {
    ...rowArgs, ...second, payoutAt: Date.now(), payoutReference: "Transfer-B126", idempotencyKey: "return-reref",
  });
  expect(secondRefund.journalEntryId).not.toBe(refund.journalEntryId);
  expect(await s.t.run(async ctx => ctx.db.get(deposit._id))).toMatchObject({ status: "REFUNDED", releaseCount: 2 });
  await s.owner.mutation(api.customers.softDelete, { orgId: s.orgId, customerId: s.customerA });
  await s.accountant.mutation(api.bankReconciliation.uploadStatementLines, {
    orgId: s.orgId, bankAccountId,
    rows: [{ statementDate: payoutDate, amountMinor: 100_000, description: "Return-472 of original Transfer-B126." }],
  });
  const [secondCredit] = await s.owner.query(api.bankReconciliation.listStatementLines, {
    orgId: s.orgId, bankAccountId, status: "UNMATCHED",
  });
  await s.owner.mutation(api.openingRefundReturns.recordBankReturn, {
    ...args, originalRefundReference: "Transfer-B126", bankReturnReference: "Return-472",
    bankEvidenceReference: "BANK-VAULT-48", statementLineId: secondCredit._id, idempotencyKey: "archived-customer-return",
  });
  expect(await s.t.run(async ctx => ctx.db.get(s.customerA))).toMatchObject({ isDeleted: true });
  expect(await s.t.run(async ctx => ctx.db.get(deposit._id))).toMatchObject({ status: "HELD", releasedAmountMinor: 0 });
  const recoveryArgs = { orgId: s.orgId, statementLineId: secondCredit._id };
  const archivedOpeningDeposit = {
    depositId: deposit._id, currency: "JOD", amountMinor: 100_000, reserved: false,
  };
  expect(await s.owner.query(api.openingRefundReturns.archivedRefundRecovery, recoveryArgs)).toEqual(archivedOpeningDeposit);
  expect(await s.accountant.query(api.openingRefundReturns.archivedRefundRecovery, recoveryArgs)).toEqual(archivedOpeningDeposit);
  expect(await s.owner.query(api.openingRefundReturns.archivedRefundRecovery, {
    ...recoveryArgs, statementLineId: statement._id,
  })).toBeNull();
  const { staffRoleId, staffId } = await s.t.run(async ctx => ({
    staffRoleId: await ctx.db.insert("roles", { orgId: s.orgId, name: "REFUND_APPROVER", permissions: [PERMISSIONS.APPROVE_REQUESTS] }),
    staffId: await ctx.db.insert("users", { clerkId: "od_refund_staff", email: "od_staff@test.com", name: "Refund Approver" }),
  }));
  await s.t.run(ctx => ctx.db.insert("memberships", { orgId: s.orgId, userId: staffId, roleId: staffRoleId }));
  const staff = s.t.withIdentity({ subject: "od_refund_staff" });
  const reserveArgs = { ...rowArgs, method: "BANK_TRANSFER" as const, bankAccountId, idempotencyKey: "archived-reserve" };
  await expect(staff.query(api.openingRefundReturns.archivedRefundRecovery, recoveryArgs)).rejects.toThrow();
  await expect(staff.mutation(api.openingDepositRefunds.reserveOpeningRefund, reserveArgs)).rejects.toThrow(/customer is unavailable/i);
  await s.t.run(ctx => ctx.db.patch(staffRoleId, { permissions: [PERMISSIONS.APPROVE_REQUESTS, PERMISSIONS.MANAGE_FINANCE] }));
  const archivedReservation = await staff.mutation(api.openingDepositRefunds.reserveOpeningRefund, reserveArgs);
  await s.t.run(ctx => ctx.db.patch(staffRoleId, { permissions: [PERMISSIONS.APPROVE_REQUESTS] }));
  await expect(staff.mutation(api.openingDepositRefunds.recordOpeningRefund, {
    ...rowArgs, ...archivedReservation, payoutAt: Date.now(), payoutReference: "Transfer-B127", idempotencyKey: "staff-denied",
  })).rejects.toThrow(/customer is unavailable/i);
  expect(await s.owner.query(api.openingRefundCustody.openingRefundReservation, rowArgs)).toMatchObject({ canRecover: true });
  const custody = await s.owner.mutation(api.openingRefundCustody.recoverOpeningRefundCustody, {
    ...rowArgs, expectedReservationKey: archivedReservation.reservationKey, idempotencyKey: "archived-new-custody",
    confirmedPaymentControlTransferred: true, reason: "Confirmed transfer of payment control",
  });
  const reissue = { ...rowArgs, ...custody, payoutAt: Date.now(),
    payoutReference: "Transfer-B127", idempotencyKey: "archived-reissue" };
  const archivedRefund = await s.owner.mutation(api.openingDepositRefunds.recordOpeningRefund, reissue);
  expect(await s.owner.mutation(api.openingDepositRefunds.recordOpeningRefund, reissue)).toEqual(archivedRefund);
  const completed = await s.t.run(async ctx => ({
    customer: await ctx.db.get(s.customerA), deposit: await ctx.db.get(deposit._id),
    payout: await ctx.db.get(archivedRefund.paymentId),
  }));
  expect(completed.customer).toMatchObject({ isDeleted: true });
  expect(completed.deposit).toMatchObject({ status: "REFUNDED", releaseCount: 3, refundedAmountMinor: 100_000 });
  expect(completed.payout).toMatchObject({ customerId: s.customerA, direction: "OUT", amountMinor: 100_000 });
  expect(await s.owner.query(api.openingRefundReturns.archivedRefundRecovery, recoveryArgs)).toBeNull();
});

test("a late bank return posts in today's open period without changing closed snapshots", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const payoutDate = Date.UTC(2026, 11, 29);
    const postingDate = Date.UTC(2026, 11, 31, 15);
    vi.setSystemTime(payoutDate + 60_000);
    const s = await seed();
    await postNamedDeposits(s);
    const { orgId } = s;
    const deposit = await s.t.run(ctx => ctx.db.query("deposits").withIndex("by_org_customer",
      q => q.eq("orgId", orgId).eq("customerId", s.customerA)).unique());
    if (!deposit) throw new Error("Missing opening deposit");
    const bankAccountId = await s.t.run(ctx => ctx.db.insert("bankAccounts", {
      orgId, name: "Synthetic late return bank", currency: "JOD", isActive: true,
      isReconciliationTarget: true, openingBalanceMinor: 0, openingBalanceDate: payoutDate,
      createdBy: s.ownerUserId, createdAt: payoutDate, updatedAt: payoutDate,
    }));
    const rowArgs = { orgId, depositId: deposit._id };
    const reserved = await s.owner.mutation(api.openingDepositRefunds.reserveOpeningRefund, {
      ...rowArgs, method: "BANK_TRANSFER", bankAccountId, idempotencyKey: "late-reserve",
    });
    await s.owner.mutation(api.openingDepositRefunds.recordOpeningRefund, {
      ...rowArgs, ...reserved, payoutAt: Date.now(), payoutReference: "PAY-LATE", idempotencyKey: "late-payout",
    });
    const [period] = await s.owner.query(api.accountingPeriods.list, { orgId });
    const periodBoundary = Date.UTC(2026, 11, 31, 12);
    await s.t.run(ctx => ctx.db.patch(period._id, { endDate: periodBoundary - 1 }));
    const closeArgs = { orgId, periodId: period._id };
    const checklist = await s.owner.query(api.accountingPeriods.closeChecklist, closeArgs);
    await s.owner.mutation(api.accountingPeriods.close, {
      ...closeArgs, acknowledgedWarnings: checklist.warnings, overrideReason: "Synthetic period close",
    });
    const closedSnapshots = () => s.t.run(async ctx => (await ctx.db.query("accountBalanceSnapshots").collect())
      .filter(snapshot => snapshot.periodId === period._id));
    const before = await closedSnapshots();
    expect(before.length).toBeGreaterThan(0);

    vi.setSystemTime(postingDate);
    const statementDate = payoutDate + DAY_MS;
    await s.accountant.mutation(api.bankReconciliation.uploadStatementLines, {
      orgId, bankAccountId,
      rows: [{ statementDate, amountMinor: 100_000, description: "Return RET-LATE for PAY-LATE" }],
    });
    const [statement] = await s.owner.query(api.bankReconciliation.listStatementLines, { orgId, bankAccountId });
    const args = {
      orgId, statementLineId: statement._id, originalRefundReference: "PAY-LATE", bankReturnReference: "RET-LATE",
      confirmedIndependentBankEvidence: true as const, bankEvidenceReference: "VAULT-LATE", idempotencyKey: "late-return",
    };
    await expect(s.owner.mutation(api.openingRefundReturns.recordBankReturn, args)).rejects.toThrow();
    expect(await s.t.run(ctx => ctx.db.get(deposit._id))).toMatchObject({ status: "REFUNDED" });
    const [unmatched] = await s.owner.query(api.bankReconciliation.listStatementLines, { orgId, bankAccountId });
    expect(unmatched).toMatchObject({ status: "UNMATCHED", statementDate });
    const nextPeriodId = await s.owner.mutation(api.accountingPeriods.create, {
      orgId, startDate: periodBoundary, endDate: Date.UTC(2026, 11, 31, 23, 59, 59, 999),
      fiscalYear: 2026, periodNumber: 2,
    });
    await s.owner.mutation(api.accountingPeriods.open, { orgId, periodId: nextPeriodId });
    const restored = await s.owner.mutation(api.openingRefundReturns.recordBankReturn, args);
    expect(await s.owner.mutation(api.openingRefundReturns.recordBankReturn, args)).toEqual(restored);
    const journal = await s.t.run(ctx => ctx.db.get(restored.journalEntryId));
    expect(journal).toMatchObject({ periodId: nextPeriodId, accountingDate: postingDate });
    const [matched] = await s.owner.query(api.bankReconciliation.listStatementLines, { orgId, bankAccountId });
    expect(matched).toMatchObject({ status: "MATCHED", statementDate, matchedJournalLineId: expect.any(String) });
    expect(await closedSnapshots()).toEqual(before);
    const report = await reconAt(s);
    expect(report.byCurrency.JOD).toMatchObject({ glBalanceMinor: 150_000, subledgerBalanceMinor: 150_000, discrepancyMinor: 0 });
  } finally {
    vi.useRealTimers();
  }
});

test("a refund reserved before year end records the actual payout in the next open period", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const reservedDate = Date.UTC(2026, 11, 31);
    const payoutDate = Date.UTC(2027, 0, 2);
    vi.setSystemTime(reservedDate + 60_000);
    const s = await seed();
    await postNamedDeposits(s);
    const { orgId } = s;
    const deposit = await s.t.run(ctx => ctx.db.query("deposits").withIndex("by_org_customer",
      q => q.eq("orgId", orgId).eq("customerId", s.customerA)).unique());
    if (!deposit) throw new Error("Missing opening deposit");
    const bankAccountId = await s.t.run(ctx => ctx.db.insert("bankAccounts", {
      orgId, name: "Synthetic rollover bank", currency: "JOD", isActive: true,
      isReconciliationTarget: true, openingBalanceMinor: 0, openingBalanceDate: reservedDate,
      createdBy: s.ownerUserId, createdAt: reservedDate, updatedAt: reservedDate,
    }));
    const { reservationKey } = await s.owner.mutation(api.openingDepositRefunds.reserveOpeningRefund, {
      orgId, depositId: deposit._id, method: "BANK_TRANSFER", bankAccountId, idempotencyKey: "rollover-reserve",
    });
    vi.setSystemTime(payoutDate + 60_000);
    const nextPeriodId = await s.owner.mutation(api.accountingPeriods.create, {
      orgId, startDate: Date.UTC(2027, 0, 1), endDate: Date.UTC(2027, 0, 31, 23, 59, 59, 999),
      fiscalYear: 2027, periodNumber: 1,
    });
    await s.owner.mutation(api.accountingPeriods.open, { orgId, periodId: nextPeriodId });
    const nextCloseArgs = { orgId, periodId: nextPeriodId };
    const checklist = await s.owner.query(api.accountingPeriods.closeChecklist, nextCloseArgs);
    await expect(s.owner.mutation(api.accountingPeriods.close, {
      ...nextCloseArgs, acknowledgedWarnings: checklist.warnings, overrideReason: "Synthetic period close",
    })).rejects.toThrow(/reserved opening deposit refunds/i);
    const args = { orgId, depositId: deposit._id, reservationKey, payoutAt: payoutDate,
      payoutReference: "ROLLOVER-1", idempotencyKey: "rollover-payout" };
    const result = await s.owner.mutation(api.openingDepositRefunds.recordOpeningRefund, args);
    expect(await s.owner.mutation(api.openingDepositRefunds.recordOpeningRefund, args)).toEqual(result);
    const posted = await s.t.run(async ctx => ({
      journal: await ctx.db.get(result.journalEntryId),
      payment: await ctx.db.get(result.paymentId),
      deposit: await ctx.db.get(deposit._id),
    }));
    expect(posted.journal).toMatchObject({ periodId: nextPeriodId, accountingDate: payoutDate });
    expect(posted.payment).toMatchObject({ receivedAt: payoutDate });
    expect(posted.deposit).toMatchObject({ status: "REFUNDED", refundedAmountMinor: 100_000 });
    expect(posted.deposit?.openingRefundReservation).toBeUndefined();
    expect(await counts(s)).toMatchObject({ journals: 2, canonicalPayments: 1, collectionPayments: 1, transactions: 1 });
    const afterPayoutChecklist = await s.owner.query(api.accountingPeriods.closeChecklist, nextCloseArgs);
    await expect(s.owner.mutation(api.accountingPeriods.close, {
      ...nextCloseArgs, acknowledgedWarnings: afterPayoutChecklist.warnings, overrideReason: "Synthetic period close",
    })).resolves.toBe(nextPeriodId);
  } finally {
    vi.useRealTimers();
  }
});

test("a bank refund refuses a closed period and can be recorded only once for a transfer reference", async () => {
  const s = await seed();
  await postNamedDeposits(s);
  const [security, reservation] = await s.t.run(async (ctx) => Promise.all([
    ctx.db.query("deposits").withIndex("by_org_customer", q => q.eq("orgId", s.orgId).eq("customerId", s.customerA)).unique(),
    ctx.db.query("deposits").withIndex("by_org_customer", q => q.eq("orgId", s.orgId).eq("customerId", s.customerB)).unique(),
  ]));
  if (!security || !reservation) throw new Error("Missing approved opening deposits");
  const bankAccountId = await s.t.run((ctx) => ctx.db.insert("bankAccounts", {
    orgId: s.orgId, name: "Synthetic refund bank", currency: "JOD",
    openingBalanceMinor: 0, openingBalanceDate: Date.now(), isActive: true, isReconciliationTarget: true,
    createdBy: s.ownerUserId, createdAt: Date.now(), updatedAt: Date.now(),
  }));
  const request = { orgId: s.orgId, depositId: security._id, method: "BANK_TRANSFER" as const,
    bankAccountId, idempotencyKey: "reserve-bank" };
  const { reservationKey } = await s.owner.mutation(api.openingDepositRefunds.reserveOpeningRefund, request);
  const args = { orgId: s.orgId, depositId: security._id, reservationKey,
    payoutReference: "Bank123", payoutAt: Date.now(), idempotencyKey: "bank-refund-001" };
  const [period] = await s.owner.query(api.accountingPeriods.list, { orgId: s.orgId });
  await expect(s.owner.mutation(api.accountingPeriods.close, {
    orgId: s.orgId, periodId: period._id, overrideReason: "Test override",
  })).rejects.toThrow(/reserved opening deposit refunds/i);
  await expect(s.owner.mutation(api.bankAccounts.deactivate, { orgId: s.orgId, bankAccountId }))
    .rejects.toThrow(/refunds reserved against this bank/i);
  await s.t.run((ctx) => ctx.db.patch(period._id, { status: "CLOSED" }));
  const before = await counts(s);
  await expect(s.owner.mutation(api.openingDepositRefunds.recordOpeningRefund, args)).rejects.toThrow(/closed/i);
  expect(await counts(s)).toEqual(before);
  await s.t.run((ctx) => ctx.db.patch(period._id, { status: "OPEN" }));
  const { journalEntryId, paymentId } = await s.owner.mutation(api.openingDepositRefunds.recordOpeningRefund, args);
  const posted = await s.t.run(async (ctx) => ({
    lines: await ctx.db.query("journalLines").withIndex("by_journal_entry", q => q.eq("journalEntryId", journalEntryId)).collect(),
    payment: await ctx.db.get(paymentId),
  }));
  expect(posted.lines).toContainEqual(expect.objectContaining({ bankAccountId, creditMinor: 100_000 }));
  const other = await s.owner.mutation(api.openingDepositRefunds.reserveOpeningRefund, {
    ...request, depositId: reservation._id, idempotencyKey: "reserve-other-bank",
  });
  await expect(s.owner.mutation(api.openingDepositRefunds.recordOpeningRefund, {
    ...args, depositId: reservation._id, reservationKey: other.reservationKey, payoutAt: Date.now(),
    payoutReference: "bank123", idempotencyKey: "bank-refund-002",
  })).rejects.toThrow(/reference is already recorded/i);
  if (!posted.payment?.accountingEventId) throw new Error("Missing persisted refund event");
  await expect(s.owner.mutation(internal.accountingLedger.reverse, {
    orgId: s.orgId, originalEventId: posted.payment.accountingEventId,
    reversalDate: Date.now(), reason: "Test generic reversal refusal", idempotencyKey: "opening-refund-reversal",
  })).rejects.toThrow(/cannot be reversed through the generic ledger/i);
  expect(await counts(s)).toMatchObject({ deposits: 2, journals: 2, transactions: 1, canonicalPayments: 1, collectionPayments: 1, events: 1 });
});

test("a named opening deposit materialises one HELD native row per customer only after accountant approval, with no cash, payment, voucher or extra GL line", async () => {
  const s = await seed();
  const draftId = await draftAndApprove(s, [securityRow(s), reservationRow(s)], 150_000);
  const pending = await counts(s);
  expect(pending.deposits).toBe(0);
  expect(pending.journals).toBe(0);

  await s.accountant.mutation(api.accountingCutover.approveOpeningBalance, { expectedVersion: 0,
    orgId: s.orgId,
    draftId: draftId as Id<"openingBalanceDrafts">,
  });
  const after = await counts(s);
  expect(after.deposits).toBe(2);
  expect(after.journals).toBe(1);
  expect(after.lines).toBe(2);
  expect(after.transactions).toBe(0);
  expect(after.canonicalPayments).toBe(0);
  expect(after.collectionPayments).toBe(0);
  expect(after.holds).toBe(0);
  expect(after.applications).toBe(0);
  expect(after.events).toBe(0);

  const rows = await s.t.run((ctx) => ctx.db.query("deposits").collect());
  const security = rows.find((row) => row.customerId === s.customerA);
  const reservation = rows.find((row) => row.customerId === s.customerB);
  expect(security).toMatchObject({
    origin: "OPENING",
    openingRowKey: "dep-security-1",
    openingDepositKind: "SECURITY",
    status: "HELD",
    holdActive: false,
    usesVehicleHoldRows: false,
    amountMinor: 100_000,
    currency: "JOD",
  });
  expect(security?.vehicleId).toBeUndefined();
  expect(security?.quoteId).toBeUndefined();
  expect(security?.method).toBeUndefined();
  expect(reservation).toMatchObject({
    origin: "OPENING",
    openingDepositKind: "RESERVATION",
    vehicleId: s.vehicleId,
    status: "HELD",
    holdActive: false,
    amountMinor: 50_000,
  });
  const draft = await s.t.run((ctx) => ctx.db.get(draftId as Id<"openingBalanceDrafts">));
  expect(draft?.allocationResults).toEqual([
    { kind: "CUSTOMER_DEPOSIT", rowKey: "dep-security-1", depositId: security?._id },
    { kind: "CUSTOMER_DEPOSIT", rowKey: "opening-deposit-row-1", depositId: reservation?._id },
  ]);
});

test("the owner's direct post refuses named deposits with a coded error before any write; the draft and approval route still posts them (F1, c23884)", async () => {
  const s = await seed();
  const baseline = await counts(s);
  for (const rows of [[securityRow(s)], [reservationRow(s)], [securityRow(s), reservationRow(s)]]) {
    const total = rows.reduce((sum, row) => sum + row.amountMinor, 0);
    await expect(
      s.owner.mutation(api.accountingCutover.postOpeningBalanceDirect, {
        orgId: s.orgId,
        expectedCurrency: "JOD",
        asOfDate: Date.now(),
        lines: linesFor(s, total),
        allocations: rows as never,
      }),
    ).rejects.toMatchObject({ data: { code: "OPENING_DEPOSIT_DIRECT_POST_REFUSED" } });
    // No journal, no draft, no deposit row, no application, nothing.
    expect(await counts(s)).toEqual(baseline);
  }

  // The refusal leaves the org able to open the same rows through the approval route.
  await postNamedDeposits(s);
  const after = await counts(s);
  expect(after.deposits).toBe(2);
  expect(after.journals).toBe(1);
  const draft = await s.t.run(async (ctx) => (await ctx.db.query("openingBalanceDrafts").collect())[0]);
  expect(draft?.status).toBe("POSTED");
  expect(draft?.autoApproved).toBe(false);
});

test("a named opening deposit that fails validation leaves no draft, row, journal or payment behind", async () => {
  const s = await seed();
  const foreignOrg = await s.t.run((ctx) =>
    ctx.db.insert("organizations", { name: "Foreign org", createdAt: Date.now() }),
  );
  const foreignCustomer = await s.t.run((ctx) =>
    ctx.db.insert("customers", { orgId: foreignOrg, firstName: "Foreign", lastName: "Customer" }),
  );
  const foreignVehicle = await s.t.run((ctx) =>
    ctx.db.insert("vehicles", {
      orgId: foreignOrg,
      make: "Foreign",
      model: "Car",
      year: 2024,
      mileage: 0,
      color: "Gray",
      fuelType: "Gas",
      transmission: "Auto",
      sellingPrice: 1,
      status: "AVAILABLE",
    }),
  );
  const sourced = await s.t.run((ctx) =>
    ctx.db.insert("vehicles", {
      orgId: s.orgId,
      make: "Sourced",
      model: "Car",
      year: 2024,
      mileage: 0,
      color: "Gray",
      fuelType: "Gas",
      transmission: "Auto",
      sellingPrice: 1,
      status: "AVAILABLE",
      sourceType: "SOURCED",
    }),
  );
  const deletedCustomer = await s.t.run((ctx) =>
    ctx.db.insert("customers", { orgId: s.orgId, firstName: "Gone", lastName: "Customer", isDeleted: true }),
  );
  const baseline = await counts(s);
  const cases: Array<[string, unknown[], number, RegExp | string]> = [
    ["foreign customer", [securityRow(s, { customerId: foreignCustomer })], 100_000, "OPENING_DEPOSIT_CUSTOMER_NOT_FOUND"],
    ["foreign vehicle", [reservationRow(s, { vehicleId: foreignVehicle })], 50_000, "OPENING_DEPOSIT_VEHICLE_NOT_FOUND"],
    ["sourced vehicle", [reservationRow(s, { vehicleId: sourced })], 50_000, "OPENING_DEPOSIT_VEHICLE_NOT_HOLDABLE"],
    ["deleted customer", [securityRow(s, { customerId: deletedCustomer })], 100_000, "OPENING_DEPOSIT_CUSTOMER_UNAVAILABLE"],
    ["duplicate row key", [securityRow(s), reservationRow(s, { rowKey: "dep-security-1" })], 150_000, /row keys must be unique/],
    ["sum mismatch", [securityRow(s), reservationRow(s)], 160_000, /exactly match their declared control balance/],
    ["zero amount", [securityRow(s, { amountMinor: 0 })], 100_000, /positive whole minor-unit/],
    ["fractional amount", [securityRow(s, { amountMinor: 100_000.5 })], 100_000, /positive whole minor-unit/],
    ["security with a vehicle", [securityRow(s, { vehicleId: s.vehicleId })], 100_000, "OPENING_DEPOSIT_SECURITY_NAMES_VEHICLE"],
    [
      "duplicate customer and vehicle reservation",
      [reservationRow(s), reservationRow(s, { rowKey: "opening-deposit-row-2" })],
      100_000,
      "OPENING_DEPOSIT_DUPLICATE_RESERVATION",
    ],
    [
      "unnamed pool mixed on the same control",
      [
        securityRow(s),
        {
          kind: "UNALLOCATED_LIABILITY" as const,
          rowKey: "pool-1",
          accountId: s.deposits,
          amountMinor: 50_000,
          purpose: "CUSTOMER_DEPOSIT" as const,
          title: "Unnamed pool",
        },
      ],
      150_000,
      /one explicitly declared allocation family/,
    ],
  ];
  for (const [label, allocations, total, refusal] of cases) {
    // A business refusal, not the argument validator rejecting an unknown shape.
    // A string is a coded refusal (EN/AR through ServerError_<code>); a RegExp is a plain validation text.
    if (typeof refusal === "string")
      await expect(draftCall(s, allocations, total), label).rejects.toMatchObject({ data: { code: refusal } });
    else await expect(draftCall(s, allocations, total), label).rejects.toThrow(refusal);
    expect(await counts(s), label).toEqual(baseline);
  }
});

test("a named opening deposit keeps an exact fils amount at JOD scale 3 end to end (123.457 JOD)", async () => {
  // Characterisation test (it passes before and after the coded-error change): it closes the Seat 1 gap
  // that every earlier amount was a whole number of dinars.
  const s = await seed();
  const FILS = 123_457;
  const draftId = await draftAndApprove(s, [securityRow(s, { amountMinor: FILS })], FILS);
  await s.accountant.mutation(api.accountingCutover.approveOpeningBalance, { expectedVersion: 0,
    orgId: s.orgId,
    draftId: draftId as Id<"openingBalanceDrafts">,
  });
  const [row] = await s.t.run((ctx) => ctx.db.query("deposits").collect());
  expect(row).toMatchObject({ amountMinor: FILS, amount: 123.457, currency: "JOD", status: "HELD" });
  const lines = await s.t.run((ctx) => ctx.db.query("journalLines").collect());
  expect(lines.map((line) => [line.debitMinor ?? 0, line.creditMinor ?? 0]).sort()).toEqual([
    [0, FILS],
    [FILS, 0],
  ]);
  const recon = await s.owner.query(api.accountingReports.customerDepositsReconciliation, { orgId: s.orgId });
  expect(recon.byCurrency.JOD).toMatchObject({
    glBalanceMinor: FILS,
    subledgerBalanceMinor: FILS,
    discrepancyMinor: 0,
  });
  expect(recon.isReconciled).toBe(true);
});

test("a named opening deposit cannot sit on a custom liability account", async () => {
  const s = await seed();
  const custom = await s.owner.mutation(api.chartOfAccounts.create, {
    orgId: s.orgId,
    code: "2999",
    name: "Custom deposits",
    type: "LIABILITY",
    normalBalance: "CREDIT",
    currencyRestriction: "JOD",
    isControlAccount: true,
    allowManualPosting: false,
  });
  const baseline = await counts(s);
  await expect(
    s.owner.mutation(api.accountingCutover.draftOpeningBalance, {
      orgId: s.orgId,
      expectedCurrency: "JOD",
      asOfDate: Date.now(),
      lines: [
        { accountId: s.cash, debitMinor: 100_000, creditMinor: 0 },
        { accountId: custom, debitMinor: 0, creditMinor: 100_000 },
      ],
      allocations: [securityRow(s, { accountId: custom })] as never,
    }),
  ).rejects.toThrow(/does not match its active control account/);
  expect(await counts(s)).toEqual(baseline);
});

test("release, forfeit and void of an opening deposit refuse server-side with a coded refusal before any write, and the pilot switches are unchanged", async () => {
  expect(CUSTOMER_CREDIT_PAYOUT_PILOT_DISABLED).toBe(true);
  expect(SALE_INVOICE_RECEIPT_DOORS_PILOT_DISABLED).toBe(false); // SCRUM-968 PR 4: receipt doors ship open
  expect(DEPOSIT_OTHER_TREATMENT_PILOT_DISABLED).toBe(true);

  const s = await seed();
  await postNamedDeposits(s);
  const rows = await s.t.run((ctx) => ctx.db.query("deposits").collect());
  const baseline = await counts(s);
  const before = await s.t.run((ctx) => ctx.db.query("deposits").collect());
  for (const row of rows) {
    for (const resolution of ["REFUNDED", "FORFEITED"] as const) {
      await expect(
        s.accountant.mutation(api.deposits.release, {
          orgId: s.orgId,
          depositId: row._id,
          resolution,
          ...(resolution === "REFUNDED" ? { refundMethod: "CASH" as const } : {}),
          idempotencyKey: `od-release-${row._id}-${resolution}`,
        }),
      ).rejects.toMatchObject({ data: { code: "OPENING_DEPOSIT_PAYOUT_REFUSED" } });
    }
    await expect(
      s.accountant.mutation(api.deposits.voidDeposit, { orgId: s.orgId, depositId: row._id }),
    ).rejects.toMatchObject({ data: { code: "OPENING_DEPOSIT_PAYOUT_REFUSED" } });
  }
  expect(await counts(s)).toEqual(baseline);
  expect(await s.t.run((ctx) => ctx.db.query("deposits").collect())).toEqual(before);
});

test("the deposits reconciliation matches the control to the opening rows and labels any difference without posting", async () => {
  const s = await seed();
  await postNamedDeposits(s);
  const clean = await s.owner.query(api.accountingReports.customerDepositsReconciliation, {
    orgId: s.orgId,
  });
  expect(clean.isReconciled).toBe(true);
  expect(clean.byCurrency.JOD).toMatchObject({
    glBalanceMinor: 150_000,
    subledgerBalanceMinor: 150_000,
    discrepancyMinor: 0,
  });
  expect(clean.attributionStatus).toBe("ATTRIBUTED");
  expect(clean.unexplainedOpeningDifference).toBeNull();

  // Drift the subledger side only. Nothing may be posted to hide it.
  const journalsBefore = (await counts(s)).journals;
  const linesBefore = (await counts(s)).lines;
  const row = await s.t.run(async (ctx) =>
    (await ctx.db.query("deposits").collect()).find((d) => d.customerId === s.customerA),
  );
  if (!row) throw new Error("Missing opening deposit");
  await s.t.run((ctx) => ctx.db.patch(row._id, { amountMinor: 90_000, amount: 90 }));
  const drift = await s.owner.query(api.accountingReports.customerDepositsReconciliation, {
    orgId: s.orgId,
  });
  expect(drift.isReconciled).toBe(false);
  expect(drift.byCurrency.JOD.discrepancyMinor).toBe(10_000);
  expect(drift.unexplainedOpeningDifference).toEqual({
    label: {
      en: "Unexplained opening-balance reconciliation difference",
      ar: "فرق أرصدة افتتاحية غير مفسر قيد المطابقة",
    },
    currencies: ["JOD"],
  });
  const after = await counts(s);
  expect(after.journals).toBe(journalsBefore);
  expect(after.lines).toBe(linesBefore);
});

// ── Sale consumption (the only door that spends an opening deposit) ─────────────────────────────

const SALE_PRICE = 100; // JOD; equals a 100_000 minor-unit reservation
const SALE_DATE = Date.now(); // fixed so a replayed request has the same fingerprint
function sell(
  s: Seed,
  vehicleId: Id<"vehicles">,
  customerId: Id<"customers">,
  key: string = crypto.randomUUID(),
  quoteId?: Id<"quotes">,
) {
  return s.owner.mutation(api.sales.create, {
    idempotencyKey: key,
    orgId: s.orgId,
    vehicleId,
    customerId,
    salespersonId: s.ownerUserId,
    salePrice: SALE_PRICE,
    saleDate: SALE_DATE,
    status: "COMPLETED" as const,
    ...(quoteId ? { quoteId } : {}),
  });
}
async function postOne(s: Seed, row: Record<string, unknown>, totalMinor: number) {
  const draftId = await draftAndApprove(s, [row], totalMinor);
  await s.accountant.mutation(api.accountingCutover.approveOpeningBalance, { expectedVersion: 0,
    orgId: s.orgId,
    draftId: draftId as Id<"openingBalanceDrafts">,
  });
}
const REFUSED_UNPAID = /full payment is recorded as a deposit/;

test("a reservation deposit pays the named car's cash sale once: APPLIED, one application, liability released, replay and second pass add nothing", async () => {
  const s = await seed();
  await postOne(s, reservationRow(s, { amountMinor: 100_000 }), 100_000);

  const saleId = await sell(s, s.vehicleId, s.customerB, "od-sale-1");
  const deposit = await s.t.run(async (ctx) => (await ctx.db.query("deposits").collect())[0]);
  expect(deposit).toMatchObject({ status: "APPLIED", holdActive: false, resolutionSaleId: saleId, origin: "OPENING" });
  const applications = await s.t.run((ctx) => ctx.db.query("depositApplications").collect());
  expect(applications).toHaveLength(1);
  expect(applications[0]).toMatchObject({
    depositId: deposit._id,
    saleId,
    customerId: s.customerB,
    vehicleId: s.vehicleId,
    amountMinor: 100_000,
    treatment: "CUSTOMER_RECEIVABLE",
    status: "APPLIED",
  });

  // The liability is released exactly once and the subledger agrees with the control.
  const recon = await s.owner.query(api.accountingReports.customerDepositsReconciliation, { orgId: s.orgId });
  expect(recon.byCurrency.JOD).toMatchObject({ glBalanceMinor: 0, subledgerBalanceMinor: 0, discrepancyMinor: 0 });
  expect(recon.isReconciled).toBe(true);

  // A retried request and a second pass over the same customer take nothing more.
  expect(await sell(s, s.vehicleId, s.customerB, "od-sale-1")).toBe(saleId);
  const again = await s.t.run((ctx) =>
    applyOpeningDepositsToSale(ctx, {
      orgId: s.orgId,
      customerId: s.customerB,
      vehicleId: s.vehicleId,
      saleId,
      currency: "JOD",
      capMinor: 100_000,
      actorId: s.ownerUserId,
      occurredAt: Date.now(),
    }),
  );
  expect(again).toEqual([]);
  expect(await s.t.run((ctx) => ctx.db.query("depositApplications").collect())).toHaveLength(1);
  const recon2 = await s.owner.query(api.accountingReports.customerDepositsReconciliation, { orgId: s.orgId });
  expect(recon2.byCurrency.JOD.glBalanceMinor).toBe(0);
});

test("an opening deposit that does not belong to this sale pays nothing: other car, security kind, or a row larger than the bill", async () => {
  const s = await seed();
  await postOne(s, reservationRow(s, { amountMinor: 100_000 }), 100_000);
  const baseline = await counts(s);

  // Reserved for another car.
  await expect(sell(s, s.otherVehicleId, s.customerB)).rejects.toThrow(REFUSED_UNPAID);
  expect(await counts(s)).toEqual(baseline);
  expect((await s.t.run((ctx) => ctx.db.query("deposits").collect()))[0]?.status).toBe("HELD");

  // Someone else's customer credit is not this customer's.
  await expect(sell(s, s.vehicleId, s.customerA)).rejects.toThrow(REFUSED_UNPAID);
  expect(await counts(s)).toEqual(baseline);

  // A row larger than the bill is never taken part-way: it stays HELD.
  const s2 = await seed();
  await postOne(s2, reservationRow(s2, { amountMinor: 150_000 }), 150_000);
  const baseline2 = await counts(s2);
  await expect(sell(s2, s2.vehicleId, s2.customerB)).rejects.toThrow(REFUSED_UNPAID);
  expect(await counts(s2)).toEqual(baseline2);
  expect((await s2.t.run((ctx) => ctx.db.query("deposits").collect()))[0]?.status).toBe("HELD");

  // A security deposit is never spent on a car.
  const s3 = await seed();
  await postOne(s3, securityRow(s3, { customerId: s3.customerB, amountMinor: 100_000 }), 100_000);
  const baseline3 = await counts(s3);
  await expect(sell(s3, s3.vehicleId, s3.customerB)).rejects.toThrow(REFUSED_UNPAID);
  expect(await counts(s3)).toEqual(baseline3);
  expect((await s3.t.run((ctx) => ctx.db.query("deposits").collect()))[0]?.status).toBe("HELD");
});

test("a reservation with no VIN is customer credit: applied to that customer's sale, never to another customer's", async () => {
  const s = await seed();
  await postOne(s, reservationRow(s, { amountMinor: 100_000, vehicleId: undefined }), 100_000);
  const row = (await s.t.run((ctx) => ctx.db.query("deposits").collect()))[0];
  expect(row?.vehicleId).toBeUndefined();
  await expect(sell(s, s.vehicleId, s.customerA)).rejects.toThrow(REFUSED_UNPAID);
  const saleId = await sell(s, s.otherVehicleId, s.customerB);
  const after = (await s.t.run((ctx) => ctx.db.query("deposits").collect()))[0];
  expect(after).toMatchObject({ status: "APPLIED", resolutionSaleId: saleId });
});

test("cancelling a sale that applied an opening deposit refuses with a coded error before any write", async () => {
  const s = await seed();
  await postOne(s, reservationRow(s, { amountMinor: 100_000 }), 100_000);
  const saleId = await sell(s, s.vehicleId, s.customerB);
  const baseline = await counts(s);
  const depositsBefore = await s.t.run((ctx) => ctx.db.query("deposits").collect());
  const salesBefore = await s.t.run((ctx) => ctx.db.query("sales").collect());

  await expect(
    s.accountant.mutation(api.sales.update, { orgId: s.orgId, saleId, status: "CANCELLED" as const }),
  ).rejects.toMatchObject({ data: { code: "OPENING_DEPOSIT_REVERSAL_REFUSED" } });

  expect(await counts(s)).toEqual(baseline);
  expect(await s.t.run((ctx) => ctx.db.query("deposits").collect())).toEqual(depositsBefore);
  expect(await s.t.run((ctx) => ctx.db.query("sales").collect())).toEqual(salesBefore);
});
test("the payout executor and the application reversal each refuse an opening deposit by themselves, behind the doors", async () => {
  const s = await seed();
  await postOne(s, reservationRow(s, { amountMinor: 100_000 }), 100_000);
  const deposit = (await s.t.run((ctx) => ctx.db.query("deposits").collect()))[0];
  const baseline = await counts(s);

  // payOutDepositSlice is the executor every refund and forfeiture reaches; called directly, with every door bypassed.
  await expect(
    s.t.run((ctx) =>
      payOutDepositSlice(ctx, {
        orgId: s.orgId,
        deposit,
        holdId: "unused-hold" as unknown as Id<"depositVehicleHolds">,
        vehicleId: s.vehicleId,
        amountMinor: 50_000,
        currency: "JOD",
        resolution: "REFUNDED",
        refundMethod: "CASH",
        actorId: s.ownerUserId,
        occurredAt: Date.now(),
      }),
    ),
  ).rejects.toMatchObject({ data: { code: "OPENING_DEPOSIT_PAYOUT_REFUSED" } });
  expect(await counts(s)).toEqual(baseline);

  // Reversing the application of an opening deposit is refused for the whole sale, whichever door asks.
  const saleId = await sell(s, s.vehicleId, s.customerB);
  const afterSale = await counts(s);
  await expect(
    s.t.run((ctx) =>
      reverseDepositApplicationsForSale(ctx, {
        orgId: s.orgId,
        saleId,
        reason: "test",
        actorId: s.ownerUserId,
        reversalDate: Date.now(),
      }),
    ),
  ).rejects.toMatchObject({ data: { code: "OPENING_DEPOSIT_REVERSAL_REFUSED" } });
  expect(await counts(s)).toEqual(afterSale);
  const applications = await s.t.run((ctx) => ctx.db.query("depositApplications").collect());
  expect(applications.map((a) => a.status)).toEqual(["APPLIED"]);
});
async function quoteWithReceiptDeposit(s: Seed, amount: number) {
  const quoteId = await s.t.run((ctx) =>
    ctx.db.insert("quotes", {
      orgId: s.orgId,
      customerId: s.customerB,
      vehicleId: s.vehicleId,
      vehiclePrice: SALE_PRICE,
      downPayment: 0,
      termMonths: 0,
      status: "ACCEPTED",
      createdBy: s.ownerUserId,
      createdAt: Date.now(),
    }),
  );
  await s.owner.mutation(api.deposits.create, {
    idempotencyKey: crypto.randomUUID(),
    orgId: s.orgId,
    quoteId,
    amount,
    method: "CASH" as const,
  });
  return quoteId;
}

test("a receipt deposit on the quote and an opening reservation together pay one cash sale; an opening row that overshoots the remainder stays HELD", async () => {
  const s = await seed();
  await postOne(s, reservationRow(s, { amountMinor: 60_000 }), 60_000);
  const quoteId = await quoteWithReceiptDeposit(s, 40);
  const saleId = await sell(s, s.vehicleId, s.customerB, "od-mixed-1", quoteId);
  const rows = await s.t.run((ctx) => ctx.db.query("deposits").collect());
  expect(rows.map((r) => r.status).sort()).toEqual(["APPLIED", "APPLIED"]);
  expect(rows.every((r) => r.resolutionSaleId === saleId)).toBe(true);
  const applications = await s.t.run((ctx) => ctx.db.query("depositApplications").collect());
  expect(applications.map((a) => a.amountMinor).sort((a, b) => a - b)).toEqual([40_000, 60_000]);

  // 40 + 70 would exceed the 100 bill: the opening row is not taken part-way, so the sale is refused unpaid.
  const s2 = await seed();
  await postOne(s2, reservationRow(s2, { amountMinor: 70_000 }), 70_000);
  const quote2 = await quoteWithReceiptDeposit(s2, 40);
  const baseline = await counts(s2);
  await expect(sell(s2, s2.vehicleId, s2.customerB, "od-mixed-2", quote2)).rejects.toThrow(REFUSED_UNPAID);
  expect(await counts(s2)).toEqual(baseline);
  const heldRows = await s2.t.run((ctx) => ctx.db.query("deposits").collect());
  expect(heldRows.map((r) => r.status)).toEqual(["HELD", "HELD"]);
});
test("an organization with no opening balance still sees a plain difference, never the opening-balance label", async () => {
  const s = await seed();
  await s.t.run((ctx) =>
    ctx.db.insert("deposits", {
      orgId: s.orgId,
      customerId: s.customerA,
      amount: 10,
      amountMinor: 10_000,
      currency: "JOD",
      status: "HELD",
      holdActive: false,
      usesVehicleHoldRows: false,
      createdBy: s.ownerUserId,
      createdAt: Date.now(),
    }),
  );
  const result = await s.owner.query(api.accountingReports.customerDepositsReconciliation, { orgId: s.orgId });
  expect(result.isReconciled).toBe(false);
  expect(Math.abs(result.byCurrency.JOD.discrepancyMinor)).toBe(10_000);
  expect(result.unexplainedOpeningDifference).toBeNull();
});
// ── The deposits reconciliation is point-in-time, never current-vs-dated (F2, round-1 review) ─────
//
// The GL side is read as of `toDate`; the subledger side used to subtract CURRENT applications, so a
// reservation applied to a LATER sale showed a false difference. The deposit side records no per-release
// date (releasedAmountMinor is cumulative; resolvedAt is overwritten by the last event), so it cannot be
// restated exactly to an earlier date. These tests pin the truthful alternative: UNAVAILABLE, never a
// invented difference, and never read as reconciled.

const RECON_YEAR = new Date().getUTCFullYear();
const OPENED_AT = Date.UTC(RECON_YEAR, 0, 2, 12);
const CUTOFF = Date.UTC(RECON_YEAR, 0, 3, 12);
const SOLD_AT = Date.UTC(RECON_YEAR, 0, 4, 12);

async function openReservationAt(s: Seed, asOfDate: number) {
  const { draftId } = await s.owner.mutation(api.accountingCutover.draftOpeningBalance, {
    orgId: s.orgId,
    expectedCurrency: "JOD",
    asOfDate,
    lines: linesFor(s, 100_000),
    allocations: [reservationRow(s, { amountMinor: 100_000 })] as never,
  });
  await s.accountant.mutation(api.accountingCutover.approveOpeningBalance, { expectedVersion: 0,
    orgId: s.orgId,
    draftId: draftId as Id<"openingBalanceDrafts">,
  });
}
function sellAt(s: Seed, saleDate: number) {
  return s.owner.mutation(api.sales.create, {
    idempotencyKey: `od-asof-${saleDate}`,
    orgId: s.orgId,
    vehicleId: s.vehicleId,
    customerId: s.customerB,
    salespersonId: s.ownerUserId,
    salePrice: SALE_PRICE,
    saleDate,
    status: "COMPLETED" as const,
  });
}
function reconAt(s: Seed, toDate?: number) {
  return s.owner.query(api.accountingReports.customerDepositsReconciliation, {
    orgId: s.orgId,
    ...(toDate === undefined ? {} : { toDate }),
  });
}
const UNAVAILABLE_NO_CLAIM = {
  status: "UNAVAILABLE",
  isReconciled: false,
  currencies: [],
  byCurrency: {},
  unexplainedOpeningDifference: null,
};

test("a reservation opened, then applied to a LATER sale, reconciles at a date before that sale without inventing a difference (F2 repro)", async () => {
  const s = await seed();
  await openReservationAt(s, OPENED_AT);
  await sellAt(s, SOLD_AT);

  // The repro: GL as of CUTOFF still carries the 100 JOD, and the application belongs to a later sale.
  const atCutoff = await reconAt(s, CUTOFF);
  expect(atCutoff).toMatchObject({ ...UNAVAILABLE_NO_CLAIM, unavailableReason: "POST_CUTOFF_ACTIVITY" });

  // Today's comparison is unchanged: both sides are current and agree.
  const current = await reconAt(s);
  expect(current).toMatchObject({ status: "AVAILABLE", isReconciled: true });
  expect(current.byCurrency.JOD).toMatchObject({ glBalanceMinor: 0, subledgerBalanceMinor: 0, discrepancyMinor: 0 });
  // A date after every deposit event is the same current comparison.
  const later = await reconAt(s, Date.now() + 86_400_000);
  expect(later).toMatchObject({ status: "AVAILABLE", isReconciled: true });
  expect(later.byCurrency.JOD.discrepancyMinor).toBe(0);
});

test("an application dated after the cutoff alone makes the comparison UNAVAILABLE; with no later activity the cutoff comparison is exact", async () => {
  const s = await seed();
  await openReservationAt(s, OPENED_AT);
  // Isolate the application: the row itself was created and last touched on the opening date.
  const row = await s.t.run(async (ctx) => (await ctx.db.query("deposits").collect())[0]);
  await s.t.run((ctx) => ctx.db.patch(row._id, { createdAt: OPENED_AT }));

  const before = await reconAt(s, CUTOFF);
  expect(before).toMatchObject({ status: "AVAILABLE", isReconciled: true });
  expect(before.byCurrency.JOD).toMatchObject({ glBalanceMinor: 100_000, subledgerBalanceMinor: 100_000, discrepancyMinor: 0 });

  await sellAt(s, SOLD_AT);
  await s.t.run((ctx) => ctx.db.patch(row._id, { createdAt: OPENED_AT, resolvedAt: OPENED_AT }));
  const after = await reconAt(s, CUTOFF);
  expect(after).toMatchObject({ ...UNAVAILABLE_NO_CLAIM, unavailableReason: "POST_CUTOFF_ACTIVITY" });
  const apps = await s.t.run((ctx) => ctx.db.query("depositApplications").collect());
  expect(apps).toHaveLength(1);
  expect(apps[0].appliedAt).toBeGreaterThan(CUTOFF);
});

test("a non-finite toDate is refused as UNAVAILABLE and never read against the ledger", async () => {
  const s = await seed();
  await openReservationAt(s, OPENED_AT);
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const result = await s.t.run((ctx) => computeCustomerDepositsReconciliation(ctx, s.orgId, bad));
    expect(result, String(bad)).toMatchObject({ ...UNAVAILABLE_NO_CLAIM, unavailableReason: "INVALID_DATE" });
  }
});

test("period close reports an UNAVAILABLE deposits comparison as its own warning, never as a difference or as reconciled", async () => {
  const s = await seed();
  await openReservationAt(s, OPENED_AT);
  await sellAt(s, SOLD_AT);
  const [period] = await s.owner.query(api.accountingPeriods.list, { orgId: s.orgId });
  await s.t.run((ctx) => ctx.db.patch(period._id, { endDate: CUTOFF }));

  const checklist = await s.owner.query(api.accountingPeriods.closeChecklist, {
    orgId: s.orgId,
    periodId: period._id,
  });
  expect(checklist.warnings).toContain(CUSTOMER_DEPOSITS_RECON_UNAVAILABLE_WARNING);
  expect(checklist.warnings.filter((w: string) => /Customer deposits subledger does not reconcile/.test(w))).toEqual([]);
  expect(checklist.customerDepositsReconciliation).toMatchObject({ status: "UNAVAILABLE", isReconciled: false });
});
// ── Round 2 (Seat 2 P1): ONE effective cutoff, and the opening row's accounting date counts ─────
//
// (a) An opening approved today but DATED tomorrow: the row exists now, the GL credit is dated tomorrow,
//     so a cutoff before tomorrow saw GL 0 against deposits 100 and invented a -100 difference.
// (b) A reservation applied to a sale dated tomorrow, with `toDate` omitted: the activity scan was skipped
//     while the GL was still read to Date.now(), so +100 was invented.
const DAY = 86_400_000;
const HOUR = 3_600_000;

test("an opening deposit whose opening date is AFTER the cutoff is UNAVAILABLE, never GL 0 against deposits 100 (round-2 repro a)", async () => {
  const s = await seed();
  const openingDate = Date.now() + DAY;
  await openReservationAt(s, openingDate);

  const result = await reconAt(s, Date.now() + HOUR);
  expect(result).toMatchObject({ ...UNAVAILABLE_NO_CLAIM, unavailableReason: "POST_CUTOFF_ACTIVITY" });
  expect(result.byCurrency).toEqual({});

  // Once the cutoff reaches the opening date both sides carry it and agree.
  const onTime = await reconAt(s, openingDate + HOUR);
  expect(onTime).toMatchObject({ status: "AVAILABLE", isReconciled: true });
  expect(onTime.byCurrency.JOD).toMatchObject({ glBalanceMinor: 100_000, subledgerBalanceMinor: 100_000, discrepancyMinor: 0 });
});

test("with toDate OMITTED the default 'now' cutoff gets the same activity guard: a sale dated tomorrow is UNAVAILABLE, never +100 (round-2 repro b)", async () => {
  const s = await seed();
  await openReservationAt(s, Date.now() - DAY);
  await sellAt(s, Date.now() + DAY);
  const apps = await s.t.run((ctx) => ctx.db.query("depositApplications").collect());
  expect(apps).toHaveLength(1);
  expect(apps[0].appliedAt).toBeGreaterThan(Date.now());

  const omitted = await reconAt(s);
  expect(omitted).toMatchObject({ ...UNAVAILABLE_NO_CLAIM, unavailableReason: "POST_CUTOFF_ACTIVITY" });
  expect(omitted.byCurrency).toEqual({});

  // The explicit cutoff, in the same instant, answers the same way: one rule for both spellings of "now".
  const explicit = await reconAt(s, Date.now());
  expect(explicit).toMatchObject({ ...UNAVAILABLE_NO_CLAIM, unavailableReason: "POST_CUTOFF_ACTIVITY" });
  // Neither call wrote anything: a reconciliation never posts a correction.
  const journals = await s.t.run((ctx) => ctx.db.query("journalEntries").collect());
  expect(journals.map((j) => j.status)).not.toContain("DRAFT");
});

// ── Round 2 (Seat 1): every dated clause of the activity guard is pinned by a test that isolates it ──
//
// Each case below leaves ONE stamp after the cutoff and every other stamp on or before it, and first
// proves that without that stamp the comparison is AVAILABLE, so the stamp is the sole cause. Removing
// the matching clause from `scanDepositActivityAfter` (or one of its helpers) turns the case red.

async function isolatedOpeningRow(s: Seed) {
  await openReservationAt(s, OPENED_AT);
  const row = await s.t.run(async (ctx) => (await ctx.db.query("deposits").collect())[0]);
  await s.t.run((ctx) => ctx.db.patch(row._id, { createdAt: OPENED_AT }));
  const control = await reconAt(s, CUTOFF);
  expect(control, "control: nothing is later than the cutoff").toMatchObject({ status: "AVAILABLE", isReconciled: true });
  return row;
}

test("a deposit RECEIVED after the cutoff makes the comparison UNAVAILABLE (createdAt)", async () => {
  const s = await seed();
  const row = await isolatedOpeningRow(s);
  await s.t.run((ctx) => ctx.db.patch(row._id, { createdAt: SOLD_AT }));
  expect(await reconAt(s, CUTOFF)).toMatchObject({ ...UNAVAILABLE_NO_CLAIM, unavailableReason: "POST_CUTOFF_ACTIVITY" });
});

test.each([
  ["refunded", "REFUNDED" as const],
  ["voided", "VOIDED" as const],
  ["forfeited", "FORFEITED" as const],
])("a deposit %s after the cutoff makes the comparison UNAVAILABLE (resolvedAt)", async (_label, status) => {
  const s = await seed();
  const row = await isolatedOpeningRow(s);
  await s.t.run((ctx) => ctx.db.patch(row._id, { status, resolvedAt: SOLD_AT }));
  expect(await reconAt(s, CUTOFF)).toMatchObject({ ...UNAVAILABLE_NO_CLAIM, unavailableReason: "POST_CUTOFF_ACTIVITY" });
});

test("a deposit DELETED after the cutoff makes the comparison UNAVAILABLE (deletedAt alone)", async () => {
  const s = await seed();
  const row = await isolatedOpeningRow(s);
  await s.t.run((ctx) => ctx.db.patch(row._id, { isDeleted: true, deletedAt: SOLD_AT }));
  expect(await reconAt(s, CUTOFF)).toMatchObject({ ...UNAVAILABLE_NO_CLAIM, unavailableReason: "POST_CUTOFF_ACTIVITY" });
});

test.each(["createdAt", "allocatedAt", "resolvedAt"] as const)(
  "a vehicle hold whose %s is after the cutoff makes the comparison UNAVAILABLE",
  async (stamp) => {
    const s = await seed();
    const row = await isolatedOpeningRow(s);
    const holdId = await s.t.run((ctx) =>
      ctx.db.insert("depositVehicleHolds", {
        orgId: s.orgId,
        depositId: row._id,
        vehicleId: s.vehicleId,
        active: false,
        createdAt: OPENED_AT,
        allocatedAt: OPENED_AT,
        resolvedAt: OPENED_AT,
      }),
    );
    expect(await reconAt(s, CUTOFF), "control: a hold on or before the cutoff does not refuse").toMatchObject({
      status: "AVAILABLE",
    });
    await s.t.run((ctx) => ctx.db.patch(holdId, { [stamp]: SOLD_AT }));
    expect(await reconAt(s, CUTOFF)).toMatchObject({ ...UNAVAILABLE_NO_CLAIM, unavailableReason: "POST_CUTOFF_ACTIVITY" });
  },
);

test.each(["appliedAt", "reversalStartedAt", "reversedAt"] as const)(
  "a deposit application whose %s is after the cutoff makes the comparison UNAVAILABLE",
  async (stamp) => {
    const s = await seed();
    await isolatedOpeningRow(s);
    await sellAt(s, SOLD_AT);
    const row = await s.t.run(async (ctx) => (await ctx.db.query("deposits").collect())[0]);
    const application = await s.t.run(async (ctx) => (await ctx.db.query("depositApplications").collect())[0]);
    await s.t.run((ctx) => ctx.db.patch(row._id, { createdAt: OPENED_AT, resolvedAt: OPENED_AT }));
    await s.t.run((ctx) =>
      ctx.db.patch(application._id, { appliedAt: OPENED_AT, reversalStartedAt: undefined, reversedAt: undefined }),
    );
    expect(await reconAt(s, CUTOFF), "control: an application on or before the cutoff does not refuse").toMatchObject({
      status: "AVAILABLE",
    });
    await s.t.run((ctx) => ctx.db.patch(application._id, { [stamp]: SOLD_AT }));
    expect(await reconAt(s, CUTOFF)).toMatchObject({ ...UNAVAILABLE_NO_CLAIM, unavailableReason: "POST_CUTOFF_ACTIVITY" });
  },
);

test("cutoff equality: a stamp ON the cutoff is included, one millisecond later is refused", async () => {
  const s = await seed();
  const row = await isolatedOpeningRow(s);
  await s.t.run((ctx) => ctx.db.patch(row._id, { createdAt: CUTOFF }));
  expect(await reconAt(s, CUTOFF)).toMatchObject({ status: "AVAILABLE", isReconciled: true });
  await s.t.run((ctx) => ctx.db.patch(row._id, { createdAt: CUTOFF + 1 }));
  expect(await reconAt(s, CUTOFF)).toMatchObject({ ...UNAVAILABLE_NO_CLAIM, unavailableReason: "POST_CUTOFF_ACTIVITY" });
});

test("cutoff equality for the opening date: an opening dated ON the cutoff agrees, one millisecond later is refused", async () => {
  const on = await seed();
  await openReservationAt(on, CUTOFF);
  const onRow = await on.t.run(async (ctx) => (await ctx.db.query("deposits").collect())[0]);
  await on.t.run((ctx) => ctx.db.patch(onRow._id, { createdAt: OPENED_AT }));
  const agreed = await reconAt(on, CUTOFF);
  expect(agreed).toMatchObject({ status: "AVAILABLE", isReconciled: true });
  expect(agreed.byCurrency.JOD).toMatchObject({ glBalanceMinor: 100_000, subledgerBalanceMinor: 100_000 });

  const after = await seed();
  await openReservationAt(after, CUTOFF + 1);
  const afterRow = await after.t.run(async (ctx) => (await ctx.db.query("deposits").collect())[0]);
  await after.t.run((ctx) => ctx.db.patch(afterRow._id, { createdAt: OPENED_AT }));
  expect(await reconAt(after, CUTOFF)).toMatchObject({ ...UNAVAILABLE_NO_CLAIM, unavailableReason: "POST_CUTOFF_ACTIVITY" });
});

test("an opening deposit whose draft is gone cannot be dated: UNAVAILABLE as OPENING_SOURCE_UNAVAILABLE, and period close still warns", async () => {
  const s = await seed();
  await openReservationAt(s, OPENED_AT);
  const draft = await s.t.run(async (ctx) => (await ctx.db.query("openingBalanceDrafts").collect())[0]);
  await s.t.run((ctx) => ctx.db.delete(draft._id));
  const result = await reconAt(s);
  expect(result).toMatchObject({ ...UNAVAILABLE_NO_CLAIM, unavailableReason: "OPENING_SOURCE_UNAVAILABLE" });

  const [period] = await s.owner.query(api.accountingPeriods.list, { orgId: s.orgId });
  const checklist = await s.owner.query(api.accountingPeriods.closeChecklist, { orgId: s.orgId, periodId: period._id });
  expect(checklist.warnings).toContain(CUSTOMER_DEPOSITS_RECON_UNAVAILABLE_WARNING);
});

test("period close: an opening dated after the period end is an UNAVAILABLE warning, never an invented difference", async () => {
  const s = await seed();
  await openReservationAt(s, SOLD_AT);
  const [period] = await s.owner.query(api.accountingPeriods.list, { orgId: s.orgId });
  await s.t.run((ctx) => ctx.db.patch(period._id, { endDate: CUTOFF }));
  const checklist = await s.owner.query(api.accountingPeriods.closeChecklist, { orgId: s.orgId, periodId: period._id });
  expect(checklist.warnings).toContain(CUSTOMER_DEPOSITS_RECON_UNAVAILABLE_WARNING);
  expect(checklist.warnings.filter((w: string) => /Customer deposits subledger does not reconcile/.test(w))).toEqual([]);
  expect(checklist.customerDepositsReconciliation).toMatchObject({ status: "UNAVAILABLE", isReconciled: false });
});

// ── Native-screen visibility (F3, round-1 review) ───────────────────────────────────────────────
// `deposits.listByVehicle` is keyed by car, so a security deposit and a reservation that names no VIN
// can never appear there. The customer's own record is where they are read.

test("customers.getRelations lists the customer's own current deposits, opening security and VIN-less rows included, bounded and permission-gated", async () => {
  const s = await seed();
  await postNamedDeposits(s);

  const a = await s.owner.query(api.customers.getRelations, { orgId: s.orgId, customerId: s.customerA });
  expect(a.depositsTruncated).toBe(false);
  expect(a.deposits).toHaveLength(1);
  expect(a.deposits[0]).toMatchObject({
    origin: "OPENING",
    openingDepositKind: "SECURITY",
    status: "HELD",
    amountMinor: 100_000,
    currency: "JOD",
  });
  expect(a.deposits[0].vehicleId).toBeUndefined();
  // Another customer's row never appears on this record.
  const b = await s.owner.query(api.customers.getRelations, { orgId: s.orgId, customerId: s.customerB });
  expect(b.deposits.map((d: { openingDepositKind?: string }) => d.openingDepositKind)).toEqual(["RESERVATION"]);
  expect(b.deposits[0].vehicleId).toBe(s.vehicleId);

  // A deleted row is not a current deposit.
  const row = await s.t.run(async (ctx) => (await ctx.db.query("deposits").collect()).find((d) => d.customerId === s.customerA));
  if (!row) throw new Error("Missing opening deposit");
  await s.t.run((ctx) => ctx.db.patch(row._id, { isDeleted: true }));
  const afterDelete = await s.owner.query(api.customers.getRelations, { orgId: s.orgId, customerId: s.customerA });
  expect(afterDelete.deposits).toEqual([]);

  // A caller who may see customers but not sales sees no deposit amounts (QuoteDepositManager's gate).
  const readerUser = await s.t.run((ctx) =>
    ctx.db.insert("users", { clerkId: "od_reader", email: "od_reader@test.com", name: "Reader" }),
  );
  const readerRole = await s.t.run((ctx) =>
    ctx.db.insert("roles", { orgId: s.orgId, name: "CUSTOMER_READER", permissions: [PERMISSIONS.VIEW_CUSTOMERS] }),
  );
  await s.t.run((ctx) => ctx.db.insert("memberships", { orgId: s.orgId, userId: readerUser, roleId: readerRole }));
  const reader = s.t.withIdentity({ subject: "od_reader" });
  const hidden = await reader.query(api.customers.getRelations, { orgId: s.orgId, customerId: s.customerB });
  expect(hidden.deposits).toEqual([]);
  expect(hidden.depositsTruncated).toBe(false);
});

test("customers.getRelations reads a bounded page of deposits and says when it is truncated", async () => {
  const s = await seed();
  await s.t.run(async (ctx) => {
    for (let i = 0; i < 105; i++) {
      await ctx.db.insert("deposits", {
        orgId: s.orgId,
        customerId: s.customerA,
        amount: 1,
        amountMinor: 1_000,
        currency: "JOD",
        status: "HELD",
        holdActive: false,
        usesVehicleHoldRows: false,
        createdBy: s.ownerUserId,
        createdAt: Date.now(),
      });
    }
  });
  const relations = await s.owner.query(api.customers.getRelations, { orgId: s.orgId, customerId: s.customerA });
  expect(relations.deposits).toHaveLength(100);
  expect(relations.depositsTruncated).toBe(true);
});

test("customers.getRelations truncation edge: exactly 100 deposits is NOT truncated, 101 is (round-2 LOW)", async () => {
  const s = await seed();
  const insertDeposits = (count: number) =>
    s.t.run(async (ctx) => {
      for (let i = 0; i < count; i++) {
        await ctx.db.insert("deposits", {
          orgId: s.orgId,
          customerId: s.customerA,
          amount: 1,
          amountMinor: 1_000,
          currency: "JOD",
          status: "HELD",
          holdActive: false,
          usesVehicleHoldRows: false,
          createdBy: s.ownerUserId,
          createdAt: Date.now() + i,
        });
      }
    });
  await insertDeposits(100);
  const exact = await s.owner.query(api.customers.getRelations, { orgId: s.orgId, customerId: s.customerA });
  expect(exact.deposits).toHaveLength(100);
  expect(exact.depositsTruncated).toBe(false);
  await insertDeposits(1);
  const over = await s.owner.query(api.customers.getRelations, { orgId: s.orgId, customerId: s.customerA });
  expect(over.deposits).toHaveLength(100);
  expect(over.depositsTruncated).toBe(true);
});

test("customers.getRelations names the linked vehicle for the screen, and never one from another organization (round-2 P2)", async () => {
  const s = await seed();
  await postNamedDeposits(s);
  const b = await s.owner.query(api.customers.getRelations, { orgId: s.orgId, customerId: s.customerB });
  expect(b.deposits[0].vehicleDesc).toBe("2024 Synthetic Opening reservation car");
  const a = await s.owner.query(api.customers.getRelations, { orgId: s.orgId, customerId: s.customerA });
  expect(a.deposits[0].vehicleDesc).toBeUndefined();

  // A row that points at a vehicle of ANOTHER organization names nothing: tenancy is checked on the read.
  const foreignOrg = await s.t.run((ctx) => ctx.db.insert("organizations", { name: "Other dealer", createdAt: Date.now() }));
  const foreignVehicle = await s.t.run((ctx) =>
    ctx.db.insert("vehicles", {
      orgId: foreignOrg,
      make: "Foreign",
      model: "Secret",
      year: 2020,
      mileage: 0,
      color: "Red",
      fuelType: "Gas",
      transmission: "Auto",
      sellingPrice: 1,
      status: "AVAILABLE",
    }),
  );
  const row = await s.t.run(async (ctx) => (await ctx.db.query("deposits").collect()).find((d) => d.customerId === s.customerA));
  if (!row) throw new Error("Missing opening deposit");
  await s.t.run((ctx) => ctx.db.patch(row._id, { vehicleId: foreignVehicle }));
  const leaked = await s.owner.query(api.customers.getRelations, { orgId: s.orgId, customerId: s.customerA });
  expect(leaked.deposits[0].vehicleDesc).toBeUndefined();
  expect(JSON.stringify(leaked)).not.toContain("Secret");
});


// SCRUM-956e: pin the literal reference patterns through the public, non-pilot return door.
test("bank reference matching preserves literal metacharacters and token boundaries", async () => {
  const s = await seed();
  await postNamedDeposits(s);
  const deposit = await s.t.run(ctx => ctx.db.query("deposits").withIndex("by_org_customer",
    q => q.eq("orgId", s.orgId).eq("customerId", s.customerA)).unique());
  if (!deposit) throw new Error("Missing security deposit");
  const payoutDate = utcDay(Date.now()) * DAY_MS;
  const bankAccountId = await s.t.run(ctx => ctx.db.insert("bankAccounts", {
    orgId: s.orgId, name: "Pattern bank", currency: "JOD", openingBalanceMinor: 0,
    openingBalanceDate: payoutDate, isActive: true, isReconciliationTarget: true,
    createdBy: s.ownerUserId, createdAt: Date.now(), updatedAt: Date.now(),
  }));
  const reservation = await s.owner.mutation(api.openingDepositRefunds.reserveOpeningRefund, {
    orgId: s.orgId, depositId: deposit._id, method: "BANK_TRANSFER", bankAccountId, idempotencyKey: "pattern-reserve",
  });
  const refund = await s.owner.mutation(api.openingDepositRefunds.recordOpeningRefund, {
    orgId: s.orgId, depositId: deposit._id, ...reservation, payoutAt: Date.now(), payoutReference: "PATTERN-1", idempotencyKey: "pattern-payout",
  });
  await s.accountant.mutation(api.bankReconciliation.uploadStatementLines, {
    orgId: s.orgId, bankAccountId, rows: [{ statementDate: payoutDate, amountMinor: 100_000, description: "Pattern fixture" }],
  });
  const [statement] = await s.owner.query(api.bankReconciliation.listStatementLines, { orgId: s.orgId, bankAccountId });
  const cases: [string, string, boolean][] = [
    ["ABC", "ABC", true], ["abc", "(aBc).", true], ["ABC", "XABC", false], ["ABC", "ABC9", false],
    ["ABC", "_ABC", false], ["ABC", "ABC_", false], ["ABC", "/ABC", false], ["ABC", "ABC/", false],
    ["ABC", "-ABC", false], ["ABC", "ABC-", false], ["ABC", String.raw` \ABC\ `, true],
    ["A.B", "A.B", true], ["A.B", "AXB", false], ["A+B", "A+B", true], ["A+B", "AAAB", false],
    ["A(B)", "A(B)", true], ["A[B]", "A[B]", true], ["A$B", "A$B", true],
    [String.raw`A\B`, String.raw`A\B`, true], ["A?B", "A?B", true], ["A^B", "A^B", true],
    ["A{B}", "A{B}", true], ["A|B", "A|B", true], ["A*B", "A*B", true],
  ];
  for (const [reference, description, matched] of cases) {
    const normalized = reference.toUpperCase();
    await s.t.run(async ctx => {
      await ctx.db.patch(statement._id, { description });
      await ctx.db.patch(refund.paymentId, { externalReference: normalized,
        idempotencyKey: `opening_deposit_refund_transfer_${bankAccountId}_${normalized}` });
    });
    const result = s.owner.mutation(api.openingRefundReturns.recordBankReturn, {
      orgId: s.orgId, statementLineId: statement._id, originalRefundReference: reference,
      bankReturnReference: "RET-1", confirmedIndependentBankEvidence: true, bankEvidenceReference: "RET-1", idempotencyKey: "pattern-return",
    });
    const refusal = matched ? /independently checked bank evidence/i : /original refund reference as shown/i;
    await expect(result, JSON.stringify({ reference, description })).rejects.toThrow(refusal);
  }
  const casesReturn: [string, boolean][] = [
    ["ABC", true], ["A_1", true], ["A/1", true], ["A-1", true], ["abc", true],
    ["A".repeat(100), true], ["A".repeat(101), false], ["AB", false], ["___", false],
    ["/--", false], ["A.B", false], [String.raw`A\B`, false], ["A B", false], ["عرب", false], ["A+1", false],
  ];
  await s.t.run(async ctx => {
    await ctx.db.patch(statement._id, { description: "PATTERN-1" });
    await ctx.db.patch(refund.paymentId, { externalReference: "PATTERN-1",
      idempotencyKey: `opening_deposit_refund_transfer_${bankAccountId}_PATTERN-1` });
  });
  for (const [reference, accepted] of casesReturn) {
    const result = s.owner.mutation(api.openingRefundReturns.recordBankReturn, {
      orgId: s.orgId, statementLineId: statement._id, originalRefundReference: "PATTERN-1",
      bankReturnReference: reference, confirmedIndependentBankEvidence: true, bankEvidenceReference: "VAULT-PATTERN", idempotencyKey: "pattern-return",
    });
    const refusal = accepted ? /bank statement credit could not be verified/i : /bank's return reference exactly/i;
    await expect(result, reference).rejects.toThrow(refusal);
  }
});
