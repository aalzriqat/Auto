import { afterEach, expect, test, vi } from "vitest";
import { convexTestWithComponents } from "../test-utils/convexTest";
import { dbSnapshot } from "../test-utils/dbSnapshot";
import { refusalDataOf } from "../test-utils/financedDealFixture";
import { seedOrgWithMember } from "../test-utils/seedOrg";
import { seedVehicle } from "../test-utils/seedFinanceFixtures";
import { api } from "./_generated/api";
import { aggregateTriggers } from "./aggregates";
import { recoverReviewedCashDeal } from "./cancelledCashDepositRecovery";
import { readRecoveryBalanceProof } from "./utils/cashDepositRecoveryBalances";
import schema from "./schema";

afterEach(() => vi.useRealTimers());

test("recovers the original records once and lets ordinary recancellation forfeit under a new sequence", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-26T12:00:00Z"));
  const t = convexTestWithComponents(schema, import.meta.glob("./**/*.ts"));
  const owner = await seedOrgWithMember(t, {
    clerkId: "cash-recovery-owner",
    permissions: [],
  });
  const { orgId, userId, identity } = owner;
  const foreign = await seedOrgWithMember(t, {
    clerkId: "other-recovery-owner",
    permissions: [],
  });
  const ownerRole = await t.run(async (ctx) => {
    const membership = await ctx.db
      .query("memberships")
      .withIndex("by_org_user", (q) => q.eq("orgId", orgId).eq("userId", userId))
      .unique();
    const foreignMembership = await ctx.db
      .query("memberships")
      .withIndex("by_org_user", (q) => q.eq("orgId", foreign.orgId).eq("userId", foreign.userId))
      .unique();
    if (!membership || !foreignMembership) throw new Error("Owner fixture memberships missing");
    await ctx.db.patch(membership.roleId, {
      isSystemOwnerRole: true,
      name: "OWNER",
    });
    await ctx.db.patch(foreignMembership.roleId, {
      isSystemOwnerRole: true,
      name: "OWNER",
    });
    await ctx.db.insert("memberships", {
      orgId,
      userId: foreign.userId,
      roleId: membership.roleId,
    });
    await ctx.db.patch(orgId, { commitmentAuthorityVersion: 1 });
    return {
      membership: membership._id,
      role: membership.roleId,
      foreignRole: foreignMembership.roleId,
    };
  });
  const vehicleId = await seedVehicle(t, orgId, "1HGCM82633A085117");
  const customerId = await t.run((ctx) =>
    ctx.db.insert("customers", {
      orgId,
      firstName: "Recovery",
      lastName: "Customer",
    }),
  );
  await identity.mutation(api.chartOfAccounts.initialize, { orgId });
  const periodId = await identity.mutation(api.accountingPeriods.create, {
    orgId,
    fiscalYear: 2026,
    periodNumber: 1,
    startDate: Date.UTC(2026, 0, 1),
    endDate: Date.UTC(2026, 11, 31, 23, 59, 59, 999),
  });
  await identity.mutation(api.accountingPeriods.open, { orgId, periodId });

  const quoteId = await identity.mutation(api.quotes.saveQuote, {
    orgId,
    vehicleId,
    customerId,
    mode: "CASH",
    vehiclePrice: 18_000,
    downPayment: 0,
    termMonths: 0,
  });
  const depositId = await identity.mutation(api.deposits.create, {
    orgId,
    quoteId,
    amount: 50,
    method: "CASH",
    idempotencyKey: "fixture-recovery-cash-receipt",
  });
  vi.setSystemTime(new Date("2026-11-30T11:00:00Z"));
  const applicationId = await identity.mutation(api.applications.createFromQuote, { orgId, quoteId });
  await identity.mutation(api.applications.updateStatus, {
    orgId,
    applicationId,
    status: "UNDER_REVIEW",
  });
  await identity.mutation(api.applications.updateStatus, {
    orgId,
    applicationId,
    status: "APPROVED",
  });
  await identity.mutation(api.applications.cancelApplication, {
    orgId,
    applicationId,
    reason: "Original cancellation",
    idempotencyKey: "fixture-recovery-first-cancel",
  });
  vi.setSystemTime(new Date("2026-11-30T21:30:00Z"));
  const bankId = await identity.mutation(api.bankAccounts.create, {
    orgId,
    name: "Recovery fixture bank",
    currency: "JOD",
    openingBalanceMinor: 0,
    openingBalanceDate: Date.now(),
    isReconciliationTarget: false,
  });
  await identity.mutation(api.bankTransfers.record, {
    orgId,
    fromBankAccountId: null,
    toBankAccountId: bankId,
    currency: "JOD",
    amountMinor: 10_000,
    accountingDate: Date.now(),
    reference: "Fixture bank deposit",
    idempotencyKey: "fixture-recovery-bank-deposit",
  });
  vi.setSystemTime(new Date("2026-12-02T11:00:00Z"));
  await foreign.identity.mutation(api.deposits.release, {
    orgId,
    depositId,
    resolution: "FORFEITED",
    idempotencyKey: "fixture-recovery-first-forfeiture",
  });
  await identity.mutation(api.bankTransfers.record, {
    orgId,
    fromBankAccountId: bankId,
    toBankAccountId: null,
    currency: "JOD",
    amountMinor: 2_500,
    accountingDate: Date.now(),
    reference: "December-only fixture withdrawal",
    idempotencyKey: "fixture-december-withdrawal",
  });
  await t.finishAllScheduledFunctions(() => vi.runOnlyPendingTimers());
  const target = await t.run(async (ctx) => {
    const app = await ctx.db.get(applicationId);
    const deposit = await ctx.db.get(depositId);
    const claimId = app?.currentCommitmentClaims?.[0]?.claimId;
    const claim = claimId ? await ctx.db.get(claimId) : null;
    const voucher = await ctx.db
      .query("paymentVouchers")
      .withIndex("by_deposit", (q) => q.eq("depositId", depositId))
      .unique();
    const collection = await ctx.db
      .query("collectionPayments")
      .withIndex("by_org_customer", (q) => q.eq("orgId", orgId).eq("customerId", customerId))
      .filter((q) => q.eq(q.field("reference"), `Deposit ${depositId}`))
      .unique();
    const events = await ctx.db
      .query("accountingEvents")
      .withIndex("by_org_source", (q) =>
        q.eq("orgId", orgId).eq("sourceType", "deposits").eq("sourceId", depositId),
      )
      .collect();
    const receipt = events.find((event) => event.eventType === "DEPOSIT_RECEIVED");
    const forfeiture = events.find((event) => event.eventType === "DEPOSIT_FORFEITED");
    const original = receipt?.journalEntryId ? await ctx.db.get(receipt.journalEntryId) : null;
    const writtenOff = forfeiture?.journalEntryId ? await ctx.db.get(forfeiture.journalEntryId) : null;
    if (
      !app?.dealNumber ||
      !app.cancelledAt ||
      !deposit?.canonicalPaymentId ||
      !claim ||
      !voucher ||
      !collection ||
      !original ||
      !writtenOff ||
      !forfeiture
    )
      throw new Error("Expected a cancelled and forfeited native fixture");
    return {
      spec: {
        org: orgId,
        app: applicationId,
        deposit: depositId,
        root: claim.rootId,
        payment: deposit.canonicalPaymentId,
        collection: collection._id,
        voucherId: voucher._id,
        amountMinor: 50_000,
        historicalDate: "2026-11-30",
        dealNumber: app.dealNumber,
        cancelledAt: app.cancelledAt,
        voucher: voucher.voucherNumber,
        receiptJournal: original.journalNumber,
        forfeitureJournal: writtenOff.journalNumber,
      },
      voucher,
      paymentId: deposit.canonicalPaymentId,
      forfeiture: forfeiture._id,
      oldFinanceClaim: claim,
    };
  });
  vi.setSystemTime(new Date("2026-12-19T12:00:00Z"));
  const snapshot = async () => ({
    tables: await dbSnapshot(t, Object.keys(schema.tables)),
    scheduled: await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect()),
  });
  const beforeDisabledRecovery = await snapshot();
  vi.stubEnv("SCRUM1170_RECOVERY_CASE", undefined);
  try {
    const refusal = await refusalDataOf(
      identity.mutation(api.cancelledCashDepositRecovery.recover, { confirm: "SCRUM-1170" }),
    );
    expect(refusal?.code).toBe("RECOVERY_CASE_NOT_CONFIGURED");
    expect(await snapshot()).toEqual(beforeDisabledRecovery);
  } finally {
    vi.unstubAllEnvs();
  }

  const recover = () =>
    identity.run((ctx) => recoverReviewedCashDeal(aggregateTriggers.wrapDB(ctx), target.spec));
  await t.run((ctx) => ctx.db.patch(ownerRole.membership, { roleId: ownerRole.foreignRole }));
  await expect(recover()).rejects.toThrow(/evidence/);
  await t.run((ctx) => ctx.db.patch(ownerRole.membership, { roleId: ownerRole.role }));
  const unrelatedPayment = await t.run(async (ctx) => {
    const original = await ctx.db.get(target.paymentId);
    if (!original) throw new Error("Expected original payment");
    const { _id, _creationTime, ...payload } = original;
    const id = await ctx.db.insert("canonicalPayments", {
      ...payload,
      accountingEventId: undefined,
      idempotencyKey: "unrelated-settled-payment",
    });
    await ctx.db.patch(depositId, { canonicalPaymentId: id });
    return id;
  });
  await expect(recover()).rejects.toThrow(/evidence/);
  await t.run(async (ctx) => {
    await ctx.db.patch(depositId, { canonicalPaymentId: target.paymentId });
    await ctx.db.delete(unrelatedPayment);
    await ctx.db.patch(customerId, { isDeleted: true });
  });
  await expect(recover()).rejects.toThrow(/evidence/);
  await t.run((ctx) => ctx.db.patch(customerId, { isDeleted: false }));
  const unlinkedSale = await t.run((ctx) =>
    ctx.db.insert("sales", {
      orgId,
      vehicleId,
      customerId,
      salespersonId: userId,
      salePrice: 20_000,
      saleDate: Date.now(),
      status: "COMPLETED",
    }),
  );
  await expect(recover()).rejects.toThrow(/evidence/);
  await t.run((ctx) => ctx.db.delete(unlinkedSale));
  await t.run((ctx) => ctx.db.patch(target.voucher._id, { amount: 49 }));
  await expect(recover()).rejects.toThrow(/evidence/);
  await t.run((ctx) => ctx.db.patch(target.voucher._id, { amount: 50 }));
  const foreignCustomer = await t.run((ctx) =>
    ctx.db.insert("customers", { orgId: foreign.orgId, firstName: "Unrelated", lastName: "Customer" }),
  );
  const forfeitureLine = await t.run(async (ctx) => {
    const event = await ctx.db.get(target.forfeiture);
    if (!event?.journalEntryId) throw new Error("Expected posted forfeiture");
    const entryId = event.journalEntryId;
    const line = await ctx.db
      .query("journalLines")
      .withIndex("by_journal_entry", (q) => q.eq("journalEntryId", entryId))
      .first();
    if (!line) throw new Error("Expected forfeiture journal line");
    await ctx.db.patch(line._id, { customerId: foreignCustomer });
    return line._id;
  });
  await expect(recover()).rejects.toThrow(/recovery could not/i);
  await t.run((ctx) => ctx.db.patch(forfeitureLine, { customerId }));
  await expect(
    identity.run((ctx) =>
      recoverReviewedCashDeal(aggregateTriggers.wrapDB(ctx), { ...target.spec, historicalDate: "2026-11-31" }),
    ),
  ).rejects.toThrow(/recovery could not/i);
  await identity.mutation(api.bankAccounts.deactivate, { orgId, bankAccountId: bankId });
  const unexpectedSuccessor = await t.run((ctx) =>
    ctx.db.insert("vehicleCommitmentClaims", {
      orgId,
      rootId: target.oldFinanceClaim.rootId,
      vehicleId,
      applicationId,
      quoteId,
      evidenceKind: "FINANCE",
      status: "ACTIVE",
      restoredFromClaimId: target.oldFinanceClaim._id,
      createdAt: Date.now(),
      createdBy: userId,
    }),
  );
  await expect(recover()).rejects.toThrow(/evidence/);
  await t.run(async (ctx) => {
    expect(await ctx.db.get(target.forfeiture)).toMatchObject({
      status: "POSTED",
    });
    expect(await ctx.db.get(applicationId)).toMatchObject({
      status: "CANCELLED",
    });
    expect(await ctx.db.get(depositId)).toMatchObject({
      status: "FORFEITED",
      holdActive: false,
    });
    const events = await ctx.db
      .query("accountingEvents")
      .withIndex("by_org_source", (q) =>
        q.eq("orgId", orgId).eq("sourceType", "deposits").eq("sourceId", depositId),
      )
      .collect();
    expect(events.map((event) => event.eventType).sort()).toEqual(["DEPOSIT_FORFEITED", "DEPOSIT_RECEIVED"]);
    await ctx.db.delete(unexpectedSuccessor);
  });

  const historicalBalances = {
    cash: [{ currency: "JOD", balanceMinor: 40_000 }],
    banks: [{ bankId, balanceMinor: 10_000 }],
  };
  const currentBalances = {
    cash: [{ currency: "JOD", balanceMinor: 42_500 }],
    banks: [{ bankId, balanceMinor: 7_500 }],
  };
  expect(
    await t.run((ctx) => readRecoveryBalanceProof(ctx, orgId, Date.now(), target.spec.historicalDate)),
  ).toEqual({
    historical: historicalBalances,
    historicalDate: target.spec.historicalDate,
    current: currentBalances,
  });

  const recovered = await recover();
  expect(recovered.status).toBe("RECOVERED");
  expect(
    await t.run((ctx) => readRecoveryBalanceProof(ctx, orgId, Date.now(), target.spec.historicalDate)),
  ).toEqual({
    historical: historicalBalances,
    historicalDate: target.spec.historicalDate,
    current: currentBalances,
  });
  expect(await recover()).toMatchObject({
    status: "ALREADY_RECOVERED",
    reversalNumber: recovered.reversalNumber,
  });
  await expect(
    identity.run((ctx) =>
      recoverReviewedCashDeal(aggregateTriggers.wrapDB(ctx), { ...target.spec, historicalDate: "2026-11-31" }),
    ),
  ).rejects.toThrow(/recovery could not/i);
  await t.run(async (ctx) => {
    expect(await ctx.db.get(applicationId)).toMatchObject({
      status: "UNDER_REVIEW",
    });
    expect(await ctx.db.get(vehicleId)).toMatchObject({ status: "RESERVED" });
    expect(await ctx.db.get(depositId)).toMatchObject({
      status: "HELD",
      holdActive: true,
      canonicalPaymentId: target.paymentId,
      releaseCount: 1,
    });
    const vouchers = await ctx.db
      .query("paymentVouchers")
      .withIndex("by_deposit", (q) => q.eq("depositId", depositId))
      .collect();
    expect(vouchers).toEqual([target.voucher]);
    expect(await ctx.db.get(target.forfeiture)).toMatchObject({
      status: "REVERSED",
    });
    const reversals = (
      await ctx.db
        .query("accountingEvents")
        .withIndex("by_org_source", (q) =>
          q.eq("orgId", orgId).eq("sourceType", "deposits").eq("sourceId", depositId),
        )
        .collect()
    ).filter((event) => event.reversalOfEventId === target.forfeiture);
    expect(reversals).toHaveLength(1);
  });

  await identity.mutation(api.applications.updateStatus, {
    orgId,
    applicationId,
    status: "APPROVED",
  });
  await identity.mutation(api.applications.cancelApplication, {
    orgId,
    applicationId,
    reason: "Later cancellation",
    idempotencyKey: "fixture-recovery-second-cancel",
  });
  await foreign.identity.mutation(api.deposits.release, {
    orgId,
    depositId,
    resolution: "FORFEITED",
    idempotencyKey: "fixture-recovery-second-forfeiture",
  });
  await t.finishAllScheduledFunctions(() => vi.runOnlyPendingTimers());
  const later = await t.run((ctx) => ctx.db.get(depositId));
  expect(later).toMatchObject({ status: "FORFEITED", releaseCount: 2 });
  await expect(recover()).rejects.toThrow(/evidence/);
});
