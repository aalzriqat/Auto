// @vitest-environment node
// SCRUM-858 slice 1 — reconciliation readers for the opening-balance families that had none
// (staff advances, supplier recoverables, partner capital) plus the custom-control payable case.
//
// Owner ruling 2026-10-28 (binding): a difference is REPORTED under the fixed label and NEVER
// "resolved" by posting a journal, plug, clearing line or equity entry. Every tamper test therefore
// asserts that the ledger is byte-for-byte unchanged after the reader ran.
import { expect, test, vi } from "vitest";
import { convexTestWithComponents, registerRateLimiter } from "../test-utils/convexTest";
import { settleScheduledOnly, withFrozenScheduler } from "../test-utils/outboxWork";
import { supplierIdInCtx, supplierIdFor } from "../test-utils/supplierFixture";
import { api } from "./_generated/api";
import schema from "./schema";
import type { MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import {
  OPENING_DIFFERENCE_WARNING_BY_FAMILY,
  OPENING_RECON_UNAVAILABLE_WARNING_BY_FAMILY,
  SUPPLIER_PAYABLES_RECON_OPENING_SOURCE_WARNING,
  SUPPLIER_PAYABLES_RECON_OVER_LIMIT_WARNING,
  OPENING_SUSPENSE_OPEN_WARNING,
  MANUAL_JOURNAL_MOVEMENT_OVER_LIMIT_WARNING,
} from "./utils/closeWarnings";
import { computeCloseChecklist } from "./accountingPeriods";
import { getCumulativeBalancesAsOf } from "./accounting/accountSnapshots";
import {
  computeEmployeeAdvancesReconciliation,
  computeSupplierRecoverablesReconciliation,
  computeSubledgerReconciliation,
  computeVehicleInventoryReconciliation,
  PROVENANCE_BATCH_DOC_BUDGET,
  PROVENANCE_RANGE_BUDGET,
} from "./accountingReports";

const LABEL_EN = "Unexplained opening-balance reconciliation difference";
const LABEL_AR = "فرق أرصدة افتتاحية غير مفسر قيد المطابقة";

// Synthetic balances. Debits 170_000 = advance 100_000 + recoverable 50_000 + custom recoverable 20_000;
// credits 170_000 = capital 80_000 + custom payable 30_000 + retained-earnings offset 60_000.
async function fixture(openingDate?: number, unallocatedLiability = false, limited = false) {
  await import("./accountingOutbox");
  const t = convexTestWithComponents(schema, import.meta.glob("./**/*.*s"), limited ? { transactionLimits: true } : {});
  registerRateLimiter(t);
  const ids = await t.run(async (ctx) => {
    const orgId = await ctx.db.insert("organizations", { name: "QA TEST closure readers", createdAt: Date.now() });
    const ownerId = await ctx.db.insert("users", { clerkId: "closure-owner", email: "owner@example.test" });
    const employeeId = await ctx.db.insert("users", { clerkId: "closure-employee", email: "employee@example.test" });
    const ownerRole = await ctx.db.insert("roles", { orgId, name: "OWNER", isSystemOwnerRole: true, permissions: [] });
    const staffRole = await ctx.db.insert("roles", { orgId, name: "ACCOUNTANT", permissions: ["view:finance"] });
    await ctx.db.insert("memberships", { orgId, userId: ownerId, roleId: ownerRole });
    await ctx.db.insert("memberships", { orgId, userId: employeeId, roleId: staffRole });
    await ctx.db.insert("subscriptions", { orgId, plan: "professional", status: "active", createdAt: Date.now(), updatedAt: Date.now() });
    await ctx.db.insert("orgSettings", { orgId, currency: "JOD", currencySymbol: "JD", enabledPaymentTypes: ["CASH"] });
    return { orgId, employeeId };
  });
  const owner = t.withIdentity({ subject: "closure-owner" });
  const { orgId, employeeId } = ids;
  await owner.mutation(api.chartOfAccounts.initialize, { orgId });
  const year = new Date().getUTCFullYear();
  const asOfDate = Date.UTC(year, 0, 1);
  await owner.mutation(api.accountingPeriods.create, { orgId, startDate: asOfDate,
    endDate: Date.UTC(year, 11, 31, 23, 59, 59, 999), fiscalYear: year, periodNumber: 1 });
  const [period] = await owner.query(api.accountingPeriods.list, { orgId });
  if (!period) throw new Error("Missing synthetic period");
  await owner.mutation(api.accountingPeriods.open, { orgId, periodId: period._id });
  const partnerA = await owner.mutation(api.partnerEquity.add, { orgId, partnerName: "Synthetic A", idempotencyKey: "closure-partner-a" });
  const partnerB = await owner.mutation(api.partnerEquity.add, { orgId, partnerName: "Synthetic B", idempotencyKey: "closure-partner-b" });
  const accounts = await owner.query(api.chartOfAccounts.list, { orgId, activeOnly: true });
  const bySystemKey = (key: string) => {
    const row = accounts.find((account) => account.systemKey === key);
    if (!row) throw new Error(`Missing synthetic account ${key}`);
    return row;
  };
  const advances = bySystemKey("EMPLOYEE_ADVANCES");
  const receivable = bySystemKey("RECEIVABLE_FROM_SUPPLIERS");
  const capital = bySystemKey("PARTNER_CAPITAL");
  const retained = bySystemKey("RETAINED_EARNINGS");
  const customAsset = await owner.mutation(api.chartOfAccounts.create, { orgId, code: "1998",
    name: "Synthetic declared recoverable control", type: "ASSET", normalBalance: "DEBIT",
    currencyRestriction: "JOD", isControlAccount: true, allowManualPosting: false });
  const customEquity = await owner.mutation(api.chartOfAccounts.create, { orgId, code: "3998",
    name: "Synthetic explicit capital", type: "EQUITY", normalBalance: "CREDIT" });
  const customLiability = await owner.mutation(api.chartOfAccounts.create, { orgId, code: "1999",
    name: "Synthetic declared payable control", type: "LIABILITY", normalBalance: "CREDIT",
    currencyRestriction: "JOD", isControlAccount: true, allowManualPosting: false });
  const liabilityAllocation = unallocatedLiability
    ? { kind: "UNALLOCATED_LIABILITY" as const, rowKey: "pay-custom", accountId: customLiability, amountMinor: 30_000,
      purpose: "UNIDENTIFIED_RECEIPT" as const, title: "Synthetic unidentified receipt" }
    : { kind: "OTHER_PAYABLE" as const, rowKey: "pay-custom", accountId: customLiability, amountMinor: 30_000,
      counterpartyName: "Synthetic creditor", title: "Synthetic custom-control obligation" };
  const supplierId = await supplierIdFor(t, orgId, "Synthetic supplier");
  const payload = { orgId, expectedCurrency: "JOD", asOfDate: openingDate ?? asOfDate,
    lines: [
      { accountId: advances._id, debitMinor: 100_000, creditMinor: 0 },
      { accountId: receivable._id, debitMinor: 50_000, creditMinor: 0 },
      { accountId: customAsset, debitMinor: 20_000, creditMinor: 0 },
      { accountId: capital._id, debitMinor: 0, creditMinor: 50_000 },
      { accountId: customEquity, debitMinor: 0, creditMinor: 30_000 },
      { accountId: customLiability, debitMinor: 0, creditMinor: 30_000 },
      { accountId: retained._id, debitMinor: 0, creditMinor: 60_000 },
    ],
    allocations: [
      { kind: "EMPLOYEE_ADVANCE" as const, rowKey: "adv-1", accountId: advances._id, userId: employeeId,
        amountMinor: 100_000, note: "Synthetic historical remaining debt" },
      { kind: "SUPPLIER_RECOVERABLE" as const, rowKey: "rec-system", accountId: receivable._id, amountMinor: 50_000,
        counterpartyName: "Synthetic supplier", supplierId, title: "Synthetic system-control claim", purpose: "CLAIM" as const },
      { kind: "SUPPLIER_RECOVERABLE" as const, rowKey: "rec-custom", accountId: customAsset, amountMinor: 20_000,
        counterpartyName: "Synthetic supplier", supplierId, title: "Synthetic custom-control claim", purpose: "CLAIM" as const },
      { kind: "PARTNER_CAPITAL" as const, rowKey: "cap-a", accountId: capital._id, partnerId: partnerA, amountMinor: 50_000 },
      { kind: "PARTNER_CAPITAL" as const, rowKey: "cap-b", accountId: customEquity, partnerId: partnerB, amountMinor: 30_000 },
      liabilityAllocation,
    ] };
  await settleScheduledOnly(t, orgId);
  await owner.mutation(api.accountingCutover.postOpeningBalanceDirect, payload);
  return { t, owner, orgId, employeeId, partnerA, partnerB, periodId: period._id };
}

type Seed = Awaited<ReturnType<typeof fixture>>;

type Allocation = NonNullable<Doc<"openingBalanceDrafts">["allocations"]>[number];

function expectRetaggedAllocationRefusal(family: "partners" | "recoverables" | "payables", retagResult = false) {
  return withFrozenScheduler(async () => {
  const seed = await fixture();
  expect((await readers(seed))[family]).toMatchObject({ status: "AVAILABLE", isReconciled: true });
  await seed.t.run(async ctx => {
    const draft = await ctx.db.query("openingBalanceDrafts").first();
    const employee = (await ctx.db.query("users").collect()).find(row => row.clerkId === "closure-employee");
    if (!draft?.allocations || !employee) throw new Error("Missing retag fixture");
    const rowKey = { partners: "cap-b", recoverables: "rec-custom", payables: "pay-custom" }[family];
    await ctx.db.patch(draft._id, { allocations: draft.allocations.map((row): Allocation => {
      if (row.rowKey !== rowKey) return row;
      const base = { rowKey, accountId: row.accountId, amountMinor: row.amountMinor };
      if (family === "partners") return { ...base, kind: "OTHER_PAYABLE", counterpartyName: "Synthetic", title: "Synthetic" };
      if (family === "recoverables") return { ...base, kind: "EMPLOYEE_ADVANCE", userId: employee._id };
      return { ...base, kind: "UNALLOCATED_LIABILITY", purpose: "UNIDENTIFIED_RECEIPT", title: "Synthetic" };
    }) });
    if (retagResult) {
      const advance = await ctx.db.query("employeeAdvances").first();
      const payable = await ctx.db.query("vehicleSupplierPayables").first();
      if (!advance || !payable) throw new Error("Missing result retag targets");
      await ctx.db.patch(draft._id, { allocationResults: draft.allocationResults?.map(result => {
        if (result.rowKey !== rowKey) return result;
        return family === "partners" ? { kind: "OTHER_PAYABLE" as const, rowKey, payableId: payable._id }
          : { kind: "EMPLOYEE_ADVANCE" as const, rowKey, advanceId: advance._id };
      }) });
    }
    if (family === "partners") await ctx.db.delete(seed.partnerB);
    else if (family === "recoverables") {
      const row = (await ctx.db.query("supplierCostRecoveries").collect()).find(row => row.origin === "OPENING" && row.openingRowKey === rowKey);
      if (!row) throw new Error("Missing recovery");
      await ctx.db.delete(row._id);
    } else {
      const row = await ctx.db.query("vehicleSupplierPayables").first();
      if (!row) throw new Error("Missing payable");
      await ctx.db.delete(row._id);
    }
  });
  const before = await ledger(seed);
  expect((await readers(seed))[family]).toMatchObject({ status: "UNAVAILABLE", unavailableReason: "OPENING_SOURCE_UNAVAILABLE", isReconciled: false, currencies: [], byCurrency: {} });
  expect(await ledger(seed)).toEqual(before);
  });
}

test("retagged capital allocation cannot hide a deleted partner", () => expectRetaggedAllocationRefusal("partners"));
test("retagged recoverable allocation cannot hide a deleted recovery", () => expectRetaggedAllocationRefusal("recoverables"));
test("retagged payable allocation contradicting its result refuses", () => expectRetaggedAllocationRefusal("payables"));
test("retagged capital allocation and result still violate account policy", () => expectRetaggedAllocationRefusal("partners", true));
test("retagged recoverable allocation and result still violate account policy", () => expectRetaggedAllocationRefusal("recoverables", true));

test("a public unallocated custom liability is permitted and stays outside supplier payables", () => withFrozenScheduler(async () => {
  const seed = await fixture(undefined, true);
  const before = await ledger(seed);
  const result = (await readers(seed)).payables;
  expect(result).toMatchObject({ status: "AVAILABLE", isReconciled: true, currencies: [], byCurrency: {} });
  expect(await ledger(seed)).toEqual(before);
}));

function expectMixedLiabilityRefusal(variant: "families" | "purposes") {
  return withFrozenScheduler(async () => {
  const seed = await fixture(undefined, variant === "purposes");
  await seed.t.run(async ctx => {
    const draft = await ctx.db.query("openingBalanceDrafts").first();
    const row = draft?.allocations?.find(row => row.rowKey === "pay-custom");
    if (!draft?.allocations || !row) throw new Error("Missing declared liability");
    const extra: Allocation = { kind: "UNALLOCATED_LIABILITY", rowKey: "pool-extra", accountId: row.accountId,
      amountMinor: 15_000, purpose: "CUSTOMER_DEPOSIT", title: "Synthetic second pool" };
    await ctx.db.patch(draft._id, {
      allocations: [...draft.allocations.map(row => row.rowKey === "pay-custom" ? { ...row, amountMinor: 15_000 } : row), extra],
      allocationResults: [...(draft.allocationResults ?? []), { kind: "UNALLOCATED_LIABILITY", rowKey: "pool-extra", purpose: "CUSTOMER_DEPOSIT" }],
    });
  });
  const before = await ledger(seed);
  expect((await readers(seed)).payables).toMatchObject({ status: "UNAVAILABLE", unavailableReason: "OPENING_SOURCE_UNAVAILABLE", isReconciled: false });
  expect(await ledger(seed)).toEqual(before);
  });
}
test("mixed declared liability families cannot certify an opening control", () => expectMixedLiabilityRefusal("families"));
test("mixed declared liability purposes cannot certify an opening control", () => expectMixedLiabilityRefusal("purposes"));

test("an unallocated liability purpose retag contradicting its posted result refuses", () => withFrozenScheduler(async () => {
  const seed = await fixture(undefined, true);
  await seed.t.run(async ctx => {
    const draft = await ctx.db.query("openingBalanceDrafts").first();
    if (!draft?.allocations) throw new Error("Missing opening pool");
    await ctx.db.patch(draft._id, { allocations: draft.allocations.map(row => row.kind === "UNALLOCATED_LIABILITY"
      ? { ...row, purpose: "CUSTOMER_DEPOSIT" as const } : row) });
  });
  const before = await ledger(seed);
  expect((await readers(seed)).payables).toMatchObject({ status: "UNAVAILABLE", unavailableReason: "OPENING_SOURCE_UNAVAILABLE", isReconciled: false });
  expect(await ledger(seed)).toEqual(before);
}));

test("native advance issuance, cash repayment and payroll deduction retain supported provenance", () => withFrozenScheduler(async () => {
  const year = new Date().getUTCFullYear();
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.UTC(year, 0, 15));
  try {
  const seed = await fixture();
  const { owner, orgId, employeeId } = seed;
  await owner.mutation(api.payroll.recordAdvance, { orgId, userId: employeeId, amount: 25, method: "CASH", idempotencyKey: "supported-advance" });
  await settleScheduledOnly(seed.t, orgId);
  expect((await readers(seed)).advances).toMatchObject({ status: "AVAILABLE", isReconciled: true,
    byCurrency: { JOD: { glBalanceMinor: 125_000, subledgerBalanceMinor: 125_000 } } });
  const advance = await seed.t.run(ctx => ctx.db.query("employeeAdvances").first());
  if (!advance) throw new Error("Missing opening advance");
  await owner.mutation(api.payroll.recoverAdvance, { orgId, advanceId: advance._id, amount: 5, method: "CASH", idempotencyKey: "supported-recovery" });
  await settleScheduledOnly(seed.t, orgId);
  expect((await readers(seed)).advances).toMatchObject({ status: "AVAILABLE", isReconciled: true,
    byCurrency: { JOD: { glBalanceMinor: 120_000, subledgerBalanceMinor: 120_000 } } });
  await owner.mutation(api.payroll.setCompensation, { orgId, userId: employeeId, monthlySalary: 40 });
  clock.mockReturnValue(Date.UTC(year, 5, 15));
  const runId = await owner.mutation(api.payroll.createRun, { orgId, periodYear: year, periodMonth: 1 });
  await owner.mutation(api.payroll.approveRun, { orgId, runId });
  await owner.mutation(api.payroll.payRun, { orgId, runId, method: "CASH" });
  await settleScheduledOnly(seed.t, orgId);
  const before = await ledger(seed);
  expect((await readers(seed)).advances).toMatchObject({ status: "AVAILABLE", isReconciled: true,
    byCurrency: { JOD: { glBalanceMinor: 80_000, subledgerBalanceMinor: 80_000 } }, unexplainedOpeningDifference: null });
  expect(await ledger(seed)).toEqual(before);
  } finally { clock.mockRestore(); }
}));

async function postLegacyEmployeeFee(seed: Seed, currency: string) {
  const { buildFinancedSalePostingPlan } = await import("./utils/financedSalePostingPlan");
  const { postAccountingEvent } = await import("./accounting/postingEngine");
  const built = buildFinancedSalePostingPlan({ currency, legalInvoiceConsiderationMinor: 10_000,
    legalInvoiceIssuedTo: "FINANCE_COMPANY", financierIsConfiguredExternal: true, grossDealerSettlementMinor: 10_000,
    storedExpectedDealerRemittanceMinor: 9_300, components: [{ sourceKind: "FEE", sourceId: "legacy-fee",
      label: "Synthetic employee fee", amountMinor: 700, treatment: "EMPLOYEE_RECEIVABLE" }],
    customerReceivableMinor: 0, depositLiabilityAppliedMinor: 0 });
  if (!built.ok) throw new Error(built.refusal.code);
  return seed.t.run(async ctx => {
    const actor = await ctx.db.query("users").first();
    if (!actor) throw new Error("Missing actor");
    const customerId = await ctx.db.insert("customers", { orgId: seed.orgId, firstName: "Synthetic", lastName: "Buyer" });
    const vehicleId = await ctx.db.insert("vehicles", { orgId: seed.orgId, vin: "LEGACYEMPLOYEE", make: "Toyota", model: "Camry",
      year: 2024, mileage: 10, color: "White", fuelType: "Gas", transmission: "Auto", sellingPrice: 10, status: "AVAILABLE", sourceType: "STOCK" });
    const posted = await postAccountingEvent(ctx, { orgId: seed.orgId, eventType: "SALE_COMPLETED", sourceType: "sales",
      sourceId: "synthetic-legacy-financed-sale", eventVersion: 1, occurredAt: Date.now(), accountingDate: Date.now(), currency,
      idempotencyKey: "legacy-employee-fee", actorId: actor._id,
      payload: { saleId: "synthetic-legacy-financed-sale", saleAmountMinor: 10_000, costMinor: 0, currency, customerId, vehicleId,
        isSourced: false, taxConventionExclusive: true, financedSalePlan: { ...built.plan, payerNameSnapshot: "Synthetic financier" } } });
    if (!posted.eventId || !posted.journalEntryId) throw new Error("Legacy fee was not posted");
    return { ...posted, eventId: posted.eventId, journalEntryId: posted.journalEntryId, actorId: actor._id };
  });
}

function expectEmployeeFeeRefusal(state: "legitimate" | "offset" | "deleted" | "reversed" | "USD") {
  return withFrozenScheduler(async () => {
  const seed = await fixture();
  expect((await readers(seed)).advances).toMatchObject({ status: "AVAILABLE", isReconciled: true });
  const posted = await postLegacyEmployeeFee(seed, state === "USD" ? "USD" : "JOD");
  if (state === "offset" || state === "deleted") await seed.t.run(async ctx => {
    const advance = await ctx.db.query("employeeAdvances").first();
    if (!advance) throw new Error("Missing advance");
    if (state === "offset") await ctx.db.patch(advance._id, { amountMinor: 100_700 });
    else await ctx.db.delete(advance._id);
  });
  if (state === "reversed") {
    const { reverseAccountingEvent } = await import("./accounting/reversals");
    await seed.t.run(ctx => reverseAccountingEvent(ctx, { orgId: seed.orgId, originalEventId: posted.eventId,
      reversalDate: Date.now(), reason: "Synthetic legacy fee reversal", actorId: posted.actorId, idempotencyKey: "legacy-fee-reversal" }));
  }
  const before = await ledger(seed);
  expect(await seed.owner.query(api.accountingReports.employeeAdvancesReconciliation, { orgId: seed.orgId })).toMatchObject({
    status: "UNAVAILABLE", unavailableReason: "SOURCE_FAMILY_UNSUPPORTED", isReconciled: false,
    currencies: [], byCurrency: {}, unexplainedOpeningDifference: null,
  });
  if (state === "legitimate") {
    const checklist = await seed.owner.query(api.accountingPeriods.closeChecklist, { orgId: seed.orgId, periodId: seed.periodId });
    expect(checklist.warnings).toContain("Employee advances reconciliation could not be completed: the control account includes source families outside payroll advances. Reconcile the whole control account manually.");
    expect(checklist.warnings).not.toContain("Supplier recoverables reconciliation could not be completed: the control account includes source families outside supplier cost recoveries. Reconcile the whole control account manually.");
  }
  expect(await ledger(seed)).toEqual(before);
  });
}
test("employee fee provenance refuses legitimate legacy fees without posting", () => expectEmployeeFeeRefusal("legitimate"));
test("employee fee provenance refuses an offsetting advance tamper without posting", () => expectEmployeeFeeRefusal("offset"));
test("employee fee provenance refuses a deleted advance without posting", () => expectEmployeeFeeRefusal("deleted"));
test("employee fee provenance refuses reversed zero-net history without posting", () => expectEmployeeFeeRefusal("reversed"));
test("employee fee provenance refuses a second currency without posting", () => expectEmployeeFeeRefusal("USD"));

// PR #710 fix-round: classification metadata cannot select its own GL population.
function expectLostAllocationUnavailable(family: "payables" | "recoverables" | "partners", rowKey: string) {
  return withFrozenScheduler(async () => {
  const seed = await fixture();
  expect((await readers(seed))[family]).toMatchObject({ status: "AVAILABLE", isReconciled: true });
  await seed.t.run(async (ctx) => {
    const draft = await ctx.db.query("openingBalanceDrafts").first();
    if (!draft) throw new Error("Missing opening metadata fixture");
    await ctx.db.patch(draft._id, { allocations: draft.allocations?.filter(row => row.rowKey !== rowKey) });
    if (family === "partners") await ctx.db.delete(seed.partnerB);
    else if (family === "payables") {
      const row = await ctx.db.query("vehicleSupplierPayables").first();
      if (!row) throw new Error("Missing custom payable");
      await ctx.db.delete(row._id);
    } else {
      const row = (await ctx.db.query("supplierCostRecoveries").collect()).find(row => row.origin === "OPENING" && row.openingRowKey === rowKey);
      if (!row) throw new Error("Missing custom recovery");
      await ctx.db.delete(row._id);
    }
  });
  const before = await ledger(seed);
  expect((await readers(seed))[family]).toMatchObject({ status: "UNAVAILABLE", unavailableReason: "OPENING_SOURCE_UNAVAILABLE", isReconciled: false });
  expect(await ledger(seed)).toEqual(before);
  });
}
test("lost allocation metadata cannot hide retained payables GL", () => expectLostAllocationUnavailable("payables", "pay-custom"));
test("lost allocation metadata cannot hide retained recoverables GL", () => expectLostAllocationUnavailable("recoverables", "rec-custom"));
test("lost allocation metadata cannot hide retained partners GL", () => expectLostAllocationUnavailable("partners", "cap-b"));

function expectFutureOpeningUnavailable(endpoint: ReconciliationEndpoint) {
  return withFrozenScheduler(async () => {
  const year = new Date().getUTCFullYear();
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.UTC(year, 5, 15));
  try {
    const openingDate = Date.UTC(year, 5, 17);
    const seed = await fixture(openingDate);
    expect(await seed.owner.query(endpoint, { orgId: seed.orgId, toDate: openingDate })).toMatchObject({ status: "AVAILABLE", isReconciled: true });
    const before = await ledger(seed);
    for (const toDate of [undefined, Date.UTC(year, 5, 16)]) {
      expect(await seed.owner.query(endpoint, { orgId: seed.orgId, toDate })).toMatchObject({
        status: "UNAVAILABLE", unavailableReason: "AS_OF_DATE_UNSUPPORTED", isReconciled: false, currencies: [], byCurrency: {},
      });
    }
    expect(await ledger(seed)).toEqual(before);
  } finally { clock.mockRestore(); }
  });
}
test("future-dated opening refuses earlier advances populations", () => expectFutureOpeningUnavailable(api.accountingReports.employeeAdvancesReconciliation));
test("future-dated opening refuses earlier recoverables populations", () => expectFutureOpeningUnavailable(api.accountingReports.supplierRecoverablesReconciliation));
test("future-dated opening refuses earlier partners populations", () => expectFutureOpeningUnavailable(api.accountingReports.partnerCapitalReconciliation));
// Supplier payables is the one family whose subledger is rebuilt AS OF the cutoff (SCRUM-876, #739): an opening dated
// after the cutoff is then absent from BOTH sides, so an earlier cutoff reconciles at zero instead of refusing.
test("future-dated opening refuses earlier payables populations", () => withFrozenScheduler(async () => {
  const year = new Date().getUTCFullYear();
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.UTC(year, 5, 15));
  try {
    const openingDate = Date.UTC(year, 5, 17);
    const seed = await fixture(openingDate);
    expect(await seed.owner.query(api.accountingReports.supplierPayablesReconciliation, { orgId: seed.orgId, toDate: openingDate })).toMatchObject({ status: "AVAILABLE", isReconciled: true });
    const before = await ledger(seed);
    for (const toDate of [undefined, Date.UTC(year, 5, 16)]) {
      expect(await seed.owner.query(api.accountingReports.supplierPayablesReconciliation, { orgId: seed.orgId, toDate })).toMatchObject({
        status: "AVAILABLE", isReconciled: true, byCurrency: {},
      });
    }
    expect(await ledger(seed)).toEqual(before);
  } finally { clock.mockRestore(); }
}));

test("supplier payables refuses past cutoffs and non-finite dates", () => withFrozenScheduler(async () => {
  const seed = await fixture();
  // A finite past cutoff is supported (dated reconstruction, SCRUM-876); only a non-finite one is refused.
  expect(await seed.owner.query(api.accountingReports.supplierPayablesReconciliation, { orgId: seed.orgId, toDate: Date.now() - 60_000 })).toMatchObject({ status: "AVAILABLE", isReconciled: true });
  for (const toDate of [Number.NaN, Number.POSITIVE_INFINITY]) {
    expect(await seed.owner.query(api.accountingReports.supplierPayablesReconciliation, { orgId: seed.orgId, toDate })).toMatchObject({
      status: "UNAVAILABLE", unavailableReason: "INVALID_DATE", isReconciled: false, currencies: [], byCurrency: {},
    });
  }
}));

test("an opening supplier recovery receipt stays in the supported family", () => withFrozenScheduler(async () => {
  const seed = await fixture();
  const recovery = await seed.t.run(async ctx => (await ctx.db.query("supplierCostRecoveries").collect()).find(row => row.origin === "OPENING" && row.openingRowKey === "rec-custom"));
  if (!recovery) throw new Error("Missing opening recovery fixture");
  await seed.owner.mutation(api.supplierCostRecoveries.recordReceipt, { orgId: seed.orgId, recoveryId: recovery._id,
    amountMinor: 1_000, method: "CASH", receivedDate: Date.now(), idempotencyKey: "closure-recovery-receipt" });
  const before = await ledger(seed);
  expect(await seed.owner.query(api.accountingReports.supplierRecoverablesReconciliation, { orgId: seed.orgId })).toMatchObject({
    status: "AVAILABLE", isReconciled: true, byCurrency: { JOD: { glBalanceMinor: 69_000, subledgerBalanceMinor: 69_000, discrepancyMinor: 0 } }, unexplainedOpeningDifference: null,
  });
  expect(await ledger(seed)).toEqual(before);
}));

test("an orphan opening journal cannot hide a deleted custom payable", () => withFrozenScheduler(async () => {
  const seed = await fixture();
  await seed.t.run(async (ctx) => {
    const payable = await ctx.db.query("vehicleSupplierPayables").first();
    const draft = await ctx.db.query("openingBalanceDrafts").first();
    if (!payable || !draft) throw new Error("Missing opening provenance fixture");
    await ctx.db.delete(payable._id);
    await ctx.db.delete(draft._id);
  });
  const before = await ledger(seed);
  const result = await seed.owner.query(api.accountingReports.supplierPayablesReconciliation, { orgId: seed.orgId });
  expect(result).toMatchObject({ status: "UNAVAILABLE", unavailableReason: "OPENING_SOURCE_UNAVAILABLE", isReconciled: false, currencies: [], byCurrency: {} });
  expect(await ledger(seed)).toEqual(before);
}));

type ReconciliationEndpoint = typeof api.accountingReports.employeeAdvancesReconciliation;

test("missing payable provenance has a truthful close warning", () => withFrozenScheduler(async () => {
  const seed = await fixture();
  await seed.t.run(async (ctx) => {
    const draft = await ctx.db.query("openingBalanceDrafts").first();
    if (!draft) throw new Error("Missing opening fixture");
    await ctx.db.delete(draft._id);
  });
  const checklist = await seed.owner.query(api.accountingPeriods.closeChecklist, { orgId: seed.orgId, periodId: seed.periodId });
  expect(checklist.warnings).toContain(SUPPLIER_PAYABLES_RECON_OPENING_SOURCE_WARNING);
  expect(checklist.warnings).not.toContain("Supplier payables reconciliation could not be completed: there are too many records to verify in one pass. Review supplier payables manually.");
}));

async function expectHistoricalDatesUnavailable(endpoint: ReconciliationEndpoint) {
  return withFrozenScheduler(async () => {
    const seed = await fixture();
    for (const toDate of [Date.UTC(new Date().getUTCFullYear(), 0, 1) - 1, Date.now() - 60_000]) {
      const result = await seed.owner.query(endpoint, { orgId: seed.orgId, toDate });
      expect(result).toEqual({ status: "UNAVAILABLE", unavailableReason: "AS_OF_DATE_UNSUPPORTED", isReconciled: false, currencies: [], byCurrency: {}, unexplainedOpeningDifference: null });
    }
  });
}

test("employee advances refuses unsupported historical dates including before cutover and intraday", () => expectHistoricalDatesUnavailable(api.accountingReports.employeeAdvancesReconciliation));
test("supplier recoverables refuses unsupported historical dates including before cutover and intraday", () => expectHistoricalDatesUnavailable(api.accountingReports.supplierRecoverablesReconciliation));
test("partner capital refuses unsupported historical dates including before cutover and intraday", () => expectHistoricalDatesUnavailable(api.accountingReports.partnerCapitalReconciliation));

test("a later native draw and equal opening tamper cannot produce a historical match", () => withFrozenScheduler(async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.UTC(new Date().getUTCFullYear(), 5, 15));
  try {
    const seed = await fixture();
    const toDate = Date.UTC(new Date().getUTCFullYear(), 0, 2);
    await seed.owner.mutation(api.partnerEquity.recordEquityMovement, {
      orgId: seed.orgId, partnerId: seed.partnerA, type: "DRAW", amountMinor: 700,
      paymentMethod: "CASH", idempotencyKey: "dated-reconciliation-draw", occurredAt: toDate + 86_400_000,
    });
    await settleScheduledOnly(seed.t, seed.orgId);
    await seed.t.run(async (ctx) => {
      await ctx.db.patch(seed.partnerA, { openingBalanceMinor: 50_700 });
    });
    const before = await ledger(seed);
    const current = await seed.owner.query(api.accountingReports.partnerCapitalReconciliation, { orgId: seed.orgId });
    expect(current.byCurrency.JOD?.discrepancyMinor).toBe(-700);
    expect(current.unexplainedOpeningDifference?.label.en).toBe(LABEL_EN);
    const historical = await seed.owner.query(api.accountingReports.partnerCapitalReconciliation, { orgId: seed.orgId, toDate });
    expect(historical).toMatchObject({ status: "UNAVAILABLE", unavailableReason: "AS_OF_DATE_UNSUPPORTED", isReconciled: false, unexplainedOpeningDifference: null });
    expect(await ledger(seed)).toEqual(before);
  } finally {
    clock.mockRestore();
  }
}));

async function expectGenericBoundaryError(endpoint: ReconciliationEndpoint) {
  return withFrozenScheduler(async () => {
    const seed = await fixture();
    await seed.t.run(async (ctx) => {
      // Duplicate system controls force the real indexed unique() read to reject asynchronously.
      for (const systemKey of ["EMPLOYEE_ADVANCES", "RECEIVABLE_FROM_SUPPLIERS", "PARTNER_CAPITAL"]) {
        const account = await ctx.db.query("chartOfAccounts").withIndex("by_org_systemKey", q => q.eq("orgId", seed.orgId).eq("systemKey", systemKey)).unique();
        if (!account) throw new Error("Missing boundary fixture account");
        const { _id, _creationTime, ...fields } = account;
        void _id; void _creationTime;
        await ctx.db.insert("chartOfAccounts", fields);
      }
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(seed.owner.query(endpoint, { orgId: seed.orgId })).rejects.toThrow("An unexpected error occurred. Please try again later.");
      expect(log).toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });
}

test("employee advances logs unexpected async failures and exposes a generic boundary error", () => expectGenericBoundaryError(api.accountingReports.employeeAdvancesReconciliation));
test("supplier recoverables logs unexpected async failures and exposes a generic boundary error", () => expectGenericBoundaryError(api.accountingReports.supplierRecoverablesReconciliation));
test("partner capital logs unexpected async failures and exposes a generic boundary error", () => expectGenericBoundaryError(api.accountingReports.partnerCapitalReconciliation));

async function ledger(seed: Seed) {
  return seed.t.run(async (ctx) => ({
    journals: await ctx.db.query("journalEntries").collect(),
    lines: await ctx.db.query("journalLines").collect(),
    snapshots: await ctx.db.query("accountBalanceSnapshots").collect(),
    events: await ctx.db.query("accountingEvents").collect(),
    pending: await ctx.db.query("pendingAccountingEvents").collect(),
    accounts: await ctx.db.query("chartOfAccounts").collect(),
  }));
}

async function readers(seed: Seed) {
  const { owner, orgId } = seed;
  return {
    advances: await owner.query(api.accountingReports.employeeAdvancesReconciliation, { orgId }),
    recoverables: await owner.query(api.accountingReports.supplierRecoverablesReconciliation, { orgId }),
    partners: await owner.query(api.accountingReports.partnerCapitalReconciliation, { orgId }),
    payables: await owner.query(api.accountingReports.supplierPayablesReconciliation, { orgId }),
  };
}

test("an untampered public opening reconciles on every family, with no difference label", () => withFrozenScheduler(async () => {
  const seed = await fixture();
  const result = await readers(seed);
  expect(result.advances.byCurrency.JOD).toMatchObject({ glBalanceMinor: 100_000, subledgerBalanceMinor: 100_000, discrepancyMinor: 0 });
  expect(result.recoverables.byCurrency.JOD).toMatchObject({ glBalanceMinor: 70_000, subledgerBalanceMinor: 70_000, discrepancyMinor: 0 });
  expect(result.partners.byCurrency.JOD).toMatchObject({ glBalanceMinor: 80_000, subledgerBalanceMinor: 80_000, discrepancyMinor: 0 });
  expect(result.payables.byCurrency.JOD).toMatchObject({ glBalanceMinor: 30_000, subledgerBalanceMinor: 30_000, discrepancyMinor: 0 });
  for (const family of Object.values(result)) {
    expect(family).toMatchObject({ status: "AVAILABLE", isReconciled: true, unexplainedOpeningDifference: null });
  }
}));

const tampers: ReadonlyArray<{
  name: string;
  family: "advances" | "recoverables" | "partners" | "payables";
  expectedMinor: number;
  tamper: (seed: Seed) => Promise<unknown>;
}> = [
  { name: "staff advance recovered without a ledger entry", family: "advances", expectedMinor: 1_000,
    tamper: (seed) => seed.t.run(async (ctx) => {
      const row = await ctx.db.query("employeeAdvances").first();
      if (!row) throw new Error("Missing opening advance");
      await ctx.db.patch(row._id, { recoveredMinor: 1_000 });
    }) },
  { name: "staff advance soft-deleted", family: "advances", expectedMinor: 100_000,
    tamper: (seed) => seed.t.run(async (ctx) => {
      const row = await ctx.db.query("employeeAdvances").first();
      if (!row) throw new Error("Missing opening advance");
      await ctx.db.patch(row._id, { isDeleted: true });
    }) },
  { name: "staff advance marked written off without a ledger entry", family: "advances", expectedMinor: 100_000,
    tamper: (seed) => seed.t.run(async (ctx) => {
      const row = await ctx.db.query("employeeAdvances").first();
      if (!row) throw new Error("Missing opening advance");
      await ctx.db.patch(row._id, { status: "WRITTEN_OFF" });
    }) },
  { name: "opening draft header lost while its journal remains (staff advance also part-recovered)", family: "advances", expectedMinor: 1_000,
    tamper: (seed) => seed.t.run(async (ctx) => {
      const advance = await ctx.db.query("employeeAdvances").first();
      if (!advance) throw new Error("Missing opening advance");
      await ctx.db.patch(advance._id, { recoveredMinor: 1_000 });
      for (const draft of await ctx.db.query("openingBalanceDrafts").collect()) await ctx.db.delete(draft._id);
    }) },
  { name: "opening journal marked REVERSED while its draft remains (staff advance also part-recovered)", family: "advances", expectedMinor: 1_000,
    tamper: (seed) => seed.t.run(async (ctx) => {
      const advance = await ctx.db.query("employeeAdvances").first();
      const journal = (await ctx.db.query("journalEntries").collect()).find((row) => row.category === "OPENING_BALANCE");
      if (!advance || !journal) throw new Error("Missing opening advance or journal");
      await ctx.db.patch(advance._id, { recoveredMinor: 1_000 });
      await ctx.db.patch(journal._id, { status: "REVERSED" });
    }) },
  { name: "staff advance row deleted", family: "advances", expectedMinor: 100_000,
    tamper: (seed) => seed.t.run(async (ctx) => {
      const row = await ctx.db.query("employeeAdvances").first();
      if (!row) throw new Error("Missing opening advance");
      await ctx.db.delete(row._id);
    }) },
  { name: "system-control supplier recoverable partly recovered without a ledger entry", family: "recoverables", expectedMinor: 2_000,
    tamper: (seed) => seed.t.run(async (ctx) => {
      const row = (await ctx.db.query("supplierCostRecoveries").collect()).find((r) => r.origin === "OPENING" && r.amountDueMinor === 50_000);
      if (!row) throw new Error("Missing system-control recovery");
      await ctx.db.patch(row._id, { amountRecoveredMinor: 2_000 });
    }) },
  { name: "supplier recoverable marked PARTIALLY_RECOVERED with 2_000 recovered and no ledger entry", family: "recoverables", expectedMinor: 2_000,
    tamper: (seed) => seed.t.run(async (ctx) => {
      const row = (await ctx.db.query("supplierCostRecoveries").collect()).find((r) => r.origin === "OPENING" && r.amountDueMinor === 50_000);
      if (!row) throw new Error("Missing system-control recovery");
      await ctx.db.patch(row._id, { amountRecoveredMinor: 2_000, status: "PARTIALLY_RECOVERED" });
    }) },
  { name: "supplier recoverable marked RECOVERED though only 2_000 was recovered", family: "recoverables", expectedMinor: 2_000,
    tamper: (seed) => seed.t.run(async (ctx) => {
      const row = (await ctx.db.query("supplierCostRecoveries").collect()).find((r) => r.origin === "OPENING" && r.amountDueMinor === 50_000);
      if (!row) throw new Error("Missing system-control recovery");
      await ctx.db.patch(row._id, { amountRecoveredMinor: 2_000, status: "RECOVERED" });
    }) },
  { name: "custom-control supplier recoverable row deleted", family: "recoverables", expectedMinor: 20_000,
    tamper: (seed) => seed.t.run(async (ctx) => {
      const row = (await ctx.db.query("supplierCostRecoveries").collect()).find((r) => r.origin === "OPENING" && r.amountDueMinor === 20_000);
      if (!row) throw new Error("Missing custom-control recovery");
      await ctx.db.delete(row._id);
    }) },
  { name: "partner opening balance raised without a ledger entry", family: "partners", expectedMinor: -700,
    tamper: (seed) => seed.t.run(async (ctx) => {
      const partner = await ctx.db.get(seed.partnerA);
      if (!partner) throw new Error("Missing partner");
      await ctx.db.patch(partner._id, { openingBalanceMinor: (partner.openingBalanceMinor ?? 0) + 700 });
    }) },
  { name: "partner row removed", family: "partners", expectedMinor: 30_000,
    tamper: (seed) => seed.t.run((ctx) => ctx.db.patch(seed.partnerB, { isDeleted: true })) },
  { name: "custom-control payable cancelled without a ledger entry", family: "payables", expectedMinor: 30_000,
    tamper: (seed) => seed.t.run(async (ctx) => {
      const row = await ctx.db.query("vehicleSupplierPayables").first();
      if (!row) throw new Error("Missing opening payable");
      await ctx.db.patch(row._id, { status: "CANCELLED" });
    }) },
  { name: "custom-control payable row deleted", family: "payables", expectedMinor: 30_000,
    tamper: (seed) => seed.t.run(async (ctx) => {
      const row = await ctx.db.query("vehicleSupplierPayables").first();
      if (!row) throw new Error("Missing opening payable");
      await ctx.db.delete(row._id);
    }) },
];

async function expectTamperReportedNotPosted({ family, expectedMinor, tamper }: (typeof tampers)[number]) {
  const seed = await fixture();
  await tamper(seed);
  const before = await ledger(seed);
  const result = (await readers(seed))[family];
  expect(result.status).toBe("AVAILABLE");
  expect(result.byCurrency.JOD?.discrepancyMinor).toBe(expectedMinor);
  expect(result.isReconciled).toBe(false);
  expect(result.unexplainedOpeningDifference).toEqual({
    label: { en: LABEL_EN, ar: LABEL_AR },
    currencies: ["JOD"],
  });
  // Owner ruling 2026-10-28: reported, never resolved. No journal, line, snapshot, event or account moved.
  expect(await ledger(seed)).toEqual(before);
}

test.each(tampers)("$name is reported as an unexplained opening difference and nothing is posted", (entry) => withFrozenScheduler(() => expectTamperReportedNotPosted(entry)));

// One literally named, non-parameterized check per family, so each regression-library record can bind
// an exact title (a parameterized title cannot be bound). Same assertions as the table above.
function tamperCase(name: string) {
  const entry = tampers.find((row) => row.name === name);
  if (!entry) throw new Error(`Missing tamper case ${name}`);
  return entry;
}

test("a staff advance recovered without a ledger entry is reported as an unexplained opening difference and nothing is posted", () =>
  withFrozenScheduler(() => expectTamperReportedNotPosted(tamperCase("staff advance recovered without a ledger entry"))));

test("a supplier recoverable row deleted from a custom control is reported as an unexplained opening difference and nothing is posted", () =>
  withFrozenScheduler(() => expectTamperReportedNotPosted(tamperCase("custom-control supplier recoverable row deleted"))));

test("a partner opening balance raised without a ledger entry is reported as an unexplained opening difference and nothing is posted", () =>
  withFrozenScheduler(() => expectTamperReportedNotPosted(tamperCase("partner opening balance raised without a ledger entry"))));

test("a custom-control supplier payable cancelled without a ledger entry is reported as an unexplained opening difference and nothing is posted", () =>
  withFrozenScheduler(() => expectTamperReportedNotPosted(tamperCase("custom-control payable cancelled without a ledger entry"))));

test("a public partner contribution and draw stay reconciled, and a lost draw is reported", () => withFrozenScheduler(async () => {
  const seed = await fixture();
  await seed.owner.mutation(api.partnerEquity.recordEquityMovement, {
    orgId: seed.orgId, partnerId: seed.partnerA, type: "CONTRIBUTION", amountMinor: 4_000, paymentMethod: "CASH", idempotencyKey: "closure-contribution",
  });
  await seed.owner.mutation(api.partnerEquity.recordEquityMovement, {
    orgId: seed.orgId, partnerId: seed.partnerA, type: "DRAW", amountMinor: 10_000, paymentMethod: "CASH", idempotencyKey: "closure-draw",
  });
  await settleScheduledOnly(seed.t, seed.orgId);
  const reconciled = (await readers(seed)).partners;
  expect(reconciled).toMatchObject({ status: "AVAILABLE", unexplainedOpeningDifference: null });
  // 80_000 opening + 4_000 contribution - 10_000 draw, on both sides.
  expect(reconciled.byCurrency.JOD).toMatchObject({ glBalanceMinor: 74_000, subledgerBalanceMinor: 74_000, discrepancyMinor: 0 });
  await seed.t.run(async (ctx) => {
    const draw = (await ctx.db.query("partnerEquityTransactions").collect()).find((row) => row.type === "DRAW");
    if (!draw) throw new Error("Missing draw movement");
    await ctx.db.delete(draw._id);
  });
  const before = await ledger(seed);
  const lost = (await readers(seed)).partners;
  // The draw's debit to Partner Drawings is still in the GL; the subledger forgot it.
  expect(lost.byCurrency.JOD).toMatchObject({ glBalanceMinor: 74_000, subledgerBalanceMinor: 84_000, discrepancyMinor: -10_000 });
  expect(lost.unexplainedOpeningDifference?.label.en).toBe(LABEL_EN);
  expect(await ledger(seed)).toEqual(before);
}));

// Ordinary operations with NO opening: the GL control accounts must come from the chart itself,
// not only from an opening's allocations. This is what keeps ordinary (non-opening) flows reconciled.
test("ordinary advances, supplier costs and partner contributions reconcile with no opening at all", () => withFrozenScheduler(async () => {
  await import("./accountingOutbox");
  const t = convexTestWithComponents(schema, import.meta.glob("./**/*.*s"));
  registerRateLimiter(t);
  const { orgId, employeeId } = await t.run(async (ctx) => {
    const orgId = await ctx.db.insert("organizations", { name: "QA TEST ordinary flows", createdAt: Date.now() });
    const ownerId = await ctx.db.insert("users", { clerkId: "closure-ordinary-owner", email: "owner@example.test" });
    const employeeId = await ctx.db.insert("users", { clerkId: "closure-ordinary-employee", email: "employee@example.test" });
    const ownerRole = await ctx.db.insert("roles", { orgId, name: "OWNER", isSystemOwnerRole: true, permissions: [] });
    const staffRole = await ctx.db.insert("roles", { orgId, name: "ACCOUNTANT", permissions: ["view:finance"] });
    await ctx.db.insert("memberships", { orgId, userId: ownerId, roleId: ownerRole });
    await ctx.db.insert("memberships", { orgId, userId: employeeId, roleId: staffRole });
    await ctx.db.insert("subscriptions", { orgId, plan: "professional", status: "active", createdAt: Date.now(), updatedAt: Date.now() });
    await ctx.db.insert("orgSettings", { orgId, currency: "JOD", currencySymbol: "JD", enabledPaymentTypes: ["CASH"] });
    return { orgId, employeeId };
  });
  const owner = t.withIdentity({ subject: "closure-ordinary-owner" });
  await owner.mutation(api.chartOfAccounts.initialize, { orgId });
  const year = new Date().getUTCFullYear();
  await owner.mutation(api.accountingPeriods.create, { orgId, startDate: Date.UTC(year, 0, 1),
    endDate: Date.UTC(year, 11, 31, 23, 59, 59, 999), fiscalYear: year, periodNumber: 1 });
  const [period] = await owner.query(api.accountingPeriods.list, { orgId });
  if (!period) throw new Error("Missing synthetic period");
  await owner.mutation(api.accountingPeriods.open, { orgId, periodId: period._id });
  const vehicleId = await t.run(async (ctx) => ctx.db.insert("vehicles", { orgId, vin: "VINCLOSURE858", make: "Toyota", model: "Camry",
    year: 2024, mileage: 10, color: "White", fuelType: "Gas", transmission: "Auto", sellingPrice: 12_500, status: "AVAILABLE",
    sourceType: "SOURCED", sourcedFromName: "Synthetic supplier", sourceCost: 9_500,
    sourcedSupplierId: await supplierIdInCtx(ctx, orgId, "Synthetic supplier") } as never));
  const partnerId = await owner.mutation(api.partnerEquity.add, { orgId, partnerName: "Synthetic ordinary", idempotencyKey: "closure-ordinary-partner" });
  await owner.mutation(api.payroll.recordAdvance, { orgId, userId: employeeId, amount: 25, method: "CASH", idempotencyKey: "closure-ordinary-advance" });
  await owner.mutation(api.expenses.create, { orgId, vehicleId, title: "Synthetic supplier-borne cost", amount: 200,
    date: Date.now() - 60_000, category: "TRANSPORT", status: "PAID", paymentMethod: "CASH", costBearer: "SUPPLIER",
    vendorSupplierId: (await t.run((ctx) => ctx.db.get(vehicleId)))!.sourcedSupplierId,
    idempotencyKey: "closure-ordinary-expense" } as never);
  await owner.mutation(api.partnerEquity.recordEquityMovement, { orgId, partnerId, type: "CONTRIBUTION", amountMinor: 4_000,
    paymentMethod: "CASH", idempotencyKey: "closure-ordinary-contribution" });
  await settleScheduledOnly(t, orgId);
  const advances = await owner.query(api.accountingReports.employeeAdvancesReconciliation, { orgId });
  const recoverables = await owner.query(api.accountingReports.supplierRecoverablesReconciliation, { orgId });
  const partners = await owner.query(api.accountingReports.partnerCapitalReconciliation, { orgId });
  expect(advances.byCurrency.JOD).toMatchObject({ glBalanceMinor: 25_000, subledgerBalanceMinor: 25_000, discrepancyMinor: 0 });
  expect(recoverables.byCurrency.JOD).toMatchObject({ glBalanceMinor: 200_000, subledgerBalanceMinor: 200_000, discrepancyMinor: 0 });
  expect(partners.byCurrency.JOD).toMatchObject({ glBalanceMinor: 4_000, subledgerBalanceMinor: 4_000, discrepancyMinor: 0 });
  for (const family of [advances, recoverables, partners]) {
    expect(family).toMatchObject({ status: "AVAILABLE", isReconciled: true, unexplainedOpeningDifference: null });
  }
}));

test("the same difference without any opening history is reported but not labelled an opening difference", () => withFrozenScheduler(async () => {
  await import("./accountingOutbox");
  const t = convexTestWithComponents(schema, import.meta.glob("./**/*.*s"));
  registerRateLimiter(t);
  const orgId = await t.run(async (ctx) => {
    const orgId = await ctx.db.insert("organizations", { name: "QA TEST no opening", createdAt: Date.now() });
    const ownerId = await ctx.db.insert("users", { clerkId: "closure-no-opening-owner", email: "owner@example.test" });
    const ownerRole = await ctx.db.insert("roles", { orgId, name: "OWNER", isSystemOwnerRole: true, permissions: [] });
    await ctx.db.insert("memberships", { orgId, userId: ownerId, roleId: ownerRole });
    await ctx.db.insert("subscriptions", { orgId, plan: "professional", status: "active", createdAt: Date.now(), updatedAt: Date.now() });
    await ctx.db.insert("orgSettings", { orgId, currency: "JOD", currencySymbol: "JD", enabledPaymentTypes: ["CASH"] });
    await ctx.db.insert("employeeAdvances", { orgId, userId: ownerId, amountMinor: 5_000, recoveredMinor: 0, currency: "JOD",
      date: Date.now(), status: "OUTSTANDING", createdAt: Date.now(), updatedAt: Date.now() });
    return orgId;
  });
  const owner = t.withIdentity({ subject: "closure-no-opening-owner" });
  await owner.mutation(api.chartOfAccounts.initialize, { orgId });
  const result = await owner.query(api.accountingReports.employeeAdvancesReconciliation, { orgId });
  expect(result.byCurrency.JOD?.discrepancyMinor).toBe(-5_000);
  expect(result.unexplainedOpeningDifference).toBeNull();
}));

test.each(["PENDING", "FAILED"] as const)("a %s posting makes the readers unavailable instead of reporting a false difference", (status) => withFrozenScheduler(async () => {
  const seed = await fixture();
  await seed.t.run(async (ctx) => {
    const owner = await ctx.db.query("users").first();
    if (!owner) throw new Error("Missing synthetic actor");
    await ctx.db.insert("pendingAccountingEvents", {
      orgId: seed.orgId, kind: "POST", status, eventType: "EMPLOYEE_ADVANCE_PAID",
      idempotencyKey: "synthetic-pending", accountingDate: Date.now(), actorId: owner._id,
      sourceType: "employeeAdvances", sourceId: "synthetic", attempts: 0, createdAt: Date.now(),
    });
  });
  const result = await readers(seed);
  for (const family of [result.advances, result.recoverables, result.partners]) {
    expect(family).toMatchObject({ status: "UNAVAILABLE", unavailableReason: "PENDING_POSTINGS", isReconciled: false });
  }
}));

// The close checklist is where finance actually sees these. Warnings are fixed constants because
// the close mutation matches acknowledged warnings verbatim.
const OPENING_WARNING_TEXTS: readonly string[] = [
  ...Object.values(OPENING_DIFFERENCE_WARNING_BY_FAMILY),
  ...Object.values(OPENING_RECON_UNAVAILABLE_WARNING_BY_FAMILY),
];
const openingWarnings = (warnings: readonly string[]) => warnings.filter((warning) => OPENING_WARNING_TEXTS.includes(warning));

test("the close checklist stays silent for an untampered opening", () => withFrozenScheduler(async () => {
  const seed = await fixture();
  const checklist = await seed.owner.query(api.accountingPeriods.closeChecklist, { orgId: seed.orgId, periodId: seed.periodId });
  expect(openingWarnings(checklist.warnings)).toEqual([]);
  for (const key of ["employeeAdvancesReconciliation", "supplierRecoverablesReconciliation", "partnerCapitalReconciliation"] as const) {
    expect(checklist[key]).toMatchObject({ status: "AVAILABLE", isReconciled: true });
  }
}));

test.each([
  { name: "advances", family: "EMPLOYEE_ADVANCES" as const, tamper: (seed: Seed) => seed.t.run(async (ctx) => {
    const row = await ctx.db.query("employeeAdvances").first();
    if (!row) throw new Error("Missing advance");
    await ctx.db.patch(row._id, { recoveredMinor: 1_000 });
  }) },
  { name: "supplier recoverables", family: "SUPPLIER_RECOVERABLES" as const, tamper: (seed: Seed) => seed.t.run(async (ctx) => {
    const row = (await ctx.db.query("supplierCostRecoveries").collect()).find((r) => r.origin === "OPENING");
    if (!row) throw new Error("Missing recoverable");
    await ctx.db.patch(row._id, { amountRecoveredMinor: 500 });
  }) },
  { name: "partner capital", family: "PARTNER_CAPITAL" as const, tamper: (seed: Seed) => seed.t.run((ctx) => ctx.db.patch(seed.partnerB, { isDeleted: true })) },
  { name: "supplier payables", family: "SUPPLIER_PAYABLES" as const, tamper: (seed: Seed) => seed.t.run(async (ctx) => {
    const row = await ctx.db.query("vehicleSupplierPayables").first();
    if (!row) throw new Error("Missing opening payable");
    await ctx.db.patch(row._id, { status: "CANCELLED" });
  }) },
])("the close checklist reports a tampered $name opening as an unexplained difference and posts nothing", ({ family, tamper }) => withFrozenScheduler(async () => {
  const seed = await fixture();
  await tamper(seed);
  const before = await ledger(seed);
  const checklist = await seed.owner.query(api.accountingPeriods.closeChecklist, { orgId: seed.orgId, periodId: seed.periodId });
  expect(openingWarnings(checklist.warnings)).toEqual([OPENING_DIFFERENCE_WARNING_BY_FAMILY[family]]);
  expect(checklist.warnings.some((warning) => warning.startsWith(LABEL_EN))).toBe(true);
  expect(checklist.blockers).toEqual([]);
  expect(await ledger(seed)).toEqual(before);
}));

test("a queued posting makes the close checklist say the opening families could not be reconciled", () => withFrozenScheduler(async () => {
  const seed = await fixture();
  await seed.t.run(async (ctx) => {
    const owner = await ctx.db.query("users").first();
    if (!owner) throw new Error("Missing synthetic actor");
    await ctx.db.insert("pendingAccountingEvents", {
      orgId: seed.orgId, kind: "POST", status: "PENDING", eventType: "EMPLOYEE_ADVANCE_PAID",
      idempotencyKey: "synthetic-pending-checklist", accountingDate: Date.UTC(new Date().getUTCFullYear() + 5, 0, 1), actorId: owner._id,
      sourceType: "employeeAdvances", sourceId: "synthetic", attempts: 0, createdAt: Date.now(),
    });
  });
  const checklist = await seed.owner.query(api.accountingPeriods.closeChecklist, { orgId: seed.orgId, periodId: seed.periodId });
  expect(openingWarnings(checklist.warnings)).toEqual(Object.values(OPENING_RECON_UNAVAILABLE_WARNING_BY_FAMILY));
}));

test("an organization with no opening history gets no opening warning from a queued posting", () => withFrozenScheduler(async () => {
  await import("./accountingOutbox");
  const t = convexTestWithComponents(schema, import.meta.glob("./**/*.*s"));
  registerRateLimiter(t);
  const { orgId, ownerId } = await t.run(async (ctx) => {
    const orgId = await ctx.db.insert("organizations", { name: "QA TEST no opening checklist", createdAt: Date.now() });
    const ownerId = await ctx.db.insert("users", { clerkId: "closure-no-opening-checklist", email: "owner@example.test" });
    const ownerRole = await ctx.db.insert("roles", { orgId, name: "OWNER", isSystemOwnerRole: true, permissions: [] });
    await ctx.db.insert("memberships", { orgId, userId: ownerId, roleId: ownerRole });
    await ctx.db.insert("subscriptions", { orgId, plan: "professional", status: "active", createdAt: Date.now(), updatedAt: Date.now() });
    await ctx.db.insert("orgSettings", { orgId, currency: "JOD", currencySymbol: "JD", enabledPaymentTypes: ["CASH"] });
    return { orgId, ownerId };
  });
  const owner = t.withIdentity({ subject: "closure-no-opening-checklist" });
  await owner.mutation(api.chartOfAccounts.initialize, { orgId });
  const year = new Date().getUTCFullYear();
  await owner.mutation(api.accountingPeriods.create, { orgId, startDate: Date.UTC(year, 0, 1),
    endDate: Date.UTC(year, 11, 31, 23, 59, 59, 999), fiscalYear: year, periodNumber: 1 });
  const [period] = await owner.query(api.accountingPeriods.list, { orgId });
  if (!period) throw new Error("Missing synthetic period");
  await t.run((ctx) => ctx.db.insert("pendingAccountingEvents", {
    orgId, kind: "POST", status: "PENDING", eventType: "EMPLOYEE_ADVANCE_PAID",
    idempotencyKey: "synthetic-pending-no-opening", accountingDate: Date.UTC(year + 5, 0, 1), actorId: ownerId,
    sourceType: "employeeAdvances", sourceId: "synthetic", attempts: 0, createdAt: Date.now(),
  }));
  const checklist = await owner.query(api.accountingPeriods.closeChecklist, { orgId, periodId: period._id });
  expect(checklist.employeeAdvancesReconciliation.status).toBe("UNAVAILABLE");
  expect(openingWarnings(checklist.warnings)).toEqual([]);
}));


type SeededFamily = {
  sourceType: string;
  eventType: "EMPLOYEE_ADVANCE_PAID" | "SUPPLIER_COST_RECOVERY_RECEIVED";
  advanceRow: boolean;
};
const ADVANCE_FAMILY: SeededFamily = { sourceType: "employeeAdvances", eventType: "EMPLOYEE_ADVANCE_PAID", advanceRow: true };
const RECOVERY_FAMILY: SeededFamily = {
  sourceType: "supplierCostRecoveryReceipts", eventType: "SUPPLIER_COST_RECOVERY_RECEIVED", advanceRow: false,
};

/** Seeds pairs native advances, each issued once and reversed once, so 2 * pairs journals sit on the advances account. */
async function seedReversedAdvancePairs(
  t: Seed["t"],
  orgId: Seed["orgId"],
  employeeId: Seed["employeeId"],
  advancesAccountId: Id<"chartOfAccounts">,
  actorId: Id<"users">,
  pairs: number,
  tag: string,
  family: SeededFamily = ADVANCE_FAMILY,
  balancingAccountId?: Id<"chartOfAccounts">,
  eventPayloadBytes = 0,
  ledgerOptions: { periodId?: Id<"accountingPeriods">; lineDescriptionBytes?: number } = {},
) {
  // Seed in chunks: under `transactionLimits` each insert's triggers also count against one function's read ceilings.
  const chunk = ledgerOptions.lineDescriptionBytes ? 4 : SEED_CHUNK;
  for (let from = 0; from < pairs; from += chunk) {
  await t.run(async (ctx) => {
    const now = Date.now();
    for (let i = from; i < Math.min(pairs, from + chunk); i++) {
      const advId = family.advanceRow
        ? String(await ctx.db.insert("employeeAdvances", {
            orgId,
            userId: employeeId,
            amountMinor: 1000,
            recoveredMinor: 1000,
            currency: "JOD",
            date: now,
            status: "RECOVERED",
            isDeleted: true,
            createdAt: now,
            updatedAt: now,
          }))
        : `${tag}-src-${i}`;

      const forwardEventId = await ctx.db.insert("accountingEvents", {
        orgId,
        eventType: family.eventType,
        sourceType: family.sourceType,
        sourceId: advId,
        eventVersion: 1,
        idempotencyKey: `${tag}-fwd-event-${i}`,
        occurredAt: now,
        accountingDate: now,
        currency: "JOD",
        payload: eventPayloadBytes > 0 ? { note: "x".repeat(eventPayloadBytes) } : {},
        status: "REVERSED",
        createdBy: actorId,
        createdAt: now,
      });

      const forwardJournalId = await ctx.db.insert("journalEntries", {
        orgId,
        accountingEventId: forwardEventId,
        journalNumber: `JE-${tag}-F${i}`,
        accountingDate: now,
        sourceType: family.sourceType,
        sourceId: advId,
        category: "SYSTEM",
        memo: `Pilot advance ${i}`,
        periodId: ledgerOptions.periodId,
        status: "REVERSED",
        currency: "JOD",
        postedBy: actorId,
        postedAt: now,
        createdAt: now,
      });

      await ctx.db.patch(forwardEventId, { journalEntryId: forwardJournalId });

      await ctx.db.insert("journalLines", {
        orgId,
        journalEntryId: forwardJournalId,
        lineNumber: 1,
        description: "x".repeat(ledgerOptions.lineDescriptionBytes ?? 0),
        accountId: advancesAccountId,
        debitMinor: 1000,
        creditMinor: 0,
        currency: "JOD",
        scale: 2,
        accountingDate: now,
      });
      if (balancingAccountId) {
        await ctx.db.insert("journalLines", { orgId, journalEntryId: forwardJournalId, lineNumber: 2, accountId: balancingAccountId,
          debitMinor: 0, creditMinor: 1000, currency: "JOD", scale: 2, accountingDate: now,
          description: "x".repeat(ledgerOptions.lineDescriptionBytes ?? 0) });
      }

      // Reversal
      const revEventId = await ctx.db.insert("accountingEvents", {
        orgId,
        eventType: family.eventType,
        sourceType: family.sourceType,
        sourceId: advId,
        eventVersion: 1,
        idempotencyKey: `${tag}-rev-event-${i}`,
        occurredAt: now,
        accountingDate: now,
        currency: "JOD",
        payload: eventPayloadBytes > 0 ? { note: "x".repeat(eventPayloadBytes) } : {},
        status: "POSTED",
        reversalOfEventId: forwardEventId,
        createdBy: actorId,
        createdAt: now,
      });

      const revJournalId = await ctx.db.insert("journalEntries", {
        orgId,
        accountingEventId: revEventId,
        journalNumber: `JE-${tag}-R${i}`,
        accountingDate: now,
        sourceType: family.sourceType,
        sourceId: advId,
        category: "REVERSAL",
        memo: `Pilot reversal ${i}`,
        periodId: ledgerOptions.periodId,
        status: "POSTED",
        currency: "JOD",
        reversalOfJournalEntryId: forwardJournalId,
        postedBy: actorId,
        postedAt: now,
        createdAt: now,
      });

      await ctx.db.patch(revEventId, { journalEntryId: revJournalId });

      await ctx.db.insert("journalLines", {
        orgId,
        journalEntryId: revJournalId,
        lineNumber: 1,
        description: "x".repeat(ledgerOptions.lineDescriptionBytes ?? 0),
        accountId: advancesAccountId,
        debitMinor: 0,
        creditMinor: 1000,
        currency: "JOD",
        scale: 2,
        accountingDate: now,
      });
      if (balancingAccountId) {
        await ctx.db.insert("journalLines", { orgId, journalEntryId: revJournalId, lineNumber: 2, accountId: balancingAccountId,
          debitMinor: 1000, creditMinor: 0, currency: "JOD", scale: 2, accountingDate: now,
          description: "x".repeat(ledgerOptions.lineDescriptionBytes ?? 0) });
      }
    }
  });
  }
}
const SEED_CHUNK = 32;

/** Seeds count journals of one source type that touch no account at all: organization-wide history of another family. */
async function seedUnrelatedJournals(t: Seed["t"], orgId: Seed["orgId"], actorId: Id<"users">, sourceType: string, count: number) {
  await t.run(async (ctx) => {
    const now = Date.now();
    for (let i = 0; i < count; i++) {
      await ctx.db.insert("journalEntries", {
        orgId, journalNumber: `JE-UNREL-${sourceType}-${i}`, accountingDate: now, sourceType, sourceId: `unrelated-${i}`,
        category: "SYSTEM", memo: "Unrelated history", status: "POSTED", currency: "JOD", postedBy: actorId, postedAt: now, createdAt: now,
      });
    }
  });
}
/** Counts the reads one Convex function makes: every take/first/unique/get/collect is one index range, and each
 * returned document is one document scanned. Convex allows 4,096 ranges and 32,000 documents per function
 * (https://docs.convex.dev/production/state/limits). Harness evidence only: convex-test enforces neither limit. */
const makeObserver = () => {
  const reads = { documents: 0, ranges: 0 };
  const observed = <T extends object>(target: T): T =>
    new Proxy(target, {
      get(object, key, receiver) {
        const member: unknown = Reflect.get(object, key, receiver);
        if (typeof member !== "function") return member;
        return (...args: unknown[]) => {
          const value: unknown = Reflect.apply(member, object, args);
          if (["take", "first", "unique", "get", "collect"].includes(String(key))) {
            reads.ranges += 1;
            return Promise.resolve(value).then((result) => {
              reads.documents += Array.isArray(result) ? result.length : 1;
              return result;
            });
          }
          return value !== null && typeof value === "object" ? observed(value) : value;
        };
      },
    });
  return { reads, observed };
};
test("pilot-scale native advance and recovery history with reversals fits within Convex read budget", () => withFrozenScheduler(async () => {
  const seed = await fixture();
  const { t, owner, orgId, employeeId, periodId } = seed;
  const accounts = await owner.query(api.chartOfAccounts.list, { orgId, activeOnly: true });
  const advances = accounts.find((a) => a.systemKey === "EMPLOYEE_ADVANCES");
  const receivable = accounts.find((a) => a.systemKey === "RECEIVABLE_FROM_SUPPLIERS");
  if (!advances || !receivable) throw new Error("Missing system accounts");

  const actor = await t.run(async (ctx) => ctx.db.query("users").first());
  if (!actor) throw new Error("Missing actor");

  // Record a native supplier recovery receipt against the opening recovery
  const recovery = await t.run(async (ctx) =>
    (await ctx.db.query("supplierCostRecoveries").collect()).find((r) => r.origin === "OPENING" && r.openingRowKey === "rec-system")
  );
  if (!recovery) throw new Error("Missing opening recovery");
  await owner.mutation(api.supplierCostRecoveries.recordReceipt, {
    orgId,
    recoveryId: recovery._id,
    amountMinor: 1_000,
    method: "CASH",
    receivedDate: Date.now(),
    idempotencyKey: "pilot-scale-recovery-receipt",
  });
  await settleScheduledOnly(t, orgId);

  // Seed 1,024 pairs of (native advance + reversal) = 2,048 journals on advances
  await seedReversedAdvancePairs(t, orgId, employeeId, advances._id, actor._id, 1024, "pilot");

  // 1. Employee advances reader
  const obsAdv = makeObserver();
  const advResult = await t.run((ctx) =>
    computeEmployeeAdvancesReconciliation({ ...ctx, db: obsAdv.observed(ctx.db) }, orgId, undefined)
  );
  expect(advResult).toMatchObject({ status: "AVAILABLE", isReconciled: true });
  expect(obsAdv.reads.ranges).toBeLessThan(4096);
  expect(obsAdv.reads.documents).toBeLessThan(32000);

  // 2. Supplier recoverables reader
  const obsRec = makeObserver();
  const recResult = await t.run((ctx) =>
    computeSupplierRecoverablesReconciliation({ ...ctx, db: obsRec.observed(ctx.db) }, orgId, undefined)
  );
  expect(recResult).toMatchObject({ status: "AVAILABLE", isReconciled: true });
  expect(obsRec.reads.ranges).toBeLessThan(4096);
  expect(obsRec.reads.documents).toBeLessThan(32000);

  // 3. Combined close checklist
  const obsChecklist = makeObserver();
  const period = await t.run((ctx) => ctx.db.get(periodId));
  const checklistResult = await t.run((ctx) =>
    computeCloseChecklist({ ...ctx, db: obsChecklist.observed(ctx.db) }, orgId, period!)
  );
  expect(checklistResult.employeeAdvancesReconciliation).toMatchObject({ status: "AVAILABLE", isReconciled: true });
  expect(checklistResult.supplierRecoverablesReconciliation).toMatchObject({ status: "AVAILABLE", isReconciled: true });
  expect(obsChecklist.reads.ranges).toBeLessThan(4096);
  expect(obsChecklist.reads.documents).toBeLessThan(32000);
}), 60_000);

// SCRUM-858 R6 (Seat 2 MEDIUM): the three opening-family readers in one checklist transaction used to read the whole
// ledger once each (38,061 documents against 24,674 on main with 1,024 reversed pairs per control; the Convex limit is
// 32,000 per function, https://docs.convex.dev/production/state/limits). Every whole-ledger read starts with one read
// of the organization's accounting periods, so counting those reads counts the whole-ledger reads. Harness evidence only.
const countTableQueries = (table: string) => {
  const counter = { queries: 0 };
  const wrap = <T extends object>(db: T): T =>
    new Proxy(db, {
      get(object, key, receiver) {
        const member: unknown = Reflect.get(object, key, receiver);
        if (key !== "query" || typeof member !== "function") return member;
        return (name: string) => {
          if (name === table) counter.queries += 1;
          return Reflect.apply(member, object, [name]);
        };
      },
    });
  return { counter, wrap };
};

test("the close checklist reads the whole ledger once for the three opening-family readers",() => withFrozenScheduler(async () => {
  const seed = await fixture();
  const { t, owner, orgId, employeeId, periodId } = seed;
  const accounts = await owner.query(api.chartOfAccounts.list, { orgId, activeOnly: true });
  const advances = accounts.find((a) => a.systemKey === "EMPLOYEE_ADVANCES");
  if (!advances) throw new Error("Missing system accounts");
  const actor = await t.run(async (ctx) => ctx.db.query("users").first());
  if (!actor) throw new Error("Missing actor");
  await seedReversedAdvancePairs(t, orgId, employeeId, advances._id, actor._id, 1024, "budget");
  const period = await t.run((ctx) => ctx.db.get(periodId));
  const periodReads = countTableQueries("accountingPeriods");
  const documents = makeObserver();
  const checklist = await t.run((ctx) =>
    computeCloseChecklist({ ...ctx, db: documents.observed(periodReads.wrap(ctx.db)) }, orgId, period!)
  );
  expect(checklist.employeeAdvancesReconciliation).toMatchObject({ status: "AVAILABLE", isReconciled: true });
  // The literal is the checklist's own reads of the periods (measured with the three readers sharing one ledger read).
  // Before the fix it was this plus two: each of the other two opening readers read the whole ledger on its own.
  expect(periodReads.counter.queries).toBe(EXPECTED_PERIOD_READS);
  expect(documents.reads.documents).toBeLessThan(32_000);
  expect(documents.reads.ranges).toBeLessThan(4_096);
}), 120_000);
const EXPECTED_PERIOD_READS = 5;

// R15f: zero suspense is not an open balance when a later verification read is refused.
test("R15f exhausted close headroom reports unverified suspense rather than an open balance", () => withFrozenScheduler(async () => {
  const seed = await cumulativeLimitSeed(160_000, 0);
  const { t, owner, orgId, employeeId, periodId } = seed;
  const accounts = await owner.query(api.chartOfAccounts.list, { orgId, activeOnly: true });
  const advances = accounts.find(row => row.systemKey === "EMPLOYEE_ADVANCES");
  const cash = accounts.find(row => row.systemKey === "CASH_ON_HAND");
  const suspense = accounts.find(row => row.systemKey === "OPENING_SUSPENSE");
  const actor = await t.run(ctx => ctx.db.query("users").first());
  if (!advances || !cash || !suspense || !actor) throw new Error("Missing R15f synthetic accounts");
  expect(await t.run(ctx => ctx.db.query("journalLines").withIndex("by_org_account", q =>
    q.eq("orgId", orgId).eq("accountId", suspense._id)).collect())).toEqual([]);
  const small = await owner.query(api.accountingPeriods.closeChecklist, { orgId, periodId });
  expect(small.warnings).not.toContain(OPENING_SUSPENSE_OPEN_WARNING);
  await seedReversedAdvancePairs(t, orgId, employeeId, advances._id, actor._id, 20, "r15f-close", ADVANCE_FAMILY, cash._id, 0,
    { periodId, lineDescriptionBytes: 240_000 });
  const checklist = await owner.query(api.accountingPeriods.closeChecklist, { orgId, periodId });
  expect(checklist.warnings).not.toContain(OPENING_SUSPENSE_OPEN_WARNING);
  expect(checklist.warnings).toContain("[OPENING_SUSPENSE_UNAVAILABLE] The opening-balance suspense balance could not be verified. Review the opening source and ledger, then re-check.");
  // SCRUM-1057 D5: the manual-journal movement read is refused by the same exhausted headroom; the close says so instead of failing or passing silently.
  expect(checklist.warnings).toContain(MANUAL_JOURNAL_MOVEMENT_OVER_LIMIT_WARNING);
  await owner.mutation(api.accountingPeriods.close, { orgId, periodId, acknowledgedWarnings: checklist.warnings });
  expect((await t.run(ctx => ctx.db.get(periodId)))?.status).toBe("CLOSED");
}), 300_000);

async function retainedHeaderSeed(count = 11) {
  const seed = await fixture(undefined, false, true);
  const parent = await seed.t.run(ctx => ctx.db.query("openingBalanceDrafts").first());
  if (!parent) throw new Error("Missing R15f opening source");
  const { _id: _parentId, _creationTime: _created, ...header } = parent;
  for (let index = 0; index < count; index++) {
    await seed.t.run(async ctx => {
      const journal = await ctx.db.get(parent.journalEntryId!);
      if (!journal) throw new Error("Missing R15f current journal");
      const { _id: _journalId, _creationTime: _journalCreated, ...historical } = journal;
      const deletedJournal = await ctx.db.insert("journalEntries", { ...historical, status: "REVERSED", journalNumber: `R15f-${index}` });
      await ctx.db.delete(deletedJournal);
      await ctx.db.insert("openingBalanceDrafts", { ...header, journalEntryId: deletedJournal, memo: "x".repeat(800_000) });
    });
  }
  await seed.t.run(async ctx => {
    const recovery = await ctx.db.query("supplierCostRecoveries").first();
    if (!recovery) throw new Error("Missing R15f recovery");
    await ctx.db.patch(recovery._id, { amountDueMinor: recovery.amountDueMinor + 1 });
  });
  return seed;
}

test("R15f retained source history refuses without partial results or a generic reader exception", () => withFrozenScheduler(async () => {
  const { owner, orgId } = await retainedHeaderSeed(22);
  const result = await owner.query(api.accountingReports.supplierRecoverablesReconciliation, { orgId });
  expect(result).toMatchObject({ status: "UNAVAILABLE", unavailableReason: "OVER_LIMIT", currencies: [], byCurrency: {},
    isReconciled: false, unexplainedOpeningDifference: null });
}), 300_000);

test("R15f eleven retained headers reuse source proof and preserve the complete one-unit discrepancy", () => withFrozenScheduler(async () => {
  const { owner, orgId } = await retainedHeaderSeed();
  const result = await owner.query(api.accountingReports.supplierRecoverablesReconciliation, { orgId });
  expect(result).toMatchObject({ status: "AVAILABLE", isReconciled: false,
    byCurrency: { JOD: { glBalanceMinor: 70_000, subledgerBalanceMinor: 70_001, discrepancyMinor: -1 } },
    unexplainedOpeningDifference: { currencies: ["JOD"] } });
}), 300_000);

test("R15f retained source history becomes an acknowledgeable checklist unavailable warning", () => withFrozenScheduler(async () => {
  const { owner, orgId, periodId } = await retainedHeaderSeed();
  const checklist = await owner.query(api.accountingPeriods.closeChecklist, { orgId, periodId });
  expect(checklist.supplierRecoverablesReconciliation).toMatchObject({ status: "UNAVAILABLE", unavailableReason: "OVER_LIMIT",
    currencies: [], byCurrency: {}, unexplainedOpeningDifference: null });
  expect(checklist.warnings).toContain(OPENING_RECON_UNAVAILABLE_WARNING_BY_FAMILY.SUPPLIER_RECOVERABLES);
  expect(checklist.warnings).not.toContain(OPENING_DIFFERENCE_WARNING_BY_FAMILY.SUPPLIER_RECOVERABLES);
}), 300_000);

test("R15f checklist refuses truthfully after admission stage %s", () => withFrozenScheduler(async () => {
  const { t, orgId, periodId } = await fixture(undefined, false, true);
  const period = await t.run(ctx => ctx.db.get(periodId));
  if (!period) throw new Error("Missing R15f period");
  let completeAdmissions = 0;
  await t.run(ctx => computeCloseChecklist({ ...ctx, meta: {
    ...ctx.meta,
    getTransactionMetrics: async () => {
      completeAdmissions++;
      return ctx.meta.getTransactionMetrics();
    },
  } }, orgId, period));
  expect(completeAdmissions).toBeGreaterThan(128);
  console.info("R15f exhaustive admission stages", completeAdmissions);
  for (let stage = 0; stage < completeAdmissions; stage++) {
    let admissions = 0;
    let refused = false;
    const checklist = await t.run(ctx => computeCloseChecklist({ ...ctx, meta: {
      ...ctx.meta,
      getTransactionMetrics: async () => {
        const metrics = await ctx.meta.getTransactionMetrics();
        if (admissions++ < stage) return metrics;
        refused = true;
        return { ...metrics, bytesRead: { ...metrics.bytesRead, remaining: 0 } };
      },
    } }, orgId, period));
    expect(refused).toBe(true);
    expect(checklist.canClose).toBe(true);
    expect(checklist.warnings).not.toContain(OPENING_SUSPENSE_OPEN_WARNING);
    if (checklist.supplierPayablesReconciliation.status === "UNAVAILABLE") {
      expect(checklist.supplierPayablesReconciliation).toMatchObject({
        unavailableReason: "OVER_LIMIT", currencies: [], byCurrency: {}, isReconciled: false,
      });
      expect(checklist.warnings).toContain(SUPPLIER_PAYABLES_RECON_OVER_LIMIT_WARNING);
      expect(checklist.warnings).not.toContain(OPENING_DIFFERENCE_WARNING_BY_FAMILY.SUPPLIER_PAYABLES);
    }
    const families = [
      ["EMPLOYEE_ADVANCES", checklist.employeeAdvancesReconciliation],
      ["SUPPLIER_RECOVERABLES", checklist.supplierRecoverablesReconciliation],
      ["PARTNER_CAPITAL", checklist.partnerCapitalReconciliation],
    ] as const;
    for (const [family, result] of families) {
      if (result.status !== "UNAVAILABLE") continue;
      expect(result).toMatchObject({ unavailableReason: "OVER_LIMIT", currencies: [], byCurrency: {}, unexplainedOpeningDifference: null });
      expect(checklist.warnings).toContain(OPENING_RECON_UNAVAILABLE_WARNING_BY_FAMILY[family]);
      expect(checklist.warnings).not.toContain(OPENING_DIFFERENCE_WARNING_BY_FAMILY[family]);
    }
  }
}), 300_000);

// SCRUM-858 R11 (both seats, MEDIUM): sharing the whole-ledger read saved only 16 documents. With 1,024 reversed pairs
// on EACH of the advances and supplier-recoverables controls, each journal balanced against cash, the checklist read
// 38,045 documents in one function against Convex's 32,000 (https://docs.convex.dev/production/state/limits).
// `transactionLimits: true` makes convex-test enforce those ceilings, so this fixture throws without the headroom guard
// and must instead finish, with each opening reader truthfully AVAILABLE or UNAVAILABLE/OVER_LIMIT, never a platform throw.
test("two-control history inside one checklist transaction never exceeds the Convex read limits", () => withFrozenScheduler(async () => {
  const seed = await fixture(undefined, false, true);
  const { t, owner, orgId, employeeId, periodId } = seed;
  const accounts = await owner.query(api.chartOfAccounts.list, { orgId, activeOnly: true });
  const advances = accounts.find((a) => a.systemKey === "EMPLOYEE_ADVANCES");
  const receivable = accounts.find((a) => a.systemKey === "RECEIVABLE_FROM_SUPPLIERS");
  const cash = accounts.find((a) => a.systemKey === "CASH_ON_HAND");
  if (!advances || !receivable || !cash) throw new Error("Missing system accounts");
  const actor = await t.run(async (ctx) => ctx.db.query("users").first());
  if (!actor) throw new Error("Missing actor");
  await seedReversedAdvancePairs(t, orgId, employeeId, advances._id, actor._id, 1024, "two-adv", ADVANCE_FAMILY, cash._id);
  await seedReversedAdvancePairs(t, orgId, employeeId, receivable._id, actor._id, 1024, "two-rec", RECOVERY_FAMILY, cash._id);
  const period = await t.run((ctx) => ctx.db.get(periodId));
  const documents = makeObserver();
  const checklist = await t.run((ctx) =>
    computeCloseChecklist({ ...ctx, db: documents.observed(ctx.db) }, orgId, period!)
  );
  for (const reader of [checklist.employeeAdvancesReconciliation, checklist.supplierRecoverablesReconciliation]) {
    if (reader.status === "UNAVAILABLE") expect(reader.unavailableReason).toBe("OVER_LIMIT");
    else expect(reader.isReconciled).toBe(true);
  }
  expect(documents.reads.documents).toBeLessThan(32_000);
  expect(documents.reads.ranges).toBeLessThan(4_096);
}), 300_000);

// SCRUM-858 round 13 (Seat 2 MEDIUM): admission by an assumed 2 KiB per document is an estimate, not a bound. 300 reversed
// pairs (600 control journals, so the batch strategy) whose events each keep a 40,000-byte payload read about 24 MiB of
// events, and the reader threw Convex's 16 MiB read error (https://docs.convex.dev/production/state/limits) instead of
// answering. The reader must measure the real bytes as it reads and refuse with OVER_LIMIT before the limit is reached.
test("events with large payloads make the provenance reader answer OVER_LIMIT, never a platform read-limit error", () => withFrozenScheduler(async () => {
  const seed = await fixture(undefined, false, true);
  const { t, owner, orgId, employeeId } = seed;
  const accounts = await owner.query(api.chartOfAccounts.list, { orgId, activeOnly: true });
  const advances = accounts.find((a) => a.systemKey === "EMPLOYEE_ADVANCES");
  const cash = accounts.find((a) => a.systemKey === "CASH_ON_HAND");
  if (!advances || !cash) throw new Error("Missing system accounts");
  const actor = await t.run(async (ctx) => ctx.db.query("users").first());
  if (!actor) throw new Error("Missing actor");
  await seedReversedAdvancePairs(t, orgId, employeeId, advances._id, actor._id, 300, "fat", ADVANCE_FAMILY, cash._id, 40_000);
  const result = await t.run((ctx) => computeEmployeeAdvancesReconciliation(ctx, orgId, undefined));
  expect(result).toMatchObject({ status: "UNAVAILABLE", unavailableReason: "OVER_LIMIT" });
}), 300_000);

// SCRUM-858 round 5 (Seat 2 MEDIUM): the provenance scan must keep reading only what it needs. Organization-wide
// history of other families must never make a small control history unavailable, and the scan must stay inside
// an explicit, stated read budget whichever strategy it picks. Observed counts are harness evidence only.
async function cumulativeLimitSeed(descriptionBytes: number, unrelatedJournals: number, historyDebitKey = "CASH_ON_HAND") {
  const seed = await fixture(undefined, false, true);
  const { t, owner, orgId, employeeId, periodId } = seed;
  const accounts = await owner.query(api.chartOfAccounts.list, { orgId, activeOnly: true });
  const recovery = accounts.find((row) => row.systemKey === "RECEIVABLE_FROM_SUPPLIERS");
  const cash = accounts.find((row) => row.systemKey === "CASH_ON_HAND");
  const retained = accounts.find((row) => row.systemKey === "RETAINED_EARNINGS");
  const historyDebit = accounts.find((row) => row.systemKey === historyDebitKey);
  const actor = await t.run((ctx) => ctx.db.query("users").first());
  if (!recovery || !cash || !retained || !historyDebit || !actor) throw new Error("Missing cumulative limit fixture accounts/actor");
  await t.run((ctx) => ctx.db.patch(periodId, { snapshotFastPathEligible: undefined }));
  await seedReversedAdvancePairs(t, orgId, employeeId, recovery._id, actor._id, 20, "cumulative", RECOVERY_FAMILY, cash._id, 0,
    { periodId, lineDescriptionBytes: descriptionBytes });
  for (let from = 0; from < unrelatedJournals; from += SEED_CHUNK) {
    await t.run(async (ctx) => {
      for (let i = from; i < Math.min(unrelatedJournals, from + SEED_CHUNK); i++) {
        const journalEntryId = await ctx.db.insert("journalEntries", {
          orgId, periodId, journalNumber: `JE-CUMULATIVE-${i}`, accountingDate: Date.now(), sourceType: "expenses",
          sourceId: `cumulative-${i}`, category: "SYSTEM", memo: "Synthetic unrelated balanced journal",
          status: "POSTED", currency: "JOD", postedBy: actor._id, postedAt: Date.now(), createdAt: Date.now(),
        });
        await ctx.db.insert("journalLines", { orgId, journalEntryId, lineNumber: 1, accountId: historyDebit._id,
          debitMinor: 1000, creditMinor: 0, currency: "JOD", scale: 2, accountingDate: Date.now() });
        await ctx.db.insert("journalLines", { orgId, journalEntryId, lineNumber: 2, accountId: retained._id,
          debitMinor: 0, creditMinor: 1000, currency: "JOD", scale: 2, accountingDate: Date.now() });
      }
    });
  }
  // Causal control: the cumulative GL read alone fits. The failure needs the preceding provenance work.
  const balances = await t.run((ctx) => getCumulativeBalancesAsOf(ctx, orgId, Date.now()));
  expect(balances.find((row) => row.accountId === recovery._id && row.currency === "JOD"))
    .toMatchObject({ debitMinor: 70_000, creditMinor: 20_000 });
  return seed;
}

function expectCumulativeGlOverLimit(descriptionBytes: number, unrelatedJournals: number) {
  return withFrozenScheduler(async () => {
    const { owner, orgId } = await cumulativeLimitSeed(descriptionBytes, unrelatedJournals);
    const result = await owner.query(api.accountingReports.supplierRecoverablesReconciliation, { orgId });
    expect(result).toMatchObject({ status: "UNAVAILABLE", unavailableReason: "OVER_LIMIT", isReconciled: false,
      currencies: [], byCurrency: {}, unexplainedOpeningDifference: null });
  });
}
test("cumulative GL after provenance returns OVER_LIMIT without a partial balance ('bytes')", () => expectCumulativeGlOverLimit(160_000, 0), 300_000);
test("cumulative GL after provenance returns OVER_LIMIT without a partial balance ('ranges')", () => expectCumulativeGlOverLimit(0, 4_000), 300_000);

test("cumulative GL small-description control preserves complete balances and snapshot close", () => withFrozenScheduler(async () => {
  const { owner, orgId, periodId } = await cumulativeLimitSeed(64, 0);
  const result = await owner.query(api.accountingReports.supplierRecoverablesReconciliation, { orgId });
  expect(result).toMatchObject({ status: "AVAILABLE", isReconciled: true });
  expect(result.byCurrency.JOD).toMatchObject({ glBalanceMinor: 70_000, subledgerBalanceMinor: 70_000, discrepancyMinor: 0 });
  const checklist = await owner.query(api.accountingPeriods.closeChecklist, { orgId, periodId });
  expect(checklist.supplierRecoverablesReconciliation).toMatchObject({ status: "AVAILABLE", isReconciled: true });
  expect(checklist.supplierRecoverablesReconciliation.byCurrency.JOD).toMatchObject({ glBalanceMinor: 70_000, subledgerBalanceMinor: 70_000 });
}), 300_000);

function expectCumulativeSnapshotClose(descriptionBytes: number, unrelatedJournals: number) {
  return withFrozenScheduler(async () => {
    const { owner, orgId, periodId } = await cumulativeLimitSeed(descriptionBytes, unrelatedJournals);
    const checklist = await owner.query(api.accountingPeriods.closeChecklist, { orgId, periodId });
    expect(checklist.supplierRecoverablesReconciliation).toMatchObject({ status: "AVAILABLE", isReconciled: true });
    expect(checklist.supplierRecoverablesReconciliation.byCurrency.JOD).toMatchObject({
      glBalanceMinor: 70_000, subledgerBalanceMinor: 70_000, discrepancyMinor: 0,
    });
  });
}
test("cumulative GL closeChecklist uses elapsed snapshots for retained periods ('bytes')", () => expectCumulativeSnapshotClose(160_000, 0), 300_000);
test("cumulative GL closeChecklist uses elapsed snapshots for retained periods ('ranges')", () => expectCumulativeSnapshotClose(0, 4_000), 300_000);

test("cumulative GL close OVER_LIMIT remains an acknowledgeable warning", () => withFrozenScheduler(async () => {
  const seed = await cumulativeLimitSeed(160_000, 0);
  const { t, owner, orgId, employeeId, periodId } = seed;
  const accounts = await owner.query(api.chartOfAccounts.list, { orgId, activeOnly: true });
  const advances = accounts.find((row) => row.systemKey === "EMPLOYEE_ADVANCES");
  const cash = accounts.find((row) => row.systemKey === "CASH_ON_HAND");
  const actor = await t.run((ctx) => ctx.db.query("users").first());
  if (!advances || !cash || !actor) throw new Error("Missing warning control accounts/actor");
  await seedReversedAdvancePairs(t, orgId, employeeId, advances._id, actor._id, 20, "close-fat", ADVANCE_FAMILY, cash._id, 0,
    { periodId, lineDescriptionBytes: 240_000 });
  const checklist = await owner.query(api.accountingPeriods.closeChecklist, { orgId, periodId });
  expect(checklist.supplierRecoverablesReconciliation).toMatchObject({ status: "UNAVAILABLE", unavailableReason: "OVER_LIMIT",
    isReconciled: false, currencies: [], byCurrency: {} });
  expect(checklist.warnings).toContain(OPENING_RECON_UNAVAILABLE_WARNING_BY_FAMILY.SUPPLIER_RECOVERABLES);
  await expect(owner.mutation(api.accountingPeriods.close, { orgId, periodId })).rejects.toThrow("Review and acknowledge every warning");
  await owner.mutation(api.accountingPeriods.close, { orgId, periodId, acknowledgedWarnings: checklist.warnings });
  expect((await t.run((ctx) => ctx.db.get(periodId)))?.status).toBe("CLOSED");
}), 300_000);

test("checklist control projection preserves large relevant AR history without per-parent range exhaustion", () => withFrozenScheduler(async () => {
  const { owner, orgId, periodId } = await cumulativeLimitSeed(0, 4_000, "ACCOUNTS_RECEIVABLE_CUSTOMERS");
  const checklist = await owner.query(api.accountingPeriods.closeChecklist, { orgId, periodId });
  // All 4,000 journal debits belong to AR. There is no receivable row, so this is a real blocker,
  // not a reason to fabricate a zero or to fail before the owner can review it.
  expect(checklist.arReconciliation.byCurrency.JOD).toMatchObject({
    glArBalanceMinor: 4_000_000, subledgerOutstandingMinor: 0, discrepancyMinor: 4_000_000,
  });
  expect(checklist.canClose).toBe(false);
  expect(checklist.blockers).toContain("AR subledger does not reconcile to the GL for: JOD.");
}), 300_000);

const PROJECTION_STATUSES = ["POSTED", "REVERSED", "DRAFT", "MISSING", "FOREIGN", "SENTINEL", "FUTURE"] as const;
async function seedProjectionJournal(
  ctx: MutationCtx,
  request: { orgId: Id<"organizations">; periodId: Id<"accountingPeriods">; actorId: Id<"users">;
    accountId: Id<"chartOfAccounts">; index: number; status: (typeof PROJECTION_STATUSES)[number] },
) {
  const { orgId, periodId, actorId, accountId, index, status } = request;
  const parentOrgId = status === "FOREIGN"
    ? await ctx.db.insert("organizations", { name: "QA TEST foreign projection", createdAt: Date.now() }) : orgId;
  const journalEntryId = await ctx.db.insert("journalEntries", { orgId: parentOrgId, periodId,
    journalNumber: `JE-PROJECTION-${accountId}-${index}`, accountingDate: Date.now(), sourceType: "expenses",
    sourceId: `projection-${index}`, category: "SYSTEM", memo: "Synthetic projection control",
    status: status === "DRAFT" ? "DRAFT" : "POSTED", currency: "JOD", postedBy: actorId, postedAt: Date.now(), createdAt: Date.now() });
  if (status === "REVERSED") await ctx.db.patch(journalEntryId, { status: "REVERSED" });
  const accountingDate = status === "SENTINEL" ? -1 : Date.now();
  const date = status === "FUTURE" ? Date.now() + 86_400_000 : accountingDate;
  await ctx.db.insert("journalLines", { orgId, journalEntryId, lineNumber: 1, accountId: accountId,
    debitMinor: 1000, creditMinor: 0, currency: "JOD", scale: 2, accountingDate: date,
    reportPosted: status === "POSTED" || status === "REVERSED" || status === "SENTINEL" || status === "FUTURE" });
  if (status === "MISSING") await ctx.db.delete(journalEntryId);
}

test.each([false, true])("checklist control projection preserves posted-line semantics (READY=%s)", (ready) => withFrozenScheduler(async () => {
  const { t, orgId, periodId } = await fixture();
  await t.run(async (ctx) => {
    const actor = await ctx.db.query("users").first();
    const chart = await ctx.db.query("chartOfAccounts").withIndex("by_org", (q) => q.eq("orgId", orgId)).collect();
    const controls = chart.filter((row) => row.systemKey === "ACCOUNTS_RECEIVABLE_CUSTOMERS" || row.systemKey === "VEHICLE_INVENTORY");
    if (!actor || controls.length !== 2) throw new Error("Missing projection fixture accounts/actor");
    for (const account of controls) {
      for (const [index, status] of PROJECTION_STATUSES.entries()) {
        await seedProjectionJournal(ctx, { orgId, periodId, actorId: actor._id, accountId: account._id, index, status });
      }
    }
    if (ready) await ctx.db.insert("journalReportEligibility", { orgId, phase: "READY", cursor: null });
  });
  const cutoff = Date.now();
  const legacy = await t.run((ctx) => computeSubledgerReconciliation(ctx, orgId, cutoff));
  const targeted = await t.run((ctx) => computeSubledgerReconciliation(ctx, orgId, cutoff, true));
  expect(targeted).toEqual(legacy);
  // READY trusts the stored reportPosted bits, including the synthetic foreign parent's posted bit.
  expect(targeted.byCurrency.JOD).toMatchObject({ glArBalanceMinor: ready ? 3000 : 2000 });
  expect(await t.run((ctx) => computeVehicleInventoryReconciliation(ctx, orgId, cutoff, true)))
    .toEqual(await t.run((ctx) => computeVehicleInventoryReconciliation(ctx, orgId, cutoff)));
}), 300_000);

async function provenanceSeed() {
  const seed = await fixture();
  const accounts = await seed.owner.query(api.chartOfAccounts.list, { orgId: seed.orgId, activeOnly: true });
  const advances = accounts.find((a) => a.systemKey === "EMPLOYEE_ADVANCES");
  if (!advances) throw new Error("Missing system accounts");
  const actor = await seed.t.run(async (ctx) => ctx.db.query("users").first());
  if (!actor) throw new Error("Missing actor");
  return { ...seed, advancesId: advances._id, actor };
}

test("unrelated organization-wide expense history never makes the supplier recoverables reader unavailable", () => withFrozenScheduler(async () => {
  const { t, orgId, actor } = await provenanceSeed();
  await seedUnrelatedJournals(t, orgId, actor._id, "expenses", 4001);
  const result = await t.run((ctx) => computeSupplierRecoverablesReconciliation(ctx, orgId, undefined));
  expect(result).toMatchObject({ status: "AVAILABLE", isReconciled: true });
}), 120_000);

test("unrelated organization-wide payroll history never makes the employee advances reader unavailable", () => withFrozenScheduler(async () => {
  const { t, orgId, actor } = await provenanceSeed();
  await seedUnrelatedJournals(t, orgId, actor._id, "payrollItems", 4001);
  const result = await t.run((ctx) => computeEmployeeAdvancesReconciliation(ctx, orgId, undefined));
  expect(result).toMatchObject({ status: "AVAILABLE", isReconciled: true });
}), 120_000);

test("the per-id provenance strategy stays inside its stated range budget", () => withFrozenScheduler(async () => {
  const { t, orgId, employeeId, advancesId, actor } = await provenanceSeed();
  const pairs = Math.floor(PROVENANCE_RANGE_BUDGET / 3 / 2); // 2 journals per pair, 3 ranges per journal at worst
  await seedReversedAdvancePairs(t, orgId, employeeId, advancesId, actor._id, pairs, "perid");
  const obs = makeObserver();
  const result = await t.run((ctx) => computeEmployeeAdvancesReconciliation({ ...ctx, db: obs.observed(ctx.db) }, orgId, undefined));
  expect(result).toMatchObject({ status: "AVAILABLE", isReconciled: true });
  // Provenance ranges <= budget; the rest of the reader (rows, accounts, queued-posting probe, balances) is a handful.
  expect(obs.reads.ranges).toBeLessThanOrEqual(PROVENANCE_RANGE_BUDGET + 25);
}), 120_000);

test("the batch provenance strategy reads at most its stated document budget and then refuses honestly", () => withFrozenScheduler(async () => {
  const { t, orgId, employeeId, advancesId, actor } = await provenanceSeed();
  await seedReversedAdvancePairs(t, orgId, employeeId, advancesId, actor._id, 600, "batch"); // 1,200 control journals: batch strategy
  await seedUnrelatedJournals(t, orgId, actor._id, "payrollItems", PROVENANCE_BATCH_DOC_BUDGET);
  const obs = makeObserver();
  const result = await t.run((ctx) => computeEmployeeAdvancesReconciliation({ ...ctx, db: obs.observed(ctx.db) }, orgId, undefined));
  expect(result).toMatchObject({ status: "UNAVAILABLE", unavailableReason: "OVER_LIMIT" });
  // control lines (1,200) + subledger rows (600) + the batch budget plus the one probe document; never the whole table.
  expect(obs.reads.documents).toBeLessThanOrEqual(1_200 + 600 + PROVENANCE_BATCH_DOC_BUDGET + 1 + 50);
  expect(obs.reads.ranges).toBeLessThan(100);
}), 120_000);

test.each([
  { strategy: "per-id", pairs: 2 },
  { strategy: "batch", pairs: 400 },
])("a net-zero foreign-family journal on the control account still refuses (%o)", ({ pairs }) => withFrozenScheduler(async () => {
  const { t, orgId, employeeId, advancesId, actor } = await provenanceSeed();
  await seedReversedAdvancePairs(t, orgId, employeeId, advancesId, actor._id, pairs, "foreign");
  await t.run(async (ctx) => {
    const now = Date.now();
    const journalEntryId = await ctx.db.insert("journalEntries", {
      orgId, journalNumber: "JE-FOREIGN-1", accountingDate: now, sourceType: "collectionPayments", sourceId: "foreign-1",
      category: "SYSTEM", memo: "Foreign family", status: "REVERSED", currency: "JOD", postedBy: actor._id, postedAt: now, createdAt: now,
    });
    for (const [lineNumber, debitMinor, creditMinor] of [[1, 500, 0], [2, 0, 500]] as const) {
      await ctx.db.insert("journalLines", {
        orgId, journalEntryId, lineNumber, accountId: advancesId, debitMinor, creditMinor, currency: "JOD", scale: 2, accountingDate: now,
      });
    }
  });
  const result = await t.run((ctx) => computeEmployeeAdvancesReconciliation(ctx, orgId, undefined));
  expect(result).toMatchObject({ status: "UNAVAILABLE", unavailableReason: "SOURCE_FAMILY_UNSUPPORTED" });
}), 120_000);
