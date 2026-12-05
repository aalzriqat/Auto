import { TestConvex as ConvexTestInstance } from "convex-test";
import { describe, expect, test, vi } from "vitest";
import { withCommissionMode } from "../test-utils/autoMemberCommission"; import { convexTestWithComponents, recordReconciledZeroCost, registerHandover, registerRateLimiter, legacyFinancingMinor } from "../test-utils/convexTest";
import schema from "./schema";
import { api, internal } from "./_generated/api";
import { Doc, Id } from "./_generated/dataModel";
import { ALL_PERMISSIONS, PERMISSIONS } from "./utils/permissions";
import { FC_RETURN_MESSAGES } from "./utils/fcCheque";
import { allocatePaymentToReceivable } from "./subledger";
import { salesAr } from "../lib/i18n/domains/sales";
import { payForwardBeforeFinalize } from "../test-utils/financedDealFixture";
import { supplierIdInCtx } from "../test-utils/supplierFixture";
import { fromMinorUnits } from "./utils/money";
import { MAX_DEAL_CUSTODY_DECISION_RECORDS, MAX_LIVE_DEAL_FEE_LINES } from "./utils/dealCostLimits";

// SCRUM-802 legacy-cash-lifecycle opt-out: this suite uses a cash completion only as a FIXTURE (it completes a cash sale, then collects or
// cancels it, to test something else), so it runs with the SCRUM-802 pilot containment off. The containment
// itself is pinned with the real switch by convex/scrum802CashSaleContainment.test.ts, and the certification
// files run with it on. The census in convex/scrum802OptOutCensus.test.ts allows only the files listed there.
vi.mock("./utils/saleDebtContainment", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./utils/saleDebtContainment")>()),
  CASH_SALE_FULL_PAYMENT_PILOT_REQUIRED: false,
}));

type TestConvex = ConvexTestInstance<typeof schema>;
const MODULES = import.meta.glob("./**/*.*s");

/**
 * SCRUM-567 - the financier leg of a deal that is PROVABLY financier-less.
 *
 * Invariant: a finalized Unified Deal application carries exactly one of two
 * financier-leg states. NONE ("no finance company pays the dealership") only
 * when the deal is PROVABLY financier-less - a CASH sale whose own row names
 * this application back, with no company and no manual payer on it. In every
 * other case the leg is EXPECTED / UNKNOWN and fails closed. The stored
 * `settlementStatus`, the cockpit stage rail, the overview and the
 * `confirmDisbursement` guard all agree with that state.
 *
 * Every deal below is closed by the REAL `finalizeDeal`; no sale row is seeded.
 * The few rows patched AFTER finalize are the "what if the evidence later
 * disagrees" fixtures, each commented where it is used.
 *
 * Evidence boundary: convex-test only (no OCC, no real runtime, no prod data).
 */
describe("SCRUM-567: the financier leg of a finalized CASH deal", () => {
  interface Seed {
    t: TestConvex;
    orgId: Id<"organizations">;
    userId: Id<"users">;
    customerId: Id<"customers">;
    vehicleId: Id<"vehicles">;
    quoteId: Id<"quotes">;
    asOwner: ReturnType<TestConvex["withIdentity"]>;
  }

  async function seed(tag: string, opts: { sourced?: boolean; commissionMode?: "AUTO_MEMBER" } = {}): Promise<Seed> {
    const t = convexTestWithComponents(schema, MODULES);
    const orgId = await t.run((ctx) => ctx.db.insert("organizations", { name: `CF ${tag}`, createdAt: Date.now() }));
    await t.run((ctx) =>
      ctx.db.insert("subscriptions", { orgId, plan: "professional", status: "active", createdAt: Date.now(), updatedAt: Date.now() })
    );
    const userId = await t.run((ctx) =>
      ctx.db.insert("users", { clerkId: `cf_${tag}`, email: `cf.${tag}@example.com`, name: "CF Owner" })
    );
    const roleId = await t.run((ctx) =>
      ctx.db.insert("roles", { orgId, name: "OWNER", permissions: ALL_PERMISSIONS, isSystemOwnerRole: true })
    );
    await t.run((ctx) => ctx.db.insert("memberships", { orgId, userId, roleId }));
    await t.run((ctx) =>
      ctx.db.insert("orgSettings", withCommissionMode({ orgId, currency: "JOD", currencySymbol: "JD", enabledPaymentTypes: ["CASH", "BANK_TRANSFER"] }, opts.commissionMode))
    );
    const asOwner = t.withIdentity({ subject: `cf_${tag}`, clerkId: `cf_${tag}` });
    // A live chart and an open period, so a posting that WOULD happen is observable.
    await asOwner.mutation(api.chartOfAccounts.initialize, { orgId });
    const fiscalYear = new Date().getUTCFullYear();
    await asOwner.mutation(api.accountingPeriods.create, {
      orgId,
      startDate: Date.UTC(fiscalYear, 0, 1),
      endDate: Date.UTC(fiscalYear, 11, 31, 23, 59, 59, 999),
      fiscalYear,
      periodNumber: 1,
    });
    const period = (await asOwner.query(api.accountingPeriods.list, { orgId }))[0];
    await asOwner.mutation(api.accountingPeriods.open, { orgId, periodId: period._id });

    const customerId = await t.run((ctx) => ctx.db.insert("customers", { orgId, firstName: "CF", lastName: "Customer" }));
    const vehicleId = await t.run(async (ctx) =>
      ctx.db.insert("vehicles", {
        orgId,
        vin: `CFVIN${tag}`,
        make: "Toyota",
        model: "Camry",
        year: 2024,
        mileage: 100,
        color: "White",
        fuelType: "Gasoline",
        transmission: "Automatic",
        sellingPrice: 10_500,
        status: "AVAILABLE",
        ...(opts.sourced
          ? { sourceType: "SOURCED" as const, sourcedFromName: "Amman Importer Co", sourcedSupplierId: await supplierIdInCtx(ctx, orgId, "Amman Importer Co"), sourceCost: 9_500 }
          : { sourceType: "STOCK" as const, purchasePrice: 9_500, landedCostTotal: 100 }),
      })
    );
    const quoteId = await t.run((ctx) =>
      ctx.db.insert("quotes", {
        orgId,
        customerId,
        vehicleId,
        vehiclePrice: 10_500,
        downPayment: 500,
        termMonths: 60,
        status: "ACCEPTED",
        createdBy: userId,
        createdAt: Date.now(),
      })
    );
    return { t, orgId, userId, customerId, vehicleId, quoteId, asOwner };
  }

  /** `NONE`: a mode-less application (no `quoteModeAtSubmission`; the seed quote carries no mode either). */
  type Mode = "CASH" | "NONE" | "MANUAL_FINANCE_COMPANY" | "INTERNAL_INSTALLMENT";

  /**
   * An APPROVED application that has passed every `finalizeDeal` precondition,
   * so the test body calls the real mutation. Same shape the SCRUM-446 suite
   * (`financierLegNotApplicable.test.ts` `readyToFinalize`) uses; that helper is
   * a closure inside its describe and is not importable.
   */
  async function readyToFinalize(s: Seed, opts: { mode?: Mode; manualLetter?: boolean; costCloseout?: boolean } = {}) {
    const mode = opts.mode ?? "CASH";
    const applicationId = await s.t.run((ctx) =>
      ctx.db.insert("financeApplications", {
        orgId: s.orgId,
        quoteId: s.quoteId,
        customerId: s.customerId,
        vehicleId: s.vehicleId,
        salespersonId: s.userId,
        status: "APPROVED",
        ...(mode === "NONE" ? {} : { quoteModeAtSubmission: mode }),
        economicsCurrency: "JOD",
        targetSellingAmountMinor: 12_000_000,
        approvedDealerPurchaseAmountMinor: 11_000_000,
        financeCompanyFundedPortionMinor: 9_350_000,
        dealerContributionMinor: 1_650_000,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    );
    // The approval letter freezes at handover, so it is recorded (by an approver who is not the
    // salesperson) BEFORE the handover patch below.
    if (opts.manualLetter) {
      const roleId = await s.t.run(async (ctx) => (await ctx.db.query("roles").first())!._id);
      const approverUserId = await s.t.run((ctx) =>
        ctx.db.insert("users", { clerkId: `ap_${applicationId}`, email: `ap.${applicationId}@example.com`, name: "CF Approver" })
      );
      await s.t.run((ctx) => ctx.db.insert("memberships", { orgId: s.orgId, userId: approverUserId, roleId }));
      await s.t.withIdentity({ subject: `ap_${applicationId}` }).mutation(api.financingEconomics.recordManualFinanceApproval, {
        orgId: s.orgId,
        applicationId,
        approvedAmountMinor: 12_000_000,
        financierName: "Al-Ameen Islamic Finance",
        dealerSendsMinor: 1_650_000,
      });
    }
    await s.t.run(async (ctx) => {
      const quote = (await ctx.db.get(s.quoteId))!;
      const financed = quote.vehiclePrice - quote.downPayment;
      const snapshot = {
        currency: "JOD", vehiclePrice: quote.vehiclePrice, downPayment: quote.downPayment, termMonths: quote.termMonths,
        executionFees: 0, commission: 0, profitRate: 5, insuranceRate: 0, gracePeriodMonths: 0,
        includesCommissionInDebt: false, totalFinancedAmount: financed, totalContractValue: financed,
        monthlyInstallment: financed / quote.termMonths, totalProfit: 0, takafulAmount: 0,
      };
      await ctx.db.patch(s.quoteId, { totalFinancedAmount: financed, customerQuotePricingSnapshot: snapshot });
      await ctx.db.patch(applicationId, {
        customerQuotePricingSnapshot: snapshot,
        vehicleHandoverAt: Date.now(),
        expectedPaymentMethod: "BANK_TRANSFER",
        expectedPaymentDate: Date.now(),
      });
    });
    if (opts.costCloseout !== false && (mode === "CASH" || mode === "NONE")) {
      await attestNoCosts({ seed: s, applicationId });
    }
    return applicationId;
  }

  /** A manual-finance-company deal that is otherwise finalizable (letter, invoice, zero cost). */
  async function readyManualDeal(s: Seed) {
    const applicationId = await readyToFinalize(s, { mode: "MANUAL_FINANCE_COMPANY", manualLetter: true });
    await s.asOwner.mutation(api.financeDealCosts.recordLegalInvoice, {
      orgId: s.orgId,
      applicationId,
      legalInvoiceAmountMinor: 12_000_000,
      legalInvoiceNumber: `INV-${applicationId}`,
      legalInvoiceDate: Date.now(),
      issuedTo: "FINANCE_COMPANY",
    });
    await s.t.run((ctx) => ctx.db.patch(applicationId, { customerFirstPaymentMinor: 0 }));
    await recordReconciledZeroCost(s.asOwner, api, s.orgId, applicationId);
    return applicationId;
  }

  const finalize = (s: Seed, applicationId: Id<"financeApplications">, idempotencyKey = crypto.randomUUID()) =>
    s.asOwner.mutation(api.applications.finalizeDeal, { orgId: s.orgId, applicationId, idempotencyKey });

  const appOf = (s: Seed, applicationId: Id<"financeApplications">) =>
    s.t.run((ctx) => ctx.db.get(applicationId)) as Promise<Doc<"financeApplications">>;

  /** seed -> readyToFinalize -> real finalizeDeal -> read the application back. */
  async function finalizedCash(tag: string, opts: { mode?: Mode; sourced?: boolean; commissionMode?: "AUTO_MEMBER" } = {}) {
    const s = await seed(tag, { sourced: opts.sourced, commissionMode: opts.commissionMode });
    const applicationId = await readyToFinalize(s, { mode: opts.mode ?? "CASH" });
    await finalize(s, applicationId);
    return { s, applicationId, app: await appOf(s, applicationId) };
  }

  async function cockpitOf(s: Seed, applicationId: Id<"financeApplications">) {
    const view = (await s.asOwner.query(api.applications.dealCockpit, { orgId: s.orgId, applicationId }))!;
    const stage = (key: string) => view.stages.find((st) => st.key === key)!;
    return { view, disbursement: stage("DISBURSEMENT"), settlement: stage("SETTLEMENT"), all: view.stages };
  }

  /** Document counts that a finalize writes; the parity pin compares them to the pre-change run. */
  async function ledgerCounts(s: Seed) {
    return s.t.run(async (ctx) => ({
      journalEntries: (await ctx.db.query("journalEntries").take(1000)).length,
      journalLines: (await ctx.db.query("journalLines").take(1000)).length,
      receivableDocuments: (await ctx.db.query("receivableDocuments").take(1000)).length,
      supplierReceivables: (await ctx.db.query("vehicleSupplierReceivables").take(1000)).length,
      supplierPayables: (await ctx.db.query("vehicleSupplierPayables").take(1000)).length,
      sales: (await ctx.db.query("sales").take(1000)).length,
    }));
  }

  const codeOf = (error: unknown): string | null => {
    const data = (error as { data?: unknown })?.data;
    return typeof data === "object" && data !== null && typeof (data as { code?: unknown }).code === "string"
      ? (data as { code: string }).code
      : null;
  };
  async function refusalCode(promise: Promise<unknown>): Promise<string> {
    try {
      await promise;
    } catch (error) {
      return codeOf(error) ?? `UNCODED: ${String((error as Error)?.message ?? error)}`;
    }
    return "NO_REFUSAL";
  }
  test.each<{ mode: "CASH" | "NONE" }>([{ mode: "CASH" }, { mode: "NONE" }])(
    "SCRUM-455: $mode finalization without cost closeout refuses without writing a sale or ledger entries",
    async ({ mode }) => {
      const s = await seed(`cost_closeout_${mode}`);
      const applicationId = await readyToFinalize(s, { mode, costCloseout: false });
      const before = await ledgerCounts(s);

      const result = await refusalCode(finalize(s, applicationId));
      const app = await appOf(s, applicationId);
      const after = await ledgerCounts(s);

      expect({ reason: result, status: app.status, saleId: app.finalizedSaleId, ledger: after }).toEqual({
        reason: "CASH_CLOSEOUT_REQUIRED",
        status: "APPROVED",
        saleId: undefined,
        ledger: before,
      });
    },
  );

  test("SCRUM-455: a reconciled zero-amount placeholder cannot close a cash deal", async () => {
    const s = await seed("cash_zero_cost_placeholder");
    const applicationId = await readyToFinalize(s, { mode: "CASH", costCloseout: false });
    const args = { orgId: s.orgId, applicationId };
    await recordReconciledZeroCost(s.asOwner, api, s.orgId, applicationId);
    await expect(s.asOwner.query(api.cashDealCloseout.getNoCostCloseout, args)).resolves.toBeNull();
    expect(await refusalCode(finalize(s, applicationId))).toBe("CASH_CLOSEOUT_ZERO_ONLY");
  });

  test("SCRUM-569: a positive dealer cost outside the supported payment types cannot close cash", async () => {
    const s = await seed("unsupported_positive_cash_cost");
    const applicationId = await readyToFinalize(s, { mode: "CASH", costCloseout: false });
    const amountMinor = 14_500;
    const feeId = await s.asOwner.mutation(api.financeDealCosts.recordDealFee, {
      orgId: s.orgId,
      applicationId,
      feeType: "ADMINISTRATIVE_FEE",
      paidBy: "DEALER",
      paidTo: "OTHER",
      accountingTreatment: "SELLING_EXPENSE",
      deductedFromSettlement: false,
      actualAmountMinor: amountMinor,
      expectedCurrency: "JOD",
      idempotencyKey: crypto.randomUUID(),
    });
    await s.asOwner.mutation(api.financeDealCosts.reconcileDealFee, {
      orgId: s.orgId,
      feeId,
      notes: "Confirmed the recorded actual amount.",
      expectedActualAmountMinor: amountMinor,
      expectedActualEvidenceRevision: 0,
    });

    const before = await ledgerCounts(s);
    const readiness = await s.asOwner.query(api.applications.getClosingReadiness, { orgId: s.orgId, applicationId });
    const reason = await refusalCode(finalize(s, applicationId));
    expect({
      readiness: readiness.checks.find((check) => check.key === "COSTS_CLOSABLE")?.status,
      reason,
      ledger: await ledgerCounts(s),
    }).toEqual({ readiness: "BLOCKED", reason: "CASH_COST_PAYMENT_UNVERIFIED", ledger: before });
  });

  test.each([
    { mode: "CASH", paidBy: "CUSTOMER" },
    { mode: "NONE", paidBy: "FINANCE_COMPANY" },
    { mode: "CASH", paidBy: "OTHER" },
  ] as const)("SCRUM-455: $mode with only a $paidBy fee needs independent no-dealer-cost confirmation", async ({ mode, paidBy }) => {
    const s = await seed(`external_fee_${mode}_${paidBy}`);
    const applicationId = await readyToFinalize(s, { mode, costCloseout: false });
    const args = { orgId: s.orgId, applicationId };
    const feeId = await s.asOwner.mutation(api.financeDealCosts.recordDealFee, {
      ...args,
      feeType: "ADMINISTRATIVE_FEE", paidBy, paidTo: "OTHER",
      accountingTreatment: "SELLING_EXPENSE", deductedFromSettlement: false,
      actualAmountMinor: 1, expectedCurrency: "JOD", idempotencyKey: crypto.randomUUID(),
    });
    await s.asOwner.mutation(api.financeDealCosts.reconcileDealFee, {
      orgId: s.orgId, feeId, notes: "Confirmed the third-party amount.",
      expectedActualAmountMinor: 1, expectedActualEvidenceRevision: 0,
    });
    const before = await ledgerCounts(s);
    const readiness = await s.asOwner.query(api.applications.getClosingReadiness, args);
    const refusal = await refusalCode(finalize(s, applicationId));
    expect({
      readiness: readiness.checks.find(check => check.key === "COSTS_CLOSABLE")?.status,
      refusal,
      status: (await appOf(s, applicationId)).status,
      ledger: await ledgerCounts(s),
    }).toEqual({ readiness: "BLOCKED", refusal: "CASH_CLOSEOUT_REQUIRED", status: "APPROVED", ledger: before });
    await expect(s.asOwner.query(api.cashDealCloseout.getNoCostCloseout, args))
      .resolves.toMatchObject({ state: "UNDECLARED", canDeclare: true });
    const expectedVersion = await s.asOwner.mutation(api.cashDealCloseout.declareNoCosts, args);
    const reviewer = await costReviewer({ seed: s, suffix: "external-fee-reviewer", permissions: [PERMISSIONS.APPROVE_REQUESTS, PERMISSIONS.VIEW_FINANCE_APPLICATIONS] });
    await reviewer.actor.mutation(api.cashDealCloseout.confirmNoCosts, { ...args, expectedVersion });
    await finalize(s, applicationId);
    expect((await appOf(s, applicationId)).status).toBe("CLOSED");
  });

  test("SCRUM-455: a paid cash cost still needs finance reconciliation before finalization", async () => {
    const s = await seed("paid_unreconciled");
    const applicationId = await readyToFinalize(s, { mode: "CASH", costCloseout: false });
    const amountMinor = 14_500;
    const feeId = await s.asOwner.mutation(api.financeDealCosts.recordDealFee, {
      orgId: s.orgId,
      applicationId,
      feeType: "LICENSING",
      paidBy: "DEALER",
      paidTo: "GOVERNMENT",
      accountingTreatment: "OWNERSHIP_TRANSFER_EXPENSE",
      deductedFromSettlement: false,
      actualAmountMinor: amountMinor,
      expectedCurrency: "JOD",
      idempotencyKey: crypto.randomUUID(),
    });

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    try {
      await s.asOwner.mutation(api.financeDealCosts.recordDirectFeePayment, {
        orgId: s.orgId,
        feeId,
        method: "CASH",
        paidAt: Date.now(),
        expectedAmountMinor: amountMinor,
        idempotencyKey: crypto.randomUUID(),
      });
      await s.t.finishAllScheduledFunctions(vi.runAllTimers);
    } finally {
      vi.useRealTimers();
    }

    const before = await ledgerCounts(s);
    const readiness = await s.asOwner.query(api.applications.getClosingReadiness, { orgId: s.orgId, applicationId });
    expect(readiness.checks.find((check) => check.key === "HANDOVER_COSTS_PAID")?.status).toBe("READY");
    const reason = await refusalCode(finalize(s, applicationId));
    const after = await ledgerCounts(s);

    expect({ reason, after }).toEqual({ reason: "COSTS_AWAITING_RECONCILIATION", after: before });

    await s.asOwner.mutation(api.financeDealCosts.reconcileDealFee, {
      orgId: s.orgId,
      feeId,
      notes: "Matched the government receipt and posted cash payment.",
      expectedActualAmountMinor: amountMinor,
      expectedActualEvidenceRevision: 0,
    });
    await finalize(s, applicationId);

    const app = await appOf(s, applicationId);
    expect(app.status).toBe("CLOSED");
    expect(await ledgerCounts(s)).toEqual({
      ...before,
      journalEntries: before.journalEntries + 1,
      journalLines: before.journalLines + 4,
      receivableDocuments: 1,
      sales: 1,
    });
  });

  async function costReviewer({ seed: s, suffix, permissions }: {
    seed: Seed;
    suffix: string;
    permissions: string[];
  }) {
    const subject = `cash-cost-reviewer-${suffix}`;
    const userId = await s.t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", { clerkId: subject, email: `${subject}@example.com`, name: subject });
      const roleId = await ctx.db.insert("roles", { orgId: s.orgId, name: suffix, permissions });
      await ctx.db.insert("memberships", { orgId: s.orgId, userId, roleId });
      return userId;
    });
    return { userId, actor: s.t.withIdentity({ subject, clerkId: subject }) };
  }

  async function attestNoCosts({ seed: s, applicationId }: {
    seed: Seed;
    applicationId: Id<"financeApplications">;
  }) {
    const args = { orgId: s.orgId, applicationId };
    const { actor } = await costReviewer({ seed: s, suffix: "request-approver", permissions: [PERMISSIONS.APPROVE_REQUESTS] });
    const expectedVersion = await s.asOwner.mutation(api.cashDealCloseout.declareNoCosts, args);
    await actor.mutation(api.cashDealCloseout.confirmNoCosts, { ...args, expectedVersion });
  }

  test("SCRUM-455: an approval-only member discovers and confirms a pending no-cost deal without general deal access", async () => {
    const s = await seed("cash_closeout_approval_discovery");
    const applicationId = await readyToFinalize(s, { mode: "CASH", costCloseout: false });
    await s.t.run(ctx => ctx.db.patch(applicationId, { dealNumber: 1042, notes: "PRIVATE_DEAL_NOTES" }));
    const expectedVersion = await s.asOwner.mutation(api.cashDealCloseout.declareNoCosts, { orgId: s.orgId, applicationId });
    const reviewer = await costReviewer({ seed: s, suffix: "discovery-approval-only", permissions: [PERMISSIONS.APPROVE_REQUESTS] });
    const args = { orgId: s.orgId, paginationOpts: { numItems: 10, cursor: null } };
    const pending = await reviewer.actor.query(api.cashDealCloseout.listPendingNoCostConfirmations, args);
    expect(pending.page).toEqual([{ applicationId, dealReference: "D-001042", confirmVersion: expectedVersion }]);
    expect(pending.isDone).toBe(true);
    const foreignOrgId = await s.t.run(ctx => ctx.db.insert("organizations", { name: "Foreign closeout tenant", createdAt: Date.now() }));
    await expect(reviewer.actor.query(api.cashDealCloseout.listPendingNoCostConfirmations, {
      ...args, orgId: foreignOrgId,
    })).rejects.toThrow(/not a member/);
    await s.t.run(ctx => ctx.db.patch(applicationId, { orgId: foreignOrgId }));
    expect((await reviewer.actor.query(api.cashDealCloseout.listPendingNoCostConfirmations, args)).page).toEqual([]);
    await s.t.run(ctx => ctx.db.patch(applicationId, { orgId: s.orgId }));
    await expect(reviewer.actor.query(api.applications.dealCockpit, { orgId: s.orgId, applicationId }))
      .rejects.toThrow(/view:sales/);
    await reviewer.actor.mutation(api.cashDealCloseout.confirmNoCosts, {
      orgId: s.orgId, applicationId: pending.page[0].applicationId, expectedVersion: pending.page[0].confirmVersion,
    });
    expect((await reviewer.actor.query(api.cashDealCloseout.listPendingNoCostConfirmations, args)).page).toEqual([]);
  });

  test("SCRUM-455: invalidated over-limit custody does not hide another pending confirmation", async () => {
    const s = await seed("cash_closeout_discovery_custody_limit");
    const crowdedId = await readyToFinalize(s, { mode: "CASH", costCloseout: false });
    const healthyId = await readyToFinalize(s, { mode: "CASH", costCloseout: false });
    const custodian = await costReviewer({ seed: s, suffix: "crowded-holder", permissions: [] });
    const reviewer = await costReviewer({ seed: s, suffix: "crowded-approver", permissions: [PERMISSIONS.APPROVE_REQUESTS] });
    await s.t.run(async ctx => {
      for (let index = 0; index < MAX_DEAL_CUSTODY_DECISION_RECORDS; index++) {
        await ctx.db.insert("financeDealCustody", {
          orgId: s.orgId, applicationId: crowdedId, userId: custodian.userId, currency: "JOD",
          issuedMinor: 0, returnedMinor: 0, reimbursedMinor: 0, status: "RECONCILED",
          createdBy: s.userId, createdAt: Date.now(), updatedAt: Date.now(),
        });
      }
    });
    const crowdedVersion = await s.asOwner.mutation(api.cashDealCloseout.declareNoCosts, { orgId: s.orgId, applicationId: crowdedId });
    const healthyVersion = await s.asOwner.mutation(api.cashDealCloseout.declareNoCosts, { orgId: s.orgId, applicationId: healthyId });
    const args = { orgId: s.orgId, paginationOpts: { numItems: 10, cursor: null } };
    const before = await reviewer.actor.query(api.cashDealCloseout.listPendingNoCostConfirmations, args);
    expect(before.page.map(row => row.applicationId).sort()).toEqual([crowdedId, healthyId].sort());

    await s.asOwner.mutation(api.financeDealCosts.openDealCustody, {
      orgId: s.orgId, applicationId: crowdedId, userId: custodian.userId,
      issuedMinor: 1, method: "CASH", idempotencyKey: crypto.randomUUID(),
    });
    expect((await appOf(s, crowdedId)).cashNoCostCloseout?.invalidated).toBe(true);
    expect(await s.t.run(async ctx => (await ctx.db.query("financeDealCustody")
      .withIndex("by_application", q => q.eq("applicationId", crowdedId)).take(MAX_DEAL_CUSTODY_DECISION_RECORDS + 2)).length))
      .toBe(MAX_DEAL_CUSTODY_DECISION_RECORDS + 1);
    const after = await reviewer.actor.query(api.cashDealCloseout.listPendingNoCostConfirmations, args);
    expect(after.page).toEqual([{
      applicationId: healthyId, dealReference: `#${String(healthyId).slice(-4)}`, confirmVersion: healthyVersion,
    }]);
    await reviewer.actor.mutation(api.cashDealCloseout.confirmNoCosts, {
      orgId: s.orgId, applicationId: healthyId, expectedVersion: healthyVersion,
    });
    await expect(reviewer.actor.mutation(api.cashDealCloseout.confirmNoCosts, {
      orgId: s.orgId, applicationId: crowdedId, expectedVersion: crowdedVersion,
    })).rejects.toThrow(/more than 100 custody records/);
  });

  test.each([
    { kind: "custody", state: "INVALIDATED" }, { kind: "custody", state: "PENDING" },
    { kind: "custody", state: "CONFIRMED" }, { kind: "custody", state: "DECLARER_MISMATCH" },
    { kind: "fees", state: "INVALIDATED" }, { kind: "fees", state: "PENDING" },
    { kind: "fees", state: "CONFIRMED" }, { kind: "fees", state: "DECLARER_MISMATCH" },
  ] as const)("SCRUM-455: $kind history past its bound with $state declaration never becomes false approval evidence", async ({ kind, state }) => {
    const s = await seed(`cash_closeout_legacy_${kind}_${state}`);
    const crowdedId = await readyToFinalize(s, { mode: "CASH", costCloseout: false });
    const healthyId = await readyToFinalize(s, { mode: "CASH", costCloseout: false });
    await s.asOwner.mutation(api.cashDealCloseout.declareNoCosts, { orgId: s.orgId, applicationId: crowdedId });
    const healthyVersion = await s.asOwner.mutation(api.cashDealCloseout.declareNoCosts, { orgId: s.orgId, applicationId: healthyId });
    const reviewer = await costReviewer({ seed: s, suffix: `legacy-${kind}-approver`, permissions: [PERMISSIONS.APPROVE_REQUESTS] });
    // Raw legacy/corrupt history is intentional. Supported writes invalidate the
    // declaration; a still-pending unreadable row must remain an unavailable read.
    const seededDeclaration = await s.t.run(async ctx => {
      const declaration = (await ctx.db.get(crowdedId))?.cashNoCostCloseout;
      if (!declaration) throw new Error("Missing legacy declaration fixture");
      const limit = kind === "custody" ? MAX_DEAL_CUSTODY_DECISION_RECORDS : MAX_LIVE_DEAL_FEE_LINES;
      for (let index = 0; index <= limit; index++) {
        if (kind === "custody") {
          await ctx.db.insert("financeDealCustody", {
            orgId: s.orgId, applicationId: crowdedId, userId: s.userId, currency: "JOD",
            issuedMinor: 0, returnedMinor: 0, reimbursedMinor: 0, status: "RECONCILED",
            createdBy: s.userId, createdAt: Date.now(), updatedAt: Date.now(),
          });
        } else {
          await ctx.db.insert("financeDealFees", {
            orgId: s.orgId, applicationId: crowdedId, feeType: "LICENSING", currency: "JOD",
            paidBy: "DEALER", paidTo: "GOVERNMENT", accountingTreatment: "OWNERSHIP_TRANSFER_EXPENSE",
            includedInQuotation: false, deductedFromSettlement: false, refundable: false, source: "MANUAL",
            createdBy: s.userId, createdAt: Date.now(), updatedAt: Date.now(),
          });
        }
      }
      // The harness runs write triggers too. Explicitly seed the requested
      // legacy state after them; this is not a claim about a supported writer.
      const next = {
        ...declaration,
        ...(state === "INVALIDATED" ? { invalidated: true as const } : {}),
        ...(state === "CONFIRMED" ? { confirmation: { by: reviewer.userId, at: Date.now() } } : {}),
        ...(state === "DECLARER_MISMATCH" ? { declaredBy: reviewer.userId } : {}),
      };
      await ctx.db.patch(crowdedId, { cashNoCostCloseout: next });
      return next;
    });
    expect((await appOf(s, crowdedId)).cashNoCostCloseout).toEqual(seededDeclaration);
    const pending = reviewer.actor.query(api.cashDealCloseout.listPendingNoCostConfirmations, {
      orgId: s.orgId, paginationOpts: { numItems: 10, cursor: null },
    });
    if (state !== "PENDING") {
      expect((await pending).page).toEqual([{
        applicationId: healthyId, dealReference: `#${String(healthyId).slice(-4)}`, confirmVersion: healthyVersion,
      }]);
    } else {
      await expect(pending).rejects.toThrow(kind === "custody" ? /more than 100 custody records/ : /more than 500 live cost lines/);
    }
  });

  test("SCRUM-455: discovery preserves an empty page cursor and enforces approval membership", async () => {
    const s = await seed("cash_closeout_discovery_pages");
    const applicationId = await readyToFinalize(s, { mode: "CASH", costCloseout: false });
    const expectedVersion = await s.asOwner.mutation(api.cashDealCloseout.declareNoCosts, { orgId: s.orgId, applicationId });
    await readyToFinalize(s, { mode: "CASH", costCloseout: false });
    const reviewer = await costReviewer({ seed: s, suffix: "paginated-approver", permissions: [PERMISSIONS.APPROVE_REQUESTS] });
    const observer = await costReviewer({ seed: s, suffix: "paginated-observer", permissions: [PERMISSIONS.VIEW_FINANCE_APPLICATIONS] });
    const args = { orgId: s.orgId, paginationOpts: { numItems: 1, cursor: null } };
    const first = await reviewer.actor.query(api.cashDealCloseout.listPendingNoCostConfirmations, args);
    expect(first.page).toEqual([]);
    expect(first.isDone).toBe(false);
    const second = await reviewer.actor.query(api.cashDealCloseout.listPendingNoCostConfirmations, {
      ...args, paginationOpts: { numItems: 1, cursor: first.continueCursor },
    });
    expect(second.page).toEqual([{
      applicationId, dealReference: `#${String(applicationId).slice(-4)}`, confirmVersion: expectedVersion,
    }]);
    expect(second.isDone).toBe(true);
    await expect(observer.actor.query(api.cashDealCloseout.listPendingNoCostConfirmations, args))
      .rejects.toThrow(/approve:requests/);
    await s.t.run(async ctx => {
      const membership = await ctx.db.query("memberships")
        .withIndex("by_org_user", q => q.eq("orgId", s.orgId).eq("userId", reviewer.userId)).unique();
      if (!membership) throw new Error("Missing approval fixture membership");
      await ctx.db.patch(membership.roleId, { permissions: [] });
    });
    await expect(reviewer.actor.query(api.cashDealCloseout.listPendingNoCostConfirmations, args))
      .rejects.toThrow(/approve:requests/);
  });

  test("SCRUM-455: discovery excludes the salesperson and planned custodian", async () => {
    const s = await seed("cash_closeout_discovery_exclusions");
    const applicationId = await readyToFinalize(s, { mode: "CASH", costCloseout: false });
    const expectedVersion = await s.asOwner.mutation(api.cashDealCloseout.declareNoCosts, { orgId: s.orgId, applicationId });
    const reviewer = await costReviewer({ seed: s, suffix: "discovery-custodian", permissions: [PERMISSIONS.APPROVE_REQUESTS] });
    const args = { orgId: s.orgId, paginationOpts: { numItems: 10, cursor: null } };
    expect((await s.asOwner.query(api.cashDealCloseout.listPendingNoCostConfirmations, args)).page).toEqual([]);
    await s.asOwner.mutation(api.financeDealCosts.planCustodyHandler, { orgId: s.orgId, applicationId, userId: reviewer.userId });
    const currentVersion = await s.asOwner.mutation(api.cashDealCloseout.declareNoCosts, { orgId: s.orgId, applicationId });
    expect(currentVersion).toBe(expectedVersion + 1);
    expect((await reviewer.actor.query(api.cashDealCloseout.listPendingNoCostConfirmations, args)).page).toEqual([]);
    await expect(reviewer.actor.mutation(api.cashDealCloseout.confirmNoCosts, {
      orgId: s.orgId, applicationId, expectedVersion: currentVersion,
    })).rejects.toThrow(/independent approver/);
  });

  test("SCRUM-455: a live impersonation grant does not expose pending confirmations", async () => {
    const s = await seed("cash_closeout_discovery_impersonation");
    const applicationId = await readyToFinalize(s, { mode: "CASH", costCloseout: false });
    const expectedVersion = await s.asOwner.mutation(api.cashDealCloseout.declareNoCosts, { orgId: s.orgId, applicationId });
    const reviewer = await costReviewer({ seed: s, suffix: "impersonated-approver", permissions: [PERMISSIONS.APPROVE_REQUESTS] });
    await s.t.run(async ctx => {
      const membership = await ctx.db.query("memberships")
        .withIndex("by_org_user", q => q.eq("orgId", s.orgId).eq("userId", reviewer.userId)).unique();
      if (!membership) throw new Error("Missing approval fixture membership");
      const grantId = await ctx.db.insert("impersonationGrants", {
        actorUserId: reviewer.userId, targetUserId: s.userId, orgId: s.orgId, membershipId: membership._id,
        reason: "Closeout authority regression", grantedAt: Date.now(), expiresAt: Date.now() + 60_000,
      });
      await ctx.db.patch(membership._id, { impersonationGrantId: grantId });
    });
    expect(await reviewer.actor.query(api.cashDealCloseout.listPendingNoCostConfirmations, {
      orgId: s.orgId, paginationOpts: { numItems: 10, cursor: null },
    })).toEqual({ page: [], isDone: true, continueCursor: "" });
    await expect(reviewer.actor.mutation(api.cashDealCloseout.confirmNoCosts, {
      orgId: s.orgId, applicationId, expectedVersion,
    })).rejects.toThrow(/independent approver/);
    expect((await appOf(s, applicationId)).cashNoCostCloseout?.confirmation).toBeUndefined();
  });

  test("SCRUM-455: closeout capability follows the existing action permissions", async () => {
    const s = await seed("cash_closeout_action_permissions");
    const applicationId = await readyToFinalize(s, { mode: "CASH", costCloseout: false });
    const args = { orgId: s.orgId, applicationId };
    const salesperson = await costReviewer({ seed: s, suffix: "sales-only", permissions: [PERMISSIONS.CREATE_FINANCE_APPLICATION] });
    const reviewer = await costReviewer({ seed: s, suffix: "approval-only", permissions: [PERMISSIONS.APPROVE_REQUESTS] });
    const observer = await costReviewer({ seed: s, suffix: "view-only", permissions: [PERMISSIONS.VIEW_FINANCE_APPLICATIONS] });
    await s.t.run(ctx => ctx.db.patch(applicationId, { salespersonId: salesperson.userId }));

    const capability = (actor: Seed["asOwner"]) => actor.query(api.cashDealCloseout.getNoCostCloseout, args);
    await expect(capability(observer.actor)).resolves.toBeNull();
    await expect(capability(salesperson.actor)).resolves.toEqual({ state: "UNDECLARED", canDeclare: true });
    await expect(capability(reviewer.actor)).resolves.toEqual({ state: "UNDECLARED", canDeclare: false });
    const expectedVersion = await salesperson.actor.mutation(api.cashDealCloseout.declareNoCosts, args);
    await expect(capability(salesperson.actor)).resolves.toEqual({ state: "AWAITING_APPROVAL", canDeclare: false });
    await expect(capability(reviewer.actor)).resolves.toEqual({
      state: "AWAITING_APPROVAL",
      canDeclare: false,
      confirmVersion: expectedVersion,
    });
    await expect(reviewer.actor.query(api.applications.dealCockpit, args)).rejects.toThrow(/view:sales/);
    await expect(reviewer.actor.mutation(api.cashDealCloseout.confirmNoCosts, { ...args, expectedVersion }))
      .resolves.toBe(expectedVersion);
  });

  test("SCRUM-455: the closeout honors effective Owner permissions", async () => {
    const s = await seed("cash_closeout_legacy_owner");
    const applicationId = await readyToFinalize(s, { mode: "CASH", costCloseout: false });
    const args = { orgId: s.orgId, applicationId };
    const secondOwner = await costReviewer({ seed: s, suffix: "old-owner-role", permissions: [] });
    await s.t.run(async ctx => {
      const first = await ctx.db.query("memberships")
        .withIndex("by_org_user", q => q.eq("orgId", s.orgId).eq("userId", s.userId)).unique();
      const second = await ctx.db.query("memberships")
        .withIndex("by_org_user", q => q.eq("orgId", s.orgId).eq("userId", secondOwner.userId)).unique();
      if (!first || !second) throw new Error("Missing closeout membership fixtures");
      await ctx.db.patch(first.roleId, { permissions: [] });
      await ctx.db.patch(second.roleId, { isSystemOwnerRole: true });
    });

    await expect(s.asOwner.query(api.memberships.getMyMembership, { orgId: s.orgId }))
      .resolves.toMatchObject({ permissions: expect.arrayContaining([PERMISSIONS.CREATE_FINANCE_APPLICATION]) });
    await expect(s.asOwner.query(api.cashDealCloseout.getNoCostCloseout, args))
      .resolves.toMatchObject({ canDeclare: true });
    const expectedVersion = await s.asOwner.mutation(api.cashDealCloseout.declareNoCosts, args);
    // SCRUM-968 (owner ruling c26609): the system OWNER may confirm his own cash closeout (see scrum968OwnerSelfApproval.test.ts),
    // so this test no longer asserts a refusal here; it still proves a second owner confirms from effective permissions.
    await expect(secondOwner.actor.query(api.memberships.getMyMembership, { orgId: s.orgId }))
      .resolves.toMatchObject({ permissions: expect.arrayContaining([PERMISSIONS.APPROVE_REQUESTS]) });
    await expect(secondOwner.actor.query(api.cashDealCloseout.getNoCostCloseout, args))
      .resolves.toMatchObject({ confirmVersion: expectedVersion });
    await expect(secondOwner.actor.mutation(api.cashDealCloseout.confirmNoCosts, { ...args, expectedVersion }))
      .resolves.toBe(expectedVersion);
  });

  test("SCRUM-455: only a current independent request approval can confirm a cash cost declaration", async () => {
    const s = await seed("cash_declaration");
    const applicationId = await readyToFinalize(s, { mode: "CASH", costCloseout: false });
    const args = { orgId: s.orgId, applicationId };
    const view = PERMISSIONS.VIEW_FINANCE_APPLICATIONS;
    const custodian = await costReviewer({ seed: s, suffix: "custodian", permissions: [view, PERMISSIONS.APPROVE_REQUESTS] });
    const salesPeer = await costReviewer({ seed: s, suffix: "sales-peer", permissions: [view, PERMISSIONS.CREATE_FINANCE_APPLICATION] });
    const reviewer = await costReviewer({ seed: s, suffix: "reviewer", permissions: [view, PERMISSIONS.APPROVE_REQUESTS] });
    await s.asOwner.mutation(api.financeDealCosts.planCustodyHandler, { ...args, userId: custodian.userId });

    await expect(salesPeer.actor.mutation(api.cashDealCloseout.declareNoCosts, args)).rejects.toThrow(/deal's salesperson/);
    const first = await s.asOwner.mutation(api.cashDealCloseout.declareNoCosts, args);
    expect(await refusalCode(finalize(s, applicationId))).toBe("CASH_CLOSEOUT_REQUIRED");
    const confirmArgs = { ...args, expectedVersion: first };
    const stateOf = (actor: Seed["asOwner"]) => actor.query(api.cashDealCloseout.getNoCostCloseout, args);
    await expect(stateOf(custodian.actor)).resolves.toBeNull();
    await expect(stateOf(salesPeer.actor)).resolves.toBeNull();
    await expect(stateOf(reviewer.actor)).resolves.toEqual({
      state: "AWAITING_APPROVAL",
      canDeclare: false,
      confirmVersion: first,
    });
    // The system OWNER's own confirmation of a cash closeout is allowed since SCRUM-968 c26609 (scrum968OwnerSelfApproval.test.ts).
    await expect(custodian.actor.mutation(api.cashDealCloseout.confirmNoCosts, confirmArgs)).rejects.toThrow(/independent approver/);
    await expect(salesPeer.actor.mutation(api.cashDealCloseout.confirmNoCosts, confirmArgs)).rejects.toThrow(/approve:requests/);
    await expect(reviewer.actor.mutation(api.cashDealCloseout.confirmNoCosts, confirmArgs)).resolves.toBe(first);
    await expect(reviewer.actor.mutation(api.cashDealCloseout.confirmNoCosts, confirmArgs)).resolves.toBe(first);
    const projection = await s.asOwner.query(api.applications.get, args);
    expect(projection?.cashNoCostCloseout).toBeUndefined();

    const feeId = await s.asOwner.mutation(api.financeDealCosts.recordDealFee, {
      ...args,
      feeType: "OTHER_CLOSING_EXPENSE",
      paidBy: "DEALER",
      paidTo: "OTHER",
      accountingTreatment: "SELLING_EXPENSE",
      deductedFromSettlement: false,
      actualAmountMinor: 0,
      expectedCurrency: "JOD",
      idempotencyKey: crypto.randomUUID(),
    });
    await s.asOwner.mutation(api.financeDealCosts.voidDealFee, { orgId: s.orgId, feeId, reason: "Entered by mistake" });

    expect(await refusalCode(finalize(s, applicationId))).toBe("CASH_CLOSEOUT_REQUIRED");
    const second = await s.asOwner.mutation(api.cashDealCloseout.declareNoCosts, args);
    expect(second).toBe(first + 1);
    await expect(reviewer.actor.mutation(api.cashDealCloseout.confirmNoCosts, confirmArgs)).rejects.toThrow(/missing or changed/);
    await reviewer.actor.mutation(api.cashDealCloseout.confirmNoCosts, { ...args, expectedVersion: second });
    await finalize(s, applicationId);
    expect((await appOf(s, applicationId)).status).toBe("CLOSED");
    expect((await ledgerCounts(s)).sales).toBe(1);
  });

  test("SCRUM-455: a changed custody plan invalidates an independent confirmation", async () => {
    const s = await seed("changed_custody_plan");
    const applicationId = await readyToFinalize(s, { mode: "CASH" });
    const args = { orgId: s.orgId, applicationId };
    const custodian = await costReviewer({ seed: s, suffix: "planned-custodian", permissions: [PERMISSIONS.APPROVE_REQUESTS] });
    const previous = (await appOf(s, applicationId)).cashNoCostCloseout;
    expect(previous?.confirmation).toBeDefined();

    await s.asOwner.mutation(api.financeDealCosts.planCustodyHandler, { ...args, userId: custodian.userId });
    const app = await appOf(s, applicationId);
    expect(app.plannedCustody?.userId).toBe(custodian.userId);
    expect(app.cashNoCostCloseout).toEqual({ ...previous, invalidated: true });
    expect(await refusalCode(finalize(s, applicationId))).toBe("CASH_CLOSEOUT_REQUIRED");
  });

  test("SCRUM-455: issuing custody invalidates no-cost confirmation and excludes the actual custodian", async () => {
    const s = await seed("actual_custodian_closeout");
    const applicationId = await readyToFinalize(s, { mode: "CASH" });
    const args = { orgId: s.orgId, applicationId };
    const custodian = await costReviewer({ seed: s, suffix: "actual-custodian", permissions: [PERMISSIONS.APPROVE_REQUESTS] });
    const confirmed = (await appOf(s, applicationId)).cashNoCostCloseout;
    expect(confirmed?.confirmation).toBeDefined();

    const custodyId = await s.asOwner.mutation(api.financeDealCosts.openDealCustody, {
      ...args,
      userId: custodian.userId,
      issuedMinor: 14_500,
      method: "CASH",
      idempotencyKey: crypto.randomUUID(),
    });
    expect((await appOf(s, applicationId)).cashNoCostCloseout?.invalidated).toBe(true);
    const expectedVersion = await s.asOwner.mutation(api.cashDealCloseout.declareNoCosts, args);
    await expect(custodian.actor.mutation(api.cashDealCloseout.confirmNoCosts, { ...args, expectedVersion }))
      .rejects.toThrow(/independent approver/);

    const reviewer = await costReviewer({ seed: s, suffix: "independent-custody-reviewer", permissions: [PERMISSIONS.APPROVE_REQUESTS] });
    await reviewer.actor.mutation(api.cashDealCloseout.confirmNoCosts, { ...args, expectedVersion });
    await s.asOwner.mutation(api.financeDealCosts.recordCustodyMovement, {
      orgId: s.orgId, custodyId, kind: "RETURNED", method: "CASH", amountMinor: 14_500,
      idempotencyKey: crypto.randomUUID(),
    });
    expect((await appOf(s, applicationId)).cashNoCostCloseout)
      .toMatchObject({ version: expectedVersion, invalidated: true });
  });

  const confirm = (s: Seed, applicationId: Id<"financeApplications">) =>
    s.asOwner.mutation(api.applications.confirmDisbursement, {
      orgId: s.orgId,
      applicationId,
      disbursedAmountMinor: 1_000,
      idempotencyKey: crypto.randomUUID(),
    });

  // ── (a) / (b) the proven-financier-less population ─────────────────────────
  describe.each<{ name: string; mode: Mode }>([
    { name: "a CASH-mode application", mode: "CASH" },
    { name: "a mode-less application (posted CASH)", mode: "NONE" },
  ])("$name, finalized through the real finalizeDeal", ({ mode }) => {
    test("stores NOT_APPLICABLE, the cockpit shows no financier leg, and the rail agrees", async () => {
      const s = await seed(`a_${mode}`);
      const applicationId = await readyToFinalize(s, { mode });
      await finalize(s, applicationId);

      const app = await appOf(s, applicationId);
      expect(app.status).toBe("CLOSED");
      const sale = (await s.t.run((ctx) => ctx.db.get(app.finalizedSaleId!)))!;
      expect(sale.financingType).toBe("CASH");
      expect(sale.applicationId).toBe(applicationId);

      // The raw field every get / list reader sees.
      expect(app.settlementStatus).toBe("NOT_APPLICABLE");
      const viaGet = await s.asOwner.query(api.applications.get, { orgId: s.orgId, applicationId });
      expect(viaGet?.settlementStatus).toBe("NOT_APPLICABLE");
      const listed = await s.asOwner.query(api.applications.list, {
        orgId: s.orgId,
        paginationOpts: { numItems: 20, cursor: null },
      });
      expect(listed.page.find((r) => r._id === applicationId)?.settlementStatus).toBe("NOT_APPLICABLE");

      // The cockpit: disbursement is not applicable and none of its cheque flags is offered.
      const { view, disbursement, settlement, all } = await cockpitOf(s, applicationId);
      expect(disbursement.state).toBe("NOT_APPLICABLE");
      expect(disbursement.blocker).toBeUndefined();
      expect(all.some((st) => st.state === "BLOCKED" && st.blocker === "AwaitingDisbursement")).toBe(false);
      expect(view.chequeFaceUnrecorded).toBe(false);
      expect(view.expectedPaymentReRegistrable).toBe(false);
      expect(view.chequeNeedsCorrection).toBe(false);
      expect(view.unattestedChequeId).toBeNull();
      // Stock vehicle: no financier and no supplier is owed, but the CUSTOMER still owes the
      // dealership the whole price on the sale's canonical invoice (AF-567-1). NONE on the
      // financier leg is not "settled"; the SETTLEMENT stage stays open until that invoice is paid.
      expect(settlement.state).not.toBe("COMPLETE");

      // The overview reads the same cockpit stage for "money settled", so it cannot call this
      // deal fully settled either. It is asserted to load; its profit classification also
      // depends on `expensesFullyReconciled` (dealOverview.ts), a separate half.
      const overview = await s.asOwner.query(api.dealOverview.financedDealOverview, { orgId: s.orgId, applicationId });
      expect(overview).not.toBeNull();
    });

    test("confirmDisbursement refuses with the coded NONE refusal and changes nothing", async () => {
      const { s, applicationId, app: before } = await finalizedCash(`ai_${mode}`, { mode });
      expect(await refusalCode(confirm(s, applicationId))).toBe("FINANCE_CONFIRM_NO_FINANCIER_PAYS");
      expect(await appOf(s, applicationId)).toEqual(before);
    });
  });

  // Parity pin, NOT a failing-first test: it passes before and after. The counts were taken from the
  // unmodified code, so any journal / receivable this change adds (or removes) fails here.
  test("ledger parity: finalizing a CASH deal writes exactly the documents it wrote before this change", async () => {
    const { s } = await finalizedCash("parity");
    expect(await ledgerCounts(s)).toEqual({
      journalEntries: 1,
      journalLines: 4,
      receivableDocuments: 1,
      supplierReceivables: 0,
      supplierPayables: 0,
      sales: 1,
    });
  });

  // ── (c) / (d) a financier exists: stays EXPECTED ───────────────────────────
  test("(c) a configured finance company deal stays EXPECTED", async () => {
    // The REAL configured chain (same steps as financeDisbursementChequeReturn.test.ts
    // `finalizedChequeDeal`): quote -> application -> approval -> handover -> expected payment -> finalize.
    const s = await seed("c_company");
    const G = 12_500_000;
    await s.t.run((ctx) => ctx.db.patch(s.vehicleId, { sellingPrice: G / 1000 }));
    const roleId = await s.t.run(async (ctx) => (await ctx.db.query("roles").first())!._id);
    const approverId = await s.t.run((ctx) =>
      ctx.db.insert("users", { clerkId: "cf_c_appr", email: "cf.c.appr@example.com", name: "CF Approver C" })
    );
    await s.t.run((ctx) => ctx.db.insert("memberships", { orgId: s.orgId, userId: approverId, roleId }));
    const asApprover = s.t.withIdentity({ subject: "cf_c_appr", clerkId: "cf_c_appr" });
    const statusId = await s.t.run((ctx) =>
      ctx.db.insert("orgCustomerStatuses", { orgId: s.orgId, label: "Eligible", isActive: true, order: 1 })
    );
    const companyId = await s.t.run((ctx) =>
      ctx.db.insert("financeCompanies", {
        orgId: s.orgId, name: "Jordan Auto Finance", profitRate: 5, maxTermMonths: 60,
        gracePeriodMonths: 0, isActive: true, defaultLtvPercent: 100, adminFees: 0,
      })
    );
    const quoteId = await s.asOwner.mutation(api.quotes.saveQuote, {
      orgId: s.orgId, customerId: s.customerId, vehicleId: s.vehicleId,
      vehiclePrice: G / 1000, downPayment: 0, termMonths: 48,
      mode: "CONFIGURED_FINANCE_COMPANY", companyId,
      customerEligibilityStatusIds: [statusId], totalFinancedAmount: G / 1000,
    });
    const applicationId = await s.asOwner.mutation(api.applications.createFromQuote, { orgId: s.orgId, quoteId });
    await s.asOwner.mutation(api.applications.updateStatus, { orgId: s.orgId, applicationId, status: "UNDER_REVIEW" });
    await asApprover.mutation(api.applications.updateStatus, { orgId: s.orgId, applicationId, status: "APPROVED" });
    await s.asOwner.mutation(api.financingEconomics.recordSubmittedQuotation, {
      orgId: s.orgId, applicationId, submittedQuotationMinor: G, source: "MANUAL_ENTRY",
    });
    await asApprover.mutation(api.financingEconomics.approveDealerPurchaseAmount, {
      orgId: s.orgId, applicationId, approvedAmountMinor: G, approvedFinancingAmountMinor: legacyFinancingMinor(G, 100), basis: "MANUAL", notes: "Approved at the quotation.",
    });
    await registerHandover(s.asOwner, api, s.orgId, applicationId);
    await s.asOwner.mutation(api.applications.registerExpectedPayment, {
      orgId: s.orgId, applicationId, method: "CHEQUE", expectedDate: Date.now(),
      chequeDetails: { bank: "Arab Bank", chequeNumber: "CHQ-567-1" }, faceAmount: String(G / 1000),
    });
    await s.asOwner.mutation(api.financeDealCosts.recordLegalInvoice, {
      orgId: s.orgId, applicationId, legalInvoiceAmountMinor: G, legalInvoiceNumber: `INV-${applicationId}`,
      legalInvoiceDate: Date.now(), issuedTo: "FINANCE_COMPANY",
    });
    await recordReconciledZeroCost(s.asOwner, api, s.orgId, applicationId);
    await finalize(s, applicationId);
    const app = await appOf(s, applicationId);
    expect(app.companyId).toBeDefined();
    expect(app.settlementStatus).toBe("EXPECTED");
    const { disbursement, settlement } = await cockpitOf(s, applicationId);
    expect(disbursement.state).not.toBe("NOT_APPLICABLE");
    expect(settlement.state).not.toBe("COMPLETE");
  });

  test("(d) a manual finance payer (no companyId) stays EXPECTED", async () => {
    const s = await seed("d_manual");
    const applicationId = await readyManualDeal(s);
    // SCRUM-411 P2-01: the 1,650 the letter says the dealership sends is paid before finalizing.
    await payForwardBeforeFinalize(s, s.asOwner, applicationId);
    await finalize(s, applicationId);
    const app = await appOf(s, applicationId);
    expect(app.companyId).toBeUndefined();
    expect(app.settlementStatus).toBe("EXPECTED");
    const { disbursement, settlement } = await cockpitOf(s, applicationId);
    expect(disbursement.state).toBe("BLOCKED");
    expect(settlement.state).not.toBe("COMPLETE");
  });

  test("a manual payer is never NONE even if the sale row is later read as CASH (the reader's manual-payer conjunct)", async () => {
    // A manual-payer application cannot reach a CASH sale through finalizeDeal, so the fixture is a
    // real finalize followed by one hand-edited field (financingType -> CASH), which is exactly the
    // evidence the reader must not trust over the manual payer.
    const s = await seed("d_cashmanual");
    const applicationId = await readyManualDeal(s);
    await payForwardBeforeFinalize(s, s.asOwner, applicationId);
    await finalize(s, applicationId);
    const app = await appOf(s, applicationId);
    expect(app.settlementStatus).toBe("EXPECTED");
    await s.t.run((ctx) => ctx.db.patch(app.finalizedSaleId!, { financingType: "CASH" }));
    expect((await cockpitOf(s, applicationId)).disbursement.state).not.toBe("NOT_APPLICABLE");
  });

  // ── (e)(f)(g) the evidence later disagrees: fail closed ─────────────────────
  // `finalizeDeal` always writes a financingType, so (e) cannot be produced through it: the narrowest
  // fixture is a real finalize followed by clearing that one field (a legacy / hand-edited sale row).
  test("(e) a sale whose financingType is unreadable is UNKNOWN, not NONE", async () => {
    const { s, applicationId, app } = await finalizedCash("e_untyped");
    expect((await cockpitOf(s, applicationId)).disbursement.state).toBe("NOT_APPLICABLE"); // control
    await s.t.run((ctx) => ctx.db.patch(app.finalizedSaleId!, { financingType: undefined }));
    const { disbursement, settlement } = await cockpitOf(s, applicationId);
    expect(disbursement.state).toBe("BLOCKED");
    expect(settlement.state).not.toBe("COMPLETE");
    expect(await refusalCode(confirm(s, applicationId))).toBe("FINANCE_CONFIRM_NO_FINANCE_COMPANY");
  });

  test("(f) a sale that does not name this application back is not evidence", async () => {
    const { s, applicationId, app } = await finalizedCash("f_mismatch");
    expect((await cockpitOf(s, applicationId)).disbursement.state).toBe("NOT_APPLICABLE"); // control
    const otherAppId = await s.t.run((ctx) =>
      ctx.db.insert("financeApplications", {
        orgId: s.orgId, quoteId: s.quoteId, customerId: s.customerId, vehicleId: s.vehicleId,
        salespersonId: s.userId, status: "APPROVED", createdAt: Date.now(), updatedAt: Date.now(),
      })
    );
    for (const link of [otherAppId, undefined]) {
      await s.t.run((ctx) => ctx.db.patch(app.finalizedSaleId!, { applicationId: link }));
      const { disbursement, settlement } = await cockpitOf(s, applicationId);
      expect(disbursement.state, `link=${String(link)}`).not.toBe("NOT_APPLICABLE");
      expect(settlement.state, `link=${String(link)}`).not.toBe("COMPLETE");
    }
  });

  test("(g) a cancelled deal is never NONE, never NOT_APPLICABLE and never settled (sale cancelled behind the app, and a real cancelApplication)", async () => {
    // Legacy shape (a sale cancelled behind the application's back): `sales.update` now refuses to cancel a
    // finance-linked sale, so the cancellation is patched onto the row the way the SCRUM-446 suite does.
    const legacy = await finalizedCash("g_cancelled");
    await legacy.s.t.run((ctx) => ctx.db.patch(legacy.app.finalizedSaleId!, { status: "CANCELLED" }));
    const stopped = await cockpitOf(legacy.s, legacy.applicationId);
    expect(stopped.disbursement.state).toBe("STOPPED");
    expect(stopped.settlement.state).not.toBe("COMPLETE");
    expect(stopped.all.some((st) => st.state === "NOT_APPLICABLE")).toBe(false);

    const { s, applicationId } = await finalizedCash("g_cancelapp");
    await s.asOwner.mutation(api.applications.cancelApplication, {
      idempotencyKey: crypto.randomUUID(),
      orgId: s.orgId,
      applicationId,
      reason: "Customer changed their mind",
    });
    const app = await appOf(s, applicationId);
    expect(app.status).toBe("CANCELLED");
    expect(app.settlementStatus).toBe("NOT_READY");
    const { all } = await cockpitOf(s, applicationId);
    expect(all.some((st) => st.state === "NOT_APPLICABLE")).toBe(false);
  });

  // ── (h) replay ─────────────────────────────────────────────────────────────
  test("(h) finalizing twice is idempotent (same key or new key); the status never flips and no second sale is made", async () => {
    const s = await seed("h_replay");
    const applicationId = await readyToFinalize(s);
    const key = crypto.randomUUID();
    const first = await finalize(s, applicationId, key);
    const afterFirst = await appOf(s, applicationId);
    expect(afterFirst.settlementStatus).toBe("NOT_APPLICABLE");
    expect(await finalize(s, applicationId, key)).toEqual(first);
    expect((await appOf(s, applicationId)).settlementStatus).toBe("NOT_APPLICABLE");
    // A fresh key on an already-closed application returns the SAME sale (no second one is made).
    expect(await finalize(s, applicationId)).toEqual(first);
    const after = await appOf(s, applicationId);
    expect(after.settlementStatus).toBe("NOT_APPLICABLE");
    expect(after.finalizedSaleId).toBe(afterFirst.finalizedSaleId);
    expect((await ledgerCounts(s)).sales).toBe(1);
  });

  // ── (i) the coded refusals and their translations ──────────────────────────
  // EN text equality with the server message is covered by financeDisbursementChequeReturn.test.ts.
  test("(i) the confirmDisbursement no-financier refusals are coded, with Arabic text in the dictionary", () => {
    for (const code of ["FINANCE_CONFIRM_NO_FINANCIER_PAYS", "FINANCE_CONFIRM_NO_FINANCE_COMPANY"] as const) {
      expect(Object.keys(FC_RETURN_MESSAGES), code).toContain(code);
      const key = `ServerError_${code}`;
      const ar = (salesAr as Record<string, unknown>)[key];
      expect(typeof ar, `${code} ar`).toBe("string");
      expect(/[؀-ۿ]/.test(ar as string), `${code} ar is Arabic`).toBe(true);
    }
  });

  // ── (j) controls: open money stays open ────────────────────────────────────
  test("(j) a consigned CASH deal: the financier leg is NONE but the supplier's money is still owed, so settlement stays open", async () => {
    const { s, applicationId, app } = await finalizedCash("j_consigned", { sourced: true });
    expect(app.settlementStatus).toBe("NOT_APPLICABLE");
    const { disbursement, settlement } = await cockpitOf(s, applicationId);
    expect(disbursement.state).toBe("NOT_APPLICABLE");
    // NOT_APPLICABLE on the financier leg must never read as the whole deal being settled.
    expect(settlement.state).not.toBe("COMPLETE");

    // Same family: a handover-less STOCK CASH deal never reads all-complete off NOT_APPLICABLE alone.
    const stock = await finalizedCash("j_handover");
    await stock.s.t.run((ctx) => ctx.db.patch(stock.applicationId, { handoverStatus: "READY" }));
    const { all } = await cockpitOf(stock.s, stock.applicationId);
    expect(all.every((st) => st.state === "COMPLETE" || st.state === "NOT_APPLICABLE")).toBe(false);
  });

  // ── the shared predicate (reader and writer) ───────────────────────────────
  // ── AF-567-1: the customer's own invoice holds SETTLEMENT open ──────────────
  // Invariant: a finalized application whose financier leg is NONE must not report money settled
  // while the sale's canonical customer receivable has a positive outstanding balance, or while
  // that balance cannot be read.
  describe("AF-567-1: an unpaid financier-less deal is not settled", () => {
    async function canonicalReceivable(s: Seed, applicationId: Id<"financeApplications">) {
      return s.t.run(async (ctx) => {
        const app = (await ctx.db.get(applicationId))!;
        const sale = (await ctx.db.get(app.finalizedSaleId!))!;
        return { saleId: sale._id, receivableId: sale.canonicalReceivableDocumentId! };
      });
    }
    const outstandingOf = async (s: Seed, receivableId: Id<"receivableDocuments">) =>
      (await s.asOwner.query(api.subledger.getReceivableBalance, { orgId: s.orgId, receivableDocumentId: receivableId }))!
        .outstandingMinor;

    /** A real customer payment (canonicalPayments row) allocated through the real subledger.allocate. */
    async function payInvoice(s: Seed, receivableId: Id<"receivableDocuments">, amountMinor: number) {
      const paymentId = await s.t.run((ctx) =>
        ctx.db.insert("canonicalPayments", {
          orgId: s.orgId, direction: "IN", payerType: "CUSTOMER", customerId: s.customerId,
          method: "CASH", amountMinor, currency: "JOD", scale: 3, status: "SETTLED",
          idempotencyKey: `af5671-${crypto.randomUUID()}`, createdBy: s.userId, createdAt: Date.now(),
        })
      );
      // D-20: internal.subledger.allocate now refuses a sale invoice (the
      // customer receipt resolver is a later slice), so this fixture calls the
      // same allocation helper the receipt paths use, directly.
      await s.t.run((ctx) =>
        allocatePaymentToReceivable(ctx, {
          orgId: s.orgId, paymentId, receivableDocumentId: receivableId, amountMinor, actorId: s.userId,
        })
      );
    }

    test("(1) an unpaid stock CASH deal is not SETTLEMENT COMPLETE, and the overview reads the same stage", async () => {
      const { s, applicationId } = await finalizedCash("af1_unpaid");
      const { receivableId } = await canonicalReceivable(s, applicationId);
      expect(await outstandingOf(s, receivableId)).toBeGreaterThan(0);
      const { disbursement, settlement } = await cockpitOf(s, applicationId);
      expect(settlement.state).not.toBe("COMPLETE");
      expect(disbursement.state).toBe("NOT_APPLICABLE");
      expect(await s.asOwner.query(api.dealOverview.financedDealOverview, { orgId: s.orgId, applicationId })).not.toBeNull();
    });

    test("(2) a partial customer payment still leaves SETTLEMENT open; (3) the full payment completes it", async () => {
      const { s, applicationId } = await finalizedCash("af23_paid");
      const { receivableId } = await canonicalReceivable(s, applicationId);
      const owed = await outstandingOf(s, receivableId);
      expect(owed).toBeGreaterThan(1_000);

      await payInvoice(s, receivableId, 1_000);
      expect(await outstandingOf(s, receivableId)).toBe(owed - 1_000);
      expect((await cockpitOf(s, applicationId)).settlement.state).not.toBe("COMPLETE");

      await payInvoice(s, receivableId, owed - 1_000);
      expect(await outstandingOf(s, receivableId)).toBe(0);
      expect((await cockpitOf(s, applicationId)).settlement.state).toBe("COMPLETE");
    });

    test("(5) the consigned CASH deal stays open even once the customer has paid in full", async () => {
      const { s, applicationId } = await finalizedCash("af5_consigned", { sourced: true });
      const { receivableId } = await canonicalReceivable(s, applicationId);
      await payInvoice(s, receivableId, await outstandingOf(s, receivableId));
      expect((await cockpitOf(s, applicationId)).settlement.state).not.toBe("COMPLETE");
    });

    // SCRUM-455 F-1 (ruling change, docs/adr/2026-12-05-scrum455-cash-deal-report-figures.md): a finalized cash deal is reported on the
    // cash basis a standalone cash sale reports (management net over the ledger margin), not as a bank-spread management estimate.
    test.each(["CASH", "NONE"] as const)("confirmed zero-cost %s reports its cash-basis profit after settlement", async (mode) => {
      const { s, applicationId, app } = await finalizedCash(`zero_cost_figures_${mode}`, { mode, commissionMode: "AUTO_MEMBER" });
      const { receivableId } = await canonicalReceivable(s, applicationId);
      await payInvoice(s, receivableId, await outstandingOf(s, receivableId));
      const { settlement } = await cockpitOf(s, applicationId);
      expect(settlement.state).toBe("COMPLETE");
      const overview = await s.asOwner.query(api.dealOverview.financedDealOverview, { orgId: s.orgId, applicationId });
      const profit = overview?.financialSummary?.profit;
      expect(profit).toMatchObject({ available: true, basis: "MANAGEMENT_NET", postable: false });
      const saleId = app.finalizedSaleId;
      if (!profit?.available || !saleId) throw new Error("Missing settled stock profit");
      const sale = await s.t.run(ctx => ctx.db.get(saleId));
      if (!sale) throw new Error("Missing finalized sale");
      registerRateLimiter(s.t);
      const report = await s.asOwner.query(api.reports.getSalesAndProfitReport, {
        orgId: s.orgId, startDate: sale.saleDate - 1, endDate: sale.saleDate + 1,
      });
      expect(report?.sales.find(row => row._id === sale._id)).toMatchObject({
        includedInTotals: true,
        netProfitAfterCommissions: fromMinorUnits(profit.amountMinor, "JOD"),
      });
    });

    test("(6) a finalize replay keeps the same, still-open result", async () => {
      const { s, applicationId } = await finalizedCash("af6_replay");
      const before = (await cockpitOf(s, applicationId)).settlement.state;
      await finalize(s, applicationId);
      const after = (await cockpitOf(s, applicationId)).settlement.state;
      expect(after).toBe(before);
      expect(after).not.toBe("COMPLETE");
    });

    test("(7) an unreadable canonical receivable (pointer absent, row gone, other org, other currency) is never COMPLETE", async () => {
      const mutations: Array<[string, (s: Seed, saleId: Id<"sales">, receivableId: Id<"receivableDocuments">) => Promise<void>]> = [
        ["pointer absent", (s, saleId) => s.t.run((ctx) => ctx.db.patch(saleId, { canonicalReceivableDocumentId: undefined }))],
        ["row deleted", (s, _saleId, receivableId) => s.t.run((ctx) => ctx.db.delete(receivableId))],
        [
          "other org",
          async (s, _saleId, receivableId) => {
            const other = await s.t.run((ctx) => ctx.db.insert("organizations", { name: "Other", createdAt: Date.now() }));
            await s.t.run((ctx) => ctx.db.patch(receivableId, { orgId: other }));
          },
        ],
        ["other currency", (s, _saleId, receivableId) => s.t.run((ctx) => ctx.db.patch(receivableId, { currency: "USD" }))],
      ];
      for (const [label, breakIt] of mutations) {
        const { s, applicationId } = await finalizedCash(`af7_${label.replace(/\W/g, "")}`);
        const { saleId, receivableId } = await canonicalReceivable(s, applicationId);
        // Pay it in full first, so only the unreadability can hold the stage open.
        await payInvoice(s, receivableId, await outstandingOf(s, receivableId));
        expect((await cockpitOf(s, applicationId)).settlement.state, `${label}: paid control`).toBe("COMPLETE");
        await breakIt(s, saleId, receivableId);
        expect((await cockpitOf(s, applicationId)).settlement.state, label).not.toBe("COMPLETE");
      }
    });
  });

  test("a retired INTERNAL_INSTALLMENT deal cannot be finalized, so the writer's INTERNAL_INSTALLMENT arm is not reachable through finalizeDeal", async () => {
    // SCRUM-495: finalizeDeal refuses the retired mode before any write. The arm still exists in the
    // shared predicate because the READER must keep reading legacy INTERNAL_INSTALLMENT rows
    // (financierLegNotApplicable.test.ts); this pins that the write side cannot produce one.
    const s = await seed("ii_retired");
    const applicationId = await readyToFinalize(s, { mode: "INTERNAL_INSTALLMENT" });
    await expect(finalize(s, applicationId)).rejects.toThrow();
    const app = await appOf(s, applicationId);
    expect(app.status).toBe("APPROVED");
    expect(app.settlementStatus).toBeUndefined();
  });

  test("control: a manual application whose letter is not yet entered is never NONE and never NOT_APPLICABLE", async () => {
    // manualPayerOf(app) === null means "payer not known yet", not "no payer". Finalize with the
    // letter, then drop it and hand-edit the sale to CASH: the manual MODE alone must keep the leg closed.
    const s = await seed("manual_noletter");
    const applicationId = await readyManualDeal(s);
    await payForwardBeforeFinalize(s, s.asOwner, applicationId);
    await finalize(s, applicationId);
    const app = await appOf(s, applicationId);
    expect(app.settlementStatus).toBe("EXPECTED");
    await s.t.run(async (ctx) => {
      await ctx.db.patch(applicationId, { manualApproval: undefined });
      await ctx.db.patch(app.finalizedSaleId!, { financingType: "CASH" });
    });
    const { disbursement, settlement } = await cockpitOf(s, applicationId);
    expect(disbursement.state).not.toBe("NOT_APPLICABLE");
    expect(settlement.state).not.toBe("COMPLETE");
    expect((await appOf(s, applicationId)).settlementStatus).not.toBe("NOT_APPLICABLE");
  });
});

// RT11-DOORS: historical lifecycle mechanics with the pilot doors explicitly open.
// Shipped-state refusals and controls live in rt11DoorContainment.test.ts.
vi.mock("./utils/rt11DoorContainment", async (importOriginal) =>
  (await import("../test-utils/rt11DoorSwitches")).openRt11Doors(
    await importOriginal<typeof import("./utils/rt11DoorContainment")>()
  ));
