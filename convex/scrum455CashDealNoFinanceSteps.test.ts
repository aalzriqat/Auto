/**
 * SCRUM-455 PR 1: a cash deal runs without finance-only steps (docs/adr/2026-12-05-scrum455-cash-deal-without-finance-steps.md).
 *
 * Invariant: a single-car cash sale of a showroom-owned car runs end to end on a cash deal (open from a CASH quote, deposits,
 * the no-cost closeout, review and approval, expected payment, handover, finalize). It never requires, lists or accepts a
 * customer document (owner ruling SCRUM-455 c26716), and it never requires or accepts a financier quotation, appraisal or
 * approved purchase amount. Financed deals are unchanged: each case that proves the cash behaviour has a financed control in
 * the SAME organization under the SAME document rule.
 *
 * Every deal is built through public doors (`createFromQuote`, `updateStatus`, the closeout, the expected payment, the
 * handover, `finalizeDeal`); no status or stage is patched. No pilot switch is mocked. Evidence boundary: convex-test
 * (serialized; proves rules, not OCC or production data).
 */
import { describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { newApplication } from "../test-utils/financedDealFixture";
import {
  addStockCar, approveByManager, CASH_PRICE_JOD, cashQuotePaidInFull, finalizeByManager, openCashDeal, railOf, readyToFinalize,
  refusalOf, seedCashDealership, type CashDealership,
} from "../test-utils/scrum455CashDealFixture";

vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }), check: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

const MODULES = import.meta.glob("./**/*.*s");
const NO_FINANCIER_STEP = "CASH_DEAL_NO_FINANCIER_STEP";
const FINANCIER_STEP_STAGES = ["CREDIT_DECISION", "APPRAISAL", "APPROVED_PURCHASE", "DISBURSEMENT"] as const;

/** An organization whose owner has required a customer document for EVERY deal (an org-wide rule). */
async function dealershipWithDocumentRule(tag: string) {
  const s = await seedCashDealership(tag, MODULES);
  const before = await s.owner.as.query(api.documents.listRules, { orgId: s.orgId });
  expect(before).toHaveLength(0);
  await s.owner.as.mutation(api.documents.addRule, { orgId: s.orgId, documentName: "National ID", isRequired: true });
  const ruleId = (await s.owner.as.query(api.documents.listRules, { orgId: s.orgId }))[0]._id;
  const cashCarId = await addStockCar(s, `VIN455C${tag}`);
  return { s, ruleId, cashCarId };
}

/** The same organization with NO document rule: the financier-step cases must not be decided by the documents. */
async function plainDealership(tag: string) {
  const s = await seedCashDealership(tag, MODULES);
  return { s, cashCarId: await addStockCar(s, `VIN455C${tag}`) };
}

const docRows = (s: CashDealership, applicationId: Id<"financeApplications">) =>
  s.t.run((ctx) => ctx.db.query("applicationDocuments").withIndex("by_application", (q) => q.eq("applicationId", applicationId)).collect());
const appOf = (s: CashDealership, id: Id<"financeApplications">) => s.t.run((ctx) => ctx.db.get(id));

describe("SCRUM-455 documents: a cash buyer owes none (owner ruling c26716)", () => {
  test("an org-wide required document rule: no row is created, none is listed, the document step is not applicable, none can be added", async () => {
    const { s, ruleId, cashCarId } = await dealershipWithDocumentRule("doc_open");
    const { applicationId } = await openCashDeal(s, cashCarId);
    const args = { orgId: s.orgId, applicationId };

    expect(await docRows(s, applicationId)).toHaveLength(0);
    expect(await s.actors.manager.as.query(api.documents.getForApplication, args)).toEqual([]);
    expect(await s.actors.manager.as.query(api.documents.getHistoryForApplication, args)).toEqual([]);
    const { view, states } = await railOf(s, applicationId);
    expect(view.documents).toEqual([]);
    expect(states.DELIVERY_ACTIONS).toBe("NOT_APPLICABLE");
    const refused = await refusalOf(s.actors.manager.as.mutation(api.documents.ensureApplicationDocument, { ...args, ruleId }));
    expect(refused).not.toBeNull();
    expect(await docRows(s, applicationId)).toHaveLength(0);
  });

  test("approval and finalize are not stopped by the rule, and the deal closes with no document row ever written", async () => {
    const { s, cashCarId } = await dealershipWithDocumentRule("doc_close");
    const { applicationId } = await openCashDeal(s, cashCarId);

    await approveByManager(s, applicationId);
    expect((await appOf(s, applicationId))?.status).toBe("APPROVED");
    await readyToFinalize(s, applicationId);
    await finalizeByManager(s, applicationId);

    const closed = await appOf(s, applicationId);
    expect(closed?.status).toBe("CLOSED");
    expect(closed?.finalizedSaleId).toBeDefined();
    expect(await docRows(s, applicationId)).toHaveLength(0);
  });

  test("control, same organization and rule: a FINANCED deal still gets its document rows, lists them and is refused approval", async () => {
    const { s } = await dealershipWithDocumentRule("doc_financed");
    const { applicationId } = await newApplication(s);
    const args = { orgId: s.orgId, applicationId };

    expect(await docRows(s, applicationId)).toHaveLength(1);
    expect(await s.owner.as.query(api.documents.getForApplication, args)).toHaveLength(1);
    expect((await railOf(s, applicationId, s.owner.as)).view.documents).toHaveLength(1);
    await s.owner.as.mutation(api.applications.updateStatus, { ...args, status: "UNDER_REVIEW" });
    const refused = await refusalOf(s.approver.as.mutation(api.applications.updateStatus, { ...args, status: "APPROVED" }));
    expect(refused?.message).toMatch(/Required finance documents must be verified or waived before approval: National ID/);
    expect((await appOf(s, applicationId))?.status).toBe("UNDER_REVIEW");
  });
});

describe("SCRUM-455 stages: a cash deal has no credit decision, appraisal, approved purchase or disbursement", () => {
  test("the four finance-only stages are NOT_APPLICABLE; after approval the live stage is HANDOVER, after the handover SETTLEMENT", async () => {
    const { s, cashCarId } = await dealershipWithDocumentRule("stage_cash");
    const { applicationId } = await openCashDeal(s, cashCarId);

    const opened = await railOf(s, applicationId);
    for (const key of FINANCIER_STEP_STAGES) expect(opened.states[key], `${key} on a new cash deal`).toBe("NOT_APPLICABLE");

    await approveByManager(s, applicationId);
    const approvedRail = await railOf(s, applicationId);
    for (const key of FINANCIER_STEP_STAGES) expect(approvedRail.states[key], `${key} once approved`).toBe("NOT_APPLICABLE");
    expect(approvedRail.live).toBe("HANDOVER");
    expect(approvedRail.states.HANDOVER).toBe("CURRENT");

    await readyToFinalize(s, applicationId);
    const handedOver = await railOf(s, applicationId);
    expect(handedOver.states.HANDOVER).toBe("COMPLETE");
    expect(handedOver.live).toBe("SETTLEMENT");
  });

  test("control: a FINANCED deal keeps its credit decision as the live stage and none of the four is not applicable", async () => {
    const { s } = await dealershipWithDocumentRule("stage_financed");
    const { applicationId } = await newApplication(s);

    const rail = await railOf(s, applicationId, s.owner.as);

    expect(rail.live).toBe("CREDIT_DECISION");
    for (const key of ["CREDIT_DECISION", "APPRAISAL", "APPROVED_PURCHASE"] as const) expect(rail.states[key]).not.toBe("NOT_APPLICABLE");
  });
});

describe("SCRUM-455 rejection: no lender decides a cash deal, so it is cancelled instead", () => {
  test("rejecting a cash deal under review is refused with its code, nothing changes, and cancelling still works", async () => {
    const { s, cashCarId } = await dealershipWithDocumentRule("reject_cash");
    const { applicationId } = await openCashDeal(s, cashCarId);
    const args = { orgId: s.orgId, applicationId };
    await s.actors.manager.as.mutation(api.applications.updateStatus, { ...args, status: "UNDER_REVIEW" });
    const before = await appOf(s, applicationId);

    const refused = await refusalOf(s.actors.manager.as.mutation(api.applications.updateStatus, { ...args, status: "REJECTED" }));

    expect(refused?.code).toBe("CASH_DEAL_CANNOT_BE_REJECTED");
    expect(await appOf(s, applicationId)).toEqual(before);
    await s.actors.manager.as.mutation(api.applications.cancelApplication, { ...args, reason: "Customer withdrew", idempotencyKey: crypto.randomUUID() });
    expect((await appOf(s, applicationId))?.status).toBe("CANCELLED");
  });

  test("control: a FINANCED deal under review can still be rejected by its lender's decision", async () => {
    const { s } = await dealershipWithDocumentRule("reject_financed");
    const { applicationId } = await newApplication(s);
    const args = { orgId: s.orgId, applicationId };
    await s.owner.as.mutation(api.applications.updateStatus, { ...args, status: "UNDER_REVIEW" });

    await s.owner.as.mutation(api.applications.updateStatus, { ...args, status: "REJECTED" });

    expect((await appOf(s, applicationId))?.status).toBe("REJECTED");
  });
});

describe("SCRUM-455 financier steps: every writer refuses on a cash deal with one code, and a financed deal is untouched", () => {
  /** Everything a financier step could write, read whole, so "nothing changed" is an equality. */
  const written = (s: CashDealership) => s.t.run(async (ctx) => ({
    applications: await ctx.db.query("financeApplications").collect(),
    appraisals: await ctx.db.query("financeAppraisals").collect(),
    forwards: await ctx.db.query("financeCompanyForwards").collect(),
    journalEntries: await ctx.db.query("journalEntries").collect(),
    overrides: await ctx.db.query("financeApplicationOverrides").collect(),
  }));

  type Writer = (s: CashDealership, applicationId: Id<"financeApplications">) => Promise<unknown>;
  const WRITERS: Record<string, Writer> = {
    recordSubmittedQuotation: (s, applicationId) => s.owner.as.mutation(api.financingEconomics.recordSubmittedQuotation, {
      orgId: s.orgId, applicationId, submittedQuotationMinor: 12_000_000, source: "MANUAL_ENTRY",
    }),
    recordAppraisal: (s, applicationId) => s.actors.manager.as.mutation(api.financingEconomics.recordAppraisal, {
      orgId: s.orgId, applicationId, appraisalAmountMinor: 12_000_000, providerType: "FINANCE_COMPANY", providerName: "Bank", appraisedAt: Date.now(),
    }),
    approveDealerPurchaseAmount: (s, applicationId) => s.actors.manager.as.mutation(api.financingEconomics.approveDealerPurchaseAmount, {
      orgId: s.orgId, applicationId, approvedAmountMinor: 12_000_000, approvedFinancingAmountMinor: 12_000_000, basis: "MANUAL", notes: "Named by the bank",
    }),
    resolveAppraisalGap: (s, applicationId) => s.approver.as.mutation(api.financingEconomics.resolveAppraisalGap, {
      orgId: s.orgId, applicationId, economicsStamp: "any", customerGapShareMinor: 0, dealerGapShareMinor: 0, customerGapCashToDealerMinor: 0,
      customerGapInstallmentToDealerMinor: 0, customerGapToFinanceCompanyMinor: 0,
    }),
    recordFinanceCompanyForward: (s, applicationId) => s.owner.as.mutation(api.financeCompanyForward.recordFinanceCompanyForward, {
      orgId: s.orgId, applicationId, method: "CASH", paidAt: Date.now(), expectedAmountMinor: 1_000, idempotencyKey: crypto.randomUUID(),
    }),
    confirmSupplierDisbursement: (s, applicationId) => s.owner.as.mutation(api.applications.confirmSupplierDisbursement, {
      orgId: s.orgId, applicationId, disbursedAmountMinor: 1_000, idempotencyKey: crypto.randomUUID(),
    }),
  };

  test.each(Object.keys(WRITERS))("%s on an approved cash deal is refused with CASH_DEAL_NO_FINANCIER_STEP and writes nothing", async (name) => {
    const { s, cashCarId } = await plainDealership(`w_${name.slice(0, 12)}`);
    const { applicationId } = await openCashDeal(s, cashCarId);
    await approveByManager(s, applicationId);
    const before = await written(s);

    const refused = await refusalOf(WRITERS[name](s, applicationId));

    expect(refused?.code).toBe(NO_FINANCIER_STEP);
    expect(await written(s)).toEqual(before);
  });

  test("createFromQuote with a confirmed calculated quotation on a CASH quote is refused and creates no application", async () => {
    const { s, cashCarId } = await plainDealership("w_create");
    const quoteId = await cashQuotePaidInFull(s, cashCarId);
    const before = await written(s);

    const refused = await refusalOf(s.owner.as.mutation(api.applications.createFromQuote, {
      orgId: s.orgId, quoteId, confirmedCalculatedQuotationMinor: CASH_PRICE_JOD * 1_000,
    }));

    expect(refused?.code).toBe(NO_FINANCIER_STEP);
    expect(await written(s)).toEqual(before);
  });

  test("control: the same quotation, appraisal and approved purchase on a FINANCED deal in the same organization are not refused by the cash rule", async () => {
    const { s } = await plainDealership("w_financed");
    const { applicationId } = await newApplication(s);
    await s.owner.as.mutation(api.applications.updateStatus, { orgId: s.orgId, applicationId, status: "UNDER_REVIEW" });
    await s.approver.as.mutation(api.applications.updateStatus, { orgId: s.orgId, applicationId, status: "APPROVED" });

    await WRITERS.recordSubmittedQuotation(s, applicationId);
    await WRITERS.recordAppraisal(s, applicationId);
    await WRITERS.approveDealerPurchaseAmount(s, applicationId);

    const app = await appOf(s, applicationId);
    expect(app?.submittedQuotationMinor).toBe(12_000_000);
    expect(app?.approvedDealerPurchaseAmountMinor).toBe(12_000_000);
  });
});
