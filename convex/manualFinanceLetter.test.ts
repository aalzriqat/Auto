/**
 * SCRUM-1067 - a manual finance company ("Other") works end to end, the way a configured one does: the quotation
 * refusal (F2), the letter at APPROVED only (F9), the financier name key (F3), the name suggestions, the stage rail
 * (F1), the live-payment guard (F4), a lifecycle through the public doors only, and an approved amount above the
 * sale price (F8). No door switch and no direct patch. Evidence boundary: convex-test only - repository behaviour,
 * not the Convex runtime and not production data.
 */
import { describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { deriveDealStages, economicsStamp } from "./utils/financingEconomics";
import { financierNameKey } from "./utils/financierNameKey";
import { payForwardBeforeFinalize } from "../test-utils/financedDealFixture";
import { ALL_PERMS, confirmTransfer, enterLetter, finalize, finishWithoutPatches, G, GAP, LETTER_NAME, manualApplication, netByAccount, NO_DEPOSIT, readApp, record, refusalCodeOf, refusalOf, SCALE, seedDealership, takeForwardBack, unapprovedManualApplication, registerConvexModules, type Seeded } from "../test-utils/manualFinanceHarness";

vi.mock("./rateLimit", () => ({
  rateLimiter: {
    limit: vi.fn().mockResolvedValue({ ok: true }),
    check: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
  },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

registerConvexModules(import.meta.glob("./**/*.ts"));

describe("SCRUM-1067 - a manual-company deal has no quotation (F2)", () => {
  test("recording a submitted quotation on a manual deal is refused with its own code and writes nothing", async () => {
    const s = await seedDealership("q_refuse");
    const { applicationId } = await manualApplication(s);
    const before = await readApp(s, applicationId);
    expect(
      await refusalCodeOf(
        s.owner.as.mutation(api.financingEconomics.recordSubmittedQuotation, {
          orgId: s.orgId, applicationId, submittedQuotationMinor: G, source: "MANUAL_ENTRY",
        })
      )
    ).toBe("MANUAL_FINANCE_QUOTATION_NOT_APPLICABLE");
    expect(await readApp(s, applicationId)).toEqual(before);
  });

  test("creating a manual deal with a confirmed calculated quotation is refused with the same code and creates no application", async () => {
    const s = await seedDealership("q_create");
    const quoteId = await s.owner.as.mutation(api.quotes.saveQuote, {
      orgId: s.orgId, customerId: s.customerId, vehicleId: s.vehicleId,
      vehiclePrice: G / SCALE, downPayment: 0, termMonths: 48,
      mode: "MANUAL_FINANCE_COMPANY", manualProviderName: "Other finance option", manualAdminFees: 0, manualProfitRate: 5,
    });
    expect(
      await refusalCodeOf(
        s.owner.as.mutation(api.applications.createFromQuote, { orgId: s.orgId, quoteId, confirmedCalculatedQuotationMinor: G })
      )
    ).toBe("MANUAL_FINANCE_QUOTATION_NOT_APPLICABLE");
    expect((await s.t.run((ctx) => ctx.db.query("financeApplications").collect())).filter((a) => a.orgId === s.orgId)).toHaveLength(0);
  });

  test("the suggestion query answers 'unavailable' for a manual deal instead of throwing", async () => {
    const s = await seedDealership("q_suggest");
    const { applicationId } = await manualApplication(s);
    const answer = await s.owner.as.query(api.financingEconomics.suggestQuotationForApplication, { orgId: s.orgId, applicationId });
    expect(answer).toMatchObject({ available: false, reason: "MANUAL_FINANCE_NO_QUOTATION" });
  });

  test("a manual deal carries no submitted quotation at any point of its life (every writer)", async () => {
    const s = await seedDealership("q_never");
    const { applicationId } = await manualApplication(s);
    expect((await readApp(s, applicationId))?.submittedQuotationMinor).toBeUndefined();
    await enterLetter(s, applicationId, { dealerSendsMinor: 0 });
    expect((await readApp(s, applicationId))?.submittedQuotationMinor).toBeUndefined();
    await finishWithoutPatches(s, applicationId);
    await finalize(s, applicationId);
    const closed = await readApp(s, applicationId);
    expect(closed?.status).toBe("CLOSED");
    expect(closed?.submittedQuotationMinor).toBeUndefined();
  });
});

describe("SCRUM-1067 - the letter belongs to an approved application (1a)", () => {
  test("a letter entered before the credit decision is refused with its code and writes nothing; after approval it is accepted", async () => {
    const s = await seedDealership("l_status");
    const applicationId = await unapprovedManualApplication(s);
    const before = await readApp(s, applicationId);
    // The writer is called on its public door here, not through the helper.
    expect(await refusalCodeOf(s.approver.as.mutation(api.financingEconomics.recordManualFinanceApproval, {
      orgId: s.orgId, applicationId, approvedAmountMinor: G, financierName: "Al-Ameen Islamic Finance", dealerSendsMinor: 0,
    }))).toBe("MANUAL_FINANCE_LETTER_NOT_APPROVED");
    expect(await readApp(s, applicationId)).toEqual(before);
    await s.owner.as.mutation(api.applications.updateStatus, { orgId: s.orgId, applicationId, status: "UNDER_REVIEW" });
    expect(await refusalCodeOf(enterLetter(s, applicationId, {}, { S: 0 }))).toBe("MANUAL_FINANCE_LETTER_NOT_APPROVED");
    await s.approver.as.mutation(api.applications.updateStatus, { orgId: s.orgId, applicationId, status: "APPROVED" });
    expect(await refusalCodeOf(enterLetter(s, applicationId, {}, { S: 0 }))).toBeNull();
    expect((await readApp(s, applicationId))?.manualApproval?.approvedAmountMinor).toBe(G);
  });
});

describe("SCRUM-1067 - the financier's name: key, snapping, configured-company collision (4d)", () => {
  test("the key is stored beside the display name", async () => {
    const s = await seedDealership("k_store");
    const { applicationId } = await manualApplication(s);
    await enterLetter(s, applicationId, { financierName: "  Al-Ameen Islamic Finance " }, { S: 0 });
    const approval = (await readApp(s, applicationId))?.manualApproval;
    expect(approval?.financierName).toBe("Al-Ameen Islamic Finance");
    expect(approval?.financierNameKey).toBe(financierNameKey("Al-Ameen Islamic Finance"));
    expect(approval?.financierNameKey).not.toBe("");
  });

  test("the same company typed again, in another spelling, takes the display name already in use", async () => {
    const s = await seedDealership("k_snap");
    const first = await manualApplication(s);
    await enterLetter(s, first.applicationId, { financierName: "Al-Ameen Islamic Finance" }, { S: 0 });
    const secondVehicleId = await s.t.run((ctx) =>
      ctx.db.insert("vehicles", {
        orgId: s.orgId, vin: "VIN1067SECOND", make: "Kia", model: "Sportage", year: 2024, mileage: 10,
        color: "Blue", fuelType: "Gasoline", transmission: "Automatic",
        sellingPrice: G / SCALE, status: "AVAILABLE", sourceType: "STOCK" as const, purchasePrice: 9_000,
      })
    );
    const secondQuote = await s.owner.as.mutation(api.quotes.saveQuote, {
      orgId: s.orgId, customerId: s.customerId, vehicleId: secondVehicleId,
      vehiclePrice: G / SCALE, downPayment: 0, termMonths: 48,
      mode: "MANUAL_FINANCE_COMPANY", manualProviderName: "Other finance option", manualAdminFees: 0, manualProfitRate: 5,
    });
    const second = await s.owner.as.mutation(api.applications.createFromQuote, { orgId: s.orgId, quoteId: secondQuote });
    await s.owner.as.mutation(api.applications.updateStatus, { orgId: s.orgId, applicationId: second, status: "UNDER_REVIEW" });
    await s.approver.as.mutation(api.applications.updateStatus, { orgId: s.orgId, applicationId: second, status: "APPROVED" });
    await enterLetter(s, second, { financierName: "AL AMEEN islamic finance" }, { S: 0 });
    const approval = (await readApp(s, second))?.manualApproval;
    expect(approval?.financierName).toBe("Al-Ameen Islamic Finance");
    // Two deals of one company are offered as one name.
    expect(await s.approver.as.query(api.manualFinancierNames.suggestManualFinancierNames, { orgId: s.orgId })).toEqual(["Al-Ameen Islamic Finance"]);
    // Control: a different company keeps its own spelling.
    await enterLetter(s, second, { financierName: "Gulf Bridge Leasing" }, { S: 0 });
    expect((await readApp(s, second))?.manualApproval?.financierName).toBe("Gulf Bridge Leasing");
    // The application's own earlier name never pins its spelling: correcting it takes the new text.
    await enterLetter(s, second, { financierName: "GULF bridge LEASING" }, { S: 0 });
    expect((await readApp(s, second))?.manualApproval?.financierName).toBe("GULF bridge LEASING");
  });

  test("a name equal to a configured finance company's is refused with its code; a different name is accepted", async () => {
    const s = await seedDealership("k_collide");
    await s.t.run((ctx) =>
      ctx.db.insert("financeCompanies", {
        orgId: s.orgId, name: "Jordan Auto Finance", profitRate: 5, maxTermMonths: 60, gracePeriodMonths: 0,
        isActive: true, defaultLtvPercent: 100, adminFees: 0,
      })
    );
    const { applicationId } = await manualApplication(s);
    const before = await readApp(s, applicationId);
    expect(await refusalCodeOf(enterLetter(s, applicationId, { financierName: "jordan  AUTO finance" }, { S: 0 }))).toBe(
      "MANUAL_FINANCIER_IS_CONFIGURED_COMPANY"
    );
    expect(await readApp(s, applicationId)).toEqual(before);
    expect(await refusalCodeOf(enterLetter(s, applicationId, { financierName: "Jordan Auto Finance Two" }, { S: 0 }))).toBeNull();
  });

  test("another organisation's configured company does not block this organisation's name", async () => {
    const s = await seedDealership("k_collide_a");
    await s.t.run(async (ctx) => {
      const otherOrgId = await ctx.db.insert("organizations", { name: "Other dealership", createdAt: Date.now() });
      await ctx.db.insert("financeCompanies", {
        orgId: otherOrgId, name: LETTER_NAME, profitRate: 5, maxTermMonths: 60, gracePeriodMonths: 0,
        isActive: true, defaultLtvPercent: 100, adminFees: 0,
      });
    });
    const { applicationId } = await manualApplication(s);
    expect(await refusalCodeOf(enterLetter(s, applicationId, {}, { S: 0 }))).toBeNull();
  });
});

describe("SCRUM-1067 remediation - the letter writer's separation of duties and name rules", () => {
  test("the deal's own salesperson is refused even when they hold the approval permission; a second approver is accepted", async () => {
    const s = await seedDealership("sod");
    // The manager holds approve:finance_application (the sales role does not), and opens the deal.
    const { applicationId } = await manualApplication(s, s.manager.as);
    expect((await readApp(s, applicationId))?.salespersonId).toBe(s.manager.userId);
    const before = await readApp(s, applicationId);
    expect(await refusalOf(enterLetter(s, applicationId, { as: s.manager.as }, { S: 0 }))).toMatch(/own application/i);
    expect(await readApp(s, applicationId)).toEqual(before);
    expect(await refusalOf(enterLetter(s, applicationId, { as: s.approver.as }, { S: 0 }))).toBeNull();
    expect((await readApp(s, applicationId))?.manualApproval?.approvedAmountMinor).toBe(G);
  });

  test("a company configured AFTER the letter does not block an S correction or an identical retry; a NEW letter with that name is still refused", async () => {
    const s = await seedDealership("late_company");
    const { applicationId } = await manualApplication(s);
    await enterLetter(s, applicationId, { financierName: "Jordan Auto Finance" }, { S: 1_575_000 });
    await finishWithoutPatches(s, applicationId);
    await s.t.run((ctx) =>
      ctx.db.insert("financeCompanies", {
        orgId: s.orgId, name: "jordan auto finance", profitRate: 5, maxTermMonths: 60, gracePeriodMonths: 0,
        isActive: true, defaultLtvPercent: 100, adminFees: 0,
      })
    );
    // Identical retry: accepted (a no-op), not refused for a collision that did not exist when the letter was entered.
    expect(await refusalCodeOf(enterLetter(s, applicationId, { financierName: "Jordan Auto Finance" }, { S: 1_575_000 }))).toBeNull();
    // S corrected after handover: accepted.
    expect(await refusalCodeOf(enterLetter(s, applicationId, { financierName: "Jordan Auto Finance", dealerSendsMinor: 1_000_000 }))).toBeNull();
    expect((await readApp(s, applicationId))?.manualApproval?.dealerSendsMinor).toBe(1_000_000);
    // A different application typing that name as a NEW letter is still refused.
    const secondVehicleId = await s.t.run((ctx) =>
      ctx.db.insert("vehicles", {
        orgId: s.orgId, vin: "VIN1067LATE", make: "Kia", model: "Sportage", year: 2024, mileage: 10,
        color: "Blue", fuelType: "Gasoline", transmission: "Automatic",
        sellingPrice: G / SCALE, status: "AVAILABLE", sourceType: "STOCK" as const, purchasePrice: 9_000,
      })
    );
    const secondQuote = await s.owner.as.mutation(api.quotes.saveQuote, {
      orgId: s.orgId, customerId: s.customerId, vehicleId: secondVehicleId,
      vehiclePrice: G / SCALE, downPayment: 0, termMonths: 48,
      mode: "MANUAL_FINANCE_COMPANY", manualProviderName: "Other finance option", manualAdminFees: 0, manualProfitRate: 5,
    });
    const second = await s.owner.as.mutation(api.applications.createFromQuote, { orgId: s.orgId, quoteId: secondQuote });
    await s.owner.as.mutation(api.applications.updateStatus, { orgId: s.orgId, applicationId: second, status: "UNDER_REVIEW" });
    await s.approver.as.mutation(api.applications.updateStatus, { orgId: s.orgId, applicationId: second, status: "APPROVED" });
    expect(await refusalCodeOf(enterLetter(s, second, { financierName: "Jordan Auto Finance" }, { S: 0 }))).toBe("MANUAL_FINANCIER_IS_CONFIGURED_COMPANY");
  });

  test("replacing a letter before handover with a DIFFERENT name that is a configured company is refused and the letter stays", async () => {
    const s = await seedDealership("replace_collide");
    await s.t.run((ctx) =>
      ctx.db.insert("financeCompanies", {
        orgId: s.orgId, name: "Jordan Auto Finance", profitRate: 5, maxTermMonths: 60, gracePeriodMonths: 0,
        isActive: true, defaultLtvPercent: 100, adminFees: 0,
      })
    );
    const { applicationId } = await manualApplication(s);
    await enterLetter(s, applicationId, { financierName: "Gulf Bridge Leasing" }, { S: 0 });
    const before = await readApp(s, applicationId);
    expect(await refusalCodeOf(enterLetter(s, applicationId, { financierName: "JORDAN auto finance" }, { S: 0 }))).toBe(
      "MANUAL_FINANCIER_IS_CONFIGURED_COMPANY"
    );
    expect(await readApp(s, applicationId)).toEqual(before);
  });

  test("a name with no letter or digit in it (its key would be empty) is refused and writes nothing", async () => {
    const s = await seedDealership("empty_key");
    const { applicationId } = await manualApplication(s);
    const before = await readApp(s, applicationId);
    for (const symbolsOnly of ["--", "***", "...", "(*)", "\u{1F3E6}"]) {
      expect(financierNameKey(symbolsOnly)).toBe("");
      expect(await refusalOf(enterLetter(s, applicationId, { financierName: symbolsOnly }, { S: 0 }))).toMatch(/name/i);
    }
    expect(await readApp(s, applicationId)).toEqual(before);
    expect(await refusalCodeOf(enterLetter(s, applicationId, { financierName: "A-1 Finance" }, { S: 0 }))).toBeNull();
  });

  test("a letter row whose stored key is empty is never offered as a suggestion", async () => {
    const s = await seedDealership("empty_key_row");
    const { applicationId } = await manualApplication(s);
    await enterLetter(s, applicationId, { financierName: "Al-Ameen Islamic Finance" }, { S: 0 });
    await s.t.run(async (ctx) => {
      const app = await ctx.db.get(applicationId);
      if (!app?.manualApproval) throw new Error("The fixture letter is missing.");
      await ctx.db.patch(applicationId, { manualApproval: { ...app.manualApproval, financierName: "--", financierNameKey: "" } });
    });
    expect(await s.approver.as.query(api.manualFinancierNames.suggestManualFinancierNames, { orgId: s.orgId })).toEqual([]);
  });
});

describe("SCRUM-1067 - name suggestions (5)", () => {
  test("lists each used name once, needs finance approval permission, and is scoped to the organisation", async () => {
    const s = await seedDealership("sug_a");
    const first = await manualApplication(s);
    await enterLetter(s, first.applicationId, { financierName: "Al-Ameen Islamic Finance" }, { S: 0 });
    expect(await s.approver.as.query(api.manualFinancierNames.suggestManualFinancierNames, { orgId: s.orgId })).toEqual([
      "Al-Ameen Islamic Finance",
    ]);
    // Finance permission is required: sales and the accountant (no approve permission) are refused.
    expect(await refusalOf(s.sales.as.query(api.manualFinancierNames.suggestManualFinancierNames, { orgId: s.orgId }))).not.toBeNull();
    expect(await refusalOf(s.accountant.as.query(api.manualFinancierNames.suggestManualFinancierNames, { orgId: s.orgId }))).not.toBeNull();
    // Another organisation in the SAME database sees none of it, and cannot read this one's list.
    const otherOrgId = await s.t.run((ctx) => ctx.db.insert("organizations", { name: "Other dealership", createdAt: Date.now() }));
    await s.t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", { clerkId: "sug_outsider", email: "sug.outsider@example.com", name: "outsider" });
      const roleId = await ctx.db.insert("roles", { orgId: otherOrgId, name: "APPR", permissions: ALL_PERMS, isSystemOwnerRole: true });
      await ctx.db.insert("memberships", { orgId: otherOrgId, userId, roleId });
    });
    const outsiderAs = s.t.withIdentity({ subject: "sug_outsider", clerkId: "sug_outsider" });
    expect(await outsiderAs.query(api.manualFinancierNames.suggestManualFinancierNames, { orgId: otherOrgId })).toEqual([]);
    expect(await refusalOf(outsiderAs.query(api.manualFinancierNames.suggestManualFinancierNames, { orgId: s.orgId }))).not.toBeNull();
  });
});

describe("SCRUM-1067 F1 - the stage rail for a manual deal", () => {
  const stagesOf = async (s: Seeded, applicationId: Id<"financeApplications">) => {
    const cockpit = await s.owner.as.query(api.applications.dealCockpit, { orgId: s.orgId, applicationId });
    return Object.fromEntries(
      (cockpit?.stages ?? []).map((st: { key: string; state: string; blocker?: string }) => [st.key, { state: st.state, blocker: st.blocker }])
    ) as Record<string, { state: string; blocker?: string }>;
  };

  test("before the letter the deal waits on the letter; once it is entered APPRAISAL is complete and the deal moves on", async () => {
    const s = await seedDealership("rail");
    const { applicationId } = await manualApplication(s);
    const before = await stagesOf(s, applicationId);
    expect(before.APPRAISAL.state).toBe("NOT_APPLICABLE");
    expect(before.APPROVED_PURCHASE).toEqual({ state: "BLOCKED", blocker: "NoApprovalLetter" });
    expect(before.HANDOVER.state).not.toBe("CURRENT");
    await enterLetter(s, applicationId, {}, { S: 0 });
    const after = await stagesOf(s, applicationId);
    expect(after.APPRAISAL.state).toBe("COMPLETE");
    expect(after.APPROVED_PURCHASE.state).toBe("COMPLETE");
    expect(after.HANDOVER.state).toBe("CURRENT");
  });

  test("control: a configured company's MANUAL-basis approval without a funded portion still shows APPRAISAL open", () => {
    const stages = deriveDealStages({
      status: "APPROVED",
      creditDecision: "APPROVED",
      appraisalStatus: "PENDING",
      approvedDealerPurchaseAmountMinor: G,
      approvedPurchaseBasis: "MANUAL",
      fundingSplitComputed: false,
      requiredDocumentsComplete: true,
    });
    expect(stages.find((st) => st.key === "APPRAISAL")?.state).not.toBe("COMPLETE");
  });

  test("a new appraisal on a manual deal clears the letter, and the rail returns to waiting for the letter", async () => {
    const s = await seedDealership("rail_appraisal");
    const { applicationId } = await manualApplication(s);
    await enterLetter(s, applicationId, {}, { S: 0 });
    await s.owner.as.mutation(api.financingEconomics.recordAppraisal, {
      orgId: s.orgId, applicationId, appraisalAmountMinor: G, providerType: "FINANCE_COMPANY", appraisedAt: Date.now(),
    });
    const stages = await stagesOf(s, applicationId);
    expect(stages.APPROVED_PURCHASE).toEqual({ state: "BLOCKED", blocker: "NoApprovalLetter" });
  });
});

describe("SCRUM-1067 F4 - correcting S after handover under a live payment", () => {
  test("S cannot be changed while the payment to the finance company is on the books; it can once the payment is taken back", async () => {
    const s = await seedDealership("f4");
    const { applicationId } = await manualApplication(s);
    await enterLetter(s, applicationId, { dealerSendsMinor: 1_575_000 });
    await finishWithoutPatches(s, applicationId);
    const forwardId = await payForwardBeforeFinalize(s, s.owner.as, applicationId);
    expect(forwardId).not.toBeNull();
    const before = await readApp(s, applicationId);
    expect(await refusalCodeOf(enterLetter(s, applicationId, { dealerSendsMinor: 1_000_000 }))).toBe("DEAL_ECONOMICS_FORWARD_LIVE");
    const after = await readApp(s, applicationId);
    expect(after?.manualApproval?.dealerSendsMinor).toBe(1_575_000);
    expect(after?.economicsRevision).toBe(before?.economicsRevision);
    // Control: with the payment taken back the same correction goes through.
    await takeForwardBack(s, applicationId, forwardId!);
    expect(await refusalCodeOf(enterLetter(s, applicationId, { dealerSendsMinor: 1_000_000 }))).toBeNull();
    expect((await readApp(s, applicationId))?.manualApproval?.dealerSendsMinor).toBe(1_000_000);
  });
});

describe("SCRUM-1067 - the whole lifecycle through public doors only", () => {
  test.each([
    { name: "price equals the letter", gap: "NONE" as const },
    { name: "the customer pays the shortfall", gap: "CASH" as const },
    { name: "the dealership absorbs the shortfall", gap: "ABSORB" as const },
  ])("$name: quote, application, approval, letter, gap, handover, finalize, receipt", async ({ gap }) => {
    const s = await seedDealership(`life_${gap}`);
    const { applicationId } = await manualApplication(s);
    const letterG = gap === "NONE" ? G : G - GAP;
    await enterLetter(s, applicationId, { approvedAmountMinor: letterG, dealerSendsMinor: 1_575_000 });
    if (gap !== "NONE") {
      const app = (await readApp(s, applicationId))!;
      await s.approver.as.mutation(api.financingEconomics.resolveAppraisalGap, {
        orgId: s.orgId, applicationId, economicsStamp: economicsStamp(app),
        customerGapShareMinor: gap === "CASH" ? GAP : 0, dealerGapShareMinor: gap === "ABSORB" ? GAP : 0,
        customerGapCashToDealerMinor: gap === "CASH" ? GAP : 0, customerGapInstallmentToDealerMinor: 0, customerGapToFinanceCompanyMinor: 0,
      });
    }
    await finishWithoutPatches(s, applicationId);
    await record(s, applicationId, { S: 1_575_000 });
    await finalize(s, applicationId);
    const closed = await readApp(s, applicationId);
    expect(closed?.status).toBe("CLOSED");
    expect(closed?.manualApproval?.financierName).toBe(LETTER_NAME);

    // The receivable, the sale posting and the receipt name the same payer and the same amount.
    const net = await netByAccount(s, "SALE_COMPLETED");
    expect(net.ACCOUNTS_RECEIVABLE_FINANCE_COMPANIES).toBe(letterG);
    expect(net.ACCOUNTS_RECEIVABLE_CUSTOMERS ?? 0).toBe(gap === "CASH" ? GAP : 0);
    expect(Object.values(net).reduce((a, b) => a + b, 0)).toBe(0);
    const receivable = (await s.t.run((ctx) => ctx.db.query("receivableDocuments").collect())).find(
      (r) => r.orgId === s.orgId && r.sourceType === "finance_application"
    );
    expect(receivable).toMatchObject({ payerType: "MANUAL_FINANCE_COMPANY", payerNameSnapshot: LETTER_NAME, originalAmountMinor: letterG });

    // The receipt is for the frozen amount only.
    expect(await refusalOf(confirmTransfer(s, applicationId, letterG - 1))).not.toBeNull();
    await confirmTransfer(s, applicationId, letterG);
    expect((await netByAccount(s, "FINANCE_CASH_RECEIVED")).ACCOUNTS_RECEIVABLE_FINANCE_COMPANIES).toBe(-letterG);
    const payment = (await s.t.run((ctx) => ctx.db.query("canonicalPayments").collect())).filter(
      (p) => p.orgId === s.orgId && (p as { payerType?: string }).payerType === "MANUAL_FINANCE_COMPANY"
    );
    expect(payment).toHaveLength(1);
    expect(payment[0]).toMatchObject({ payerNameSnapshot: LETTER_NAME });
    const cockpit = await s.owner.as.query(api.applications.dealCockpit, { orgId: s.orgId, applicationId });
    expect(cockpit?.stages.find((st: { key: string }) => st.key === "DISBURSEMENT")?.state).toBe("COMPLETE");
  });

  test("cancelling after the letter and before finalize leaves no receivable, no forward and no sale", async () => {
    const s = await seedDealership("life_cancel");
    const { applicationId } = await manualApplication(s);
    await enterLetter(s, applicationId, { dealerSendsMinor: 1_575_000 });
    await s.manager.as.mutation(api.applications.cancelApplication, {
      orgId: s.orgId, applicationId, reason: "Customer withdrew.", idempotencyKey: crypto.randomUUID(),
    });
    const app = await readApp(s, applicationId);
    expect(app?.status).toBe("CANCELLED");
    expect(app?.finalizedSaleId).toBeUndefined();
    const open = (await s.t.run((ctx) => ctx.db.query("receivableDocuments").collect())).filter(
      (r) => r.orgId === s.orgId && r.sourceType === "finance_application" && r.status !== "CANCELLED"
    );
    expect(open).toHaveLength(0);
    expect((await s.t.run((ctx) => ctx.db.query("financeCompanyForwards").collect())).filter((f) => f.orgId === s.orgId)).toHaveLength(0);
    expect(Object.values(await netByAccount(s, "SALE_COMPLETED")).every((n) => n === 0)).toBe(true);
  });
});


describe("SCRUM-1067 4(b) - the financier approves more than the sale price: the dealership keeps the difference", () => {
  const EXCESS = 500_000;
  const bookOf = async (s: Seeded, applicationId: Id<"financeApplications">) => {
    const closed = await readApp(s, applicationId);
    const sale = await s.t.run(async (ctx) => (closed?.finalizedSaleId ? await ctx.db.get(closed.finalizedSaleId) : null));
    return { closed, sale, net: await netByAccount(s, "SALE_COMPLETED") };
  };

  test.each([
    { name: "the dealership sends nothing onward (S = 0)", S: 0 as const },
    { name: "the dealership sends S onward (S > 0)", S: 1_575_000 as const },
  ])("G above the price, $name: no gap, balanced, receivable = G, excess is the deal's sale revenue", async ({ S }) => {
    const s = await seedDealership(`g_above_${S}`);
    const { applicationId } = await manualApplication(s);
    await enterLetter(s, applicationId, { approvedAmountMinor: G + EXCESS, dealerSendsMinor: S });
    // No shortfall: the price is below the letter, so the gap is zero (never negative) and nothing is to be resolved.
    const letter = await readApp(s, applicationId);
    expect(letter?.rawAppraisalGapMinor).toBe(0);
    expect(letter?.netShortfallMinor).toBe(0);
    expect(letter?.gapResolution).toBe("NOT_REQUIRED");
    await finishWithoutPatches(s, applicationId);
    if (S > 0) await record(s, applicationId, { S });
    await finalize(s, applicationId);

    const { closed, sale, net } = await bookOf(s, applicationId);
    expect(closed?.status).toBe("CLOSED");
    // The receivable is the letter's amount G, in full.
    expect(closed?.financedSaleNetReceivableMinor).toBe(G + EXCESS);
    expect(net.ACCOUNTS_RECEIVABLE_FINANCE_COMPANIES).toBe(G + EXCESS);
    // Revenue is G: the dealership keeps the difference as revenue of this deal (credit, hence negative net).
    expect(net.SALES_REVENUE).toBe(-(G + EXCESS));
    // The customer owes nothing, and nothing is owed back to the customer or to the financier.
    expect(net.ACCOUNTS_RECEIVABLE_CUSTOMERS ?? 0).toBe(0);
    expect(Object.values(net).every((amount) => Number.isFinite(amount))).toBe(true);
    expect(Object.values(net).reduce((a, b) => a + b, 0)).toBe(0);
    // The commission base carries G (the figure the dealership actually receives); the stored sale price is the quote's price.
    expect(sale?.commissionBase).toMatchObject({ approvedMinor: G + EXCESS });
    expect(sale?.salePrice).toBe(G / SCALE);
    expect(sale?.financedNetRevenue?.considerationMinor).toBe(G + EXCESS);

    // The receipt is for G, the frozen amount, and settles the receivable.
    await confirmTransfer(s, applicationId, G + EXCESS);
    expect((await netByAccount(s, "FINANCE_CASH_RECEIVED")).ACCOUNTS_RECEIVABLE_FINANCE_COMPANIES).toBe(-(G + EXCESS));
  });
});

describe("SCRUM-27 - placeholder payer names are refused", () => {
  test("L3: the Arabic placeholder the wizard sends is refused as a payer name", async () => {
    const s = await seedDealership("r1_l3");
    const { applicationId } = await manualApplication(s);
    for (const placeholder of ["أخرى", "خيار تمويل آخر", "Others"]) {
      expect(await refusalOf(enterLetter(s, applicationId, { financierName: placeholder }, NO_DEPOSIT))).toMatch(/placeholder/i);
    }
  });

  test("R2-1: the mobile wizard's quote placeholders are refused as a payer name; nothing is written", async () => {
    const s = await seedDealership("r2_l3m");
    const { applicationId } = await manualApplication(s);
    const before = await readApp(s, applicationId);
    const overridesOf = () => s.t.run((ctx) => ctx.db.query("financeApplicationOverrides").collect());
    const overridesBefore = (await overridesOf()).length;
    const placeholders = [
      "Other provider", "  other PROVIDER  ", "جهة أخرى", "  جهة أخرى ",
      "Others (Manual)", "جهة أخرى (يدوي)",
    ];
    for (const placeholder of placeholders) {
      expect(await refusalOf(enterLetter(s, applicationId, { financierName: placeholder }, NO_DEPOSIT))).toMatch(/placeholder/i);
    }
    const after = await readApp(s, applicationId);
    expect(after?.manualApproval).toBeUndefined();
    expect(after?.approvedDealerPurchaseAmountMinor).toBeUndefined();
    expect(after).toEqual(before);
    expect(await overridesOf()).toHaveLength(overridesBefore);

    // Control: a real name is still accepted (the other L-tests use LETTER_NAME; this proves it on the same row).
    await enterLetter(s, applicationId, { financierName: "Custom Bank" }, NO_DEPOSIT);
    expect((await readApp(s, applicationId))?.manualApproval?.financierName).toBe("Custom Bank");
  });
});
