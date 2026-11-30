/**
 * Shared fixture of the manual-finance-company ("Other") suites (SCRUM-27, SCRUM-1067): a seeded dealership, a
 * manual application, the letter, the finishing steps and the journal readers. Moved out of
 * convex/manualFinanceSettlement.test.ts, which may only shrink (guardrails); nothing in it changed.
 *
 * A suite passes its own `import.meta.glob("./**\/*.ts")` of the convex tree to `registerConvexModules`, because a glob
 * resolves relative to the file that writes it. Each suite keeps its own `vi.mock("./rateLimit", ...)`.
 */
import { convexTestWithComponents, registerHandover, recordReconciledZeroCost } from "./convexTest";
import schema from "../convex/schema";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { deriveForwardState } from "../convex/utils/financeCompanyForward";
import { economicsStamp } from "../convex/utils/financingEconomics";
import { insertReceiptBank, payForwardBeforeFinalize } from "./financedDealFixture";
import { seedBank } from "./bankFixture";

type ConvexModules = Parameters<typeof convexTestWithComponents>[1];
let modules: ConvexModules | undefined;
export function registerConvexModules(map: ConvexModules): void {
  modules = map;
}
function convexModules(): ConvexModules {
  if (modules === undefined) throw new Error("Call registerConvexModules(import.meta.glob(...)) before seeding.");
  return modules;
}

export const ALL_PERMS = [
  "create:sales", "view:sales", "edit:sales",
  "view:vehicles", "create:vehicles", "edit:vehicles",
  "view:customers", "create:customers",
  "approve:requests",
  "view:finance_applications", "create:finance_application",
  "review:finance_application", "approve:finance_application",
  "manage:supplier_settlement", "cancel:closed_deal", "confirm:finance_disbursement",
  "verify:finance_documents", "register:vehicle_handover",
  "register:expected_payment",
  "manage:finance", "view:finance",
  "view:commissions", "manage:commissions",
  "view:reports", "manage:settings",
];
export const MANAGER_PERMS = ALL_PERMS.filter((p) => p !== "view:finance" && p !== "manage:finance");
export const SALES_PERMS = ALL_PERMS.filter(
  (p) => !["manage:supplier_settlement", "cancel:closed_deal", "confirm:finance_disbursement", "view:finance", "manage:finance", "approve:finance_application"].includes(p)
);
export const ACCOUNTANT_PERMS = ["view:finance", "manage:finance", "view:finance_applications", "view:reports"];

export const G = 12_500_000; // minor units, JOD (3 decimals)
export const SCALE = 1_000;
export const LETTER_NAME = "Al-Ameen Islamic Finance";

/** H = held deposit, S = what the letter says the dealership sends. C = S - H. */
export const CASES = [
  { name: "deposit held and dealership sends more (C > 0)", H: 200_000, S: 1_575_000 },
  { name: "dealership sends exactly the deposit (C = 0)", H: 200_000, S: 200_000 },
  { name: "no deposit and the letter says 0", H: 0, S: 0 },
] as const;
export type Case = (typeof CASES)[number];

export async function seedDealership(tag: string) {
  const t = convexTestWithComponents(schema, convexModules());
  const orgId = await t.run((ctx) => ctx.db.insert("organizations", { name: `S27 ${tag}`, createdAt: Date.now() }));
  await t.run((ctx) =>
    ctx.db.insert("subscriptions", { orgId, plan: "professional", status: "active", createdAt: Date.now(), updatedAt: Date.now() })
  );
  const mkUser = async (suffix: string, perms: string[], owner: boolean) => {
    const userId = await t.run((ctx) =>
      ctx.db.insert("users", { clerkId: `${tag}_${suffix}`, email: `${tag}.${suffix}@example.com`, name: suffix })
    );
    const roleId = await t.run((ctx) =>
      ctx.db.insert("roles", { orgId, name: suffix.toUpperCase(), permissions: perms, ...(owner ? { isSystemOwnerRole: true } : {}) })
    );
    await t.run((ctx) => ctx.db.insert("memberships", { orgId, userId, roleId }));
    return { userId, as: t.withIdentity({ subject: `${tag}_${suffix}`, clerkId: `${tag}_${suffix}` }) };
  };
  const owner = await mkUser("owner", ALL_PERMS, true);
  const approver = await mkUser("appr", ALL_PERMS, true);
  const manager = await mkUser("mgr", MANAGER_PERMS, false);
  const sales = await mkUser("sales", SALES_PERMS, false);
  const accountant = await mkUser("acct", ACCOUNTANT_PERMS, false);
  await t.run((ctx) =>
    ctx.db.insert("orgSettings", { orgId, currency: "JOD", currencySymbol: "JD", enabledPaymentTypes: ["CASH", "BANK_TRANSFER"] })
  );
  await owner.as.mutation(api.chartOfAccounts.initialize, { orgId });
  const fiscalYear = new Date().getUTCFullYear();
  await owner.as.mutation(api.accountingPeriods.create, {
    orgId,
    startDate: Date.UTC(fiscalYear, 0, 1),
    endDate: Date.UTC(fiscalYear, 11, 31, 23, 59, 59, 999),
    fiscalYear,
    periodNumber: 1,
  });
  const period = (await owner.as.query(api.accountingPeriods.list, { orgId }))[0];
  await owner.as.mutation(api.accountingPeriods.open, { orgId, periodId: period._id });

  const customerId = await t.run((ctx) => ctx.db.insert("customers", { orgId, firstName: "Buyer", lastName: tag }));
  const vehicleId = await t.run((ctx) =>
    ctx.db.insert("vehicles", {
      orgId, vin: `VIN27${tag}`, make: "Kia", model: "Sportage", year: 2024, mileage: 10,
      color: "Blue", fuelType: "Gasoline", transmission: "Automatic",
      sellingPrice: G / SCALE, status: "AVAILABLE", sourceType: "STOCK" as const, purchasePrice: 9_000,
    })
  );
  return { t, orgId, customerId, vehicleId, owner, approver, manager, sales, accountant, fiscalYear };
}
export type Seeded = Awaited<ReturnType<typeof seedDealership>>;

export function messageOf(error: unknown): string {
  const data = (error as { data?: unknown })?.data;
  if (typeof data === "object" && data !== null && typeof (data as { message?: unknown }).message === "string") {
    return (data as { message: string }).message;
  }
  return String(data ?? (error as Error)?.message ?? error);
}
export async function refusalOf(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
  } catch (error) {
    return messageOf(error);
  }
  return null;
}

/** A manual-finance-company application, APPROVED at the credit stage, nothing entered from the letter yet. */
export async function manualApplication(s: Seeded, as = s.owner.as, quoteLabel = "Other finance option") {
  const quoteId = await as.mutation(api.quotes.saveQuote, {
    orgId: s.orgId, customerId: s.customerId, vehicleId: s.vehicleId,
    vehiclePrice: G / SCALE, downPayment: 0, termMonths: 48,
    mode: "MANUAL_FINANCE_COMPANY", manualProviderName: quoteLabel,
    manualAdminFees: 0, manualProfitRate: 5,
  });
  const applicationId = await as.mutation(api.applications.createFromQuote, { orgId: s.orgId, quoteId });
  await s.owner.as.mutation(api.applications.updateStatus, { orgId: s.orgId, applicationId, status: "UNDER_REVIEW" });
  await s.approver.as.mutation(api.applications.updateStatus, { orgId: s.orgId, applicationId, status: "APPROVED" });
  return { applicationId, quoteId };
}

export const enterLetter = (
  s: Seeded,
  applicationId: Id<"financeApplications">,
  over: Partial<{ approvedAmountMinor: number; financierName: string; dealerSendsMinor: number }> & { as?: Seeded["owner"]["as"] } = {},
  c: Pick<Case, "S"> = { S: 1_575_000 }
) =>
  (over.as ?? s.approver.as).mutation(api.financingEconomics.recordManualFinanceApproval, {
    orgId: s.orgId,
    applicationId,
    approvedAmountMinor: over.approvedAmountMinor ?? G,
    financierName: over.financierName ?? LETTER_NAME,
    dealerSendsMinor: over.dealerSendsMinor ?? c.S,
  });

/** The finishing steps every finalizable manual deal shares: handover, expected payment, reconciled costs, deposit. No legal invoice (SCRUM-411): the server derives the consideration. */
export async function finishManualDeal(s: Seeded, applicationId: Id<"financeApplications">, c: Pick<Case, "H">) {
  await s.t.run((ctx) => ctx.db.patch(applicationId, { customerFirstPaymentMinor: c.H }));
  if (c.H > 0) {
    const app = await s.t.run((ctx) => ctx.db.get(applicationId));
    if (!app) throw new Error("The fixture application is missing.");
    await s.owner.as.mutation(api.deposits.create, {
      orgId: s.orgId, quoteId: app.quoteId, amount: c.H / SCALE, method: "CASH",
      idempotencyKey: `fixture-manual-deposit-${applicationId}`,
    });
  }
  await registerHandover(s.owner.as, api, s.orgId, applicationId);
  await s.owner.as.mutation(api.applications.registerExpectedPayment, {
    orgId: s.orgId, applicationId, method: "BANK_TRANSFER", expectedDate: Date.now(),
  });
  await recordReconciledZeroCost(s.owner.as, api, s.orgId, applicationId);
}

/** Ready to finalize: letter entered, then the finishing steps. */
export async function readyManualDeal(s: Seeded, c: Case) {
  const { applicationId, quoteId } = await manualApplication(s);
  await enterLetter(s, applicationId, {}, c);
  await finishManualDeal(s, applicationId, c);
  return { applicationId, quoteId };
}
/** Finalizes as is: refused while the payment to the finance company is owed and not on the books (SCRUM-411 P2-01). */
export const finalize = (s: Seeded, applicationId: Id<"financeApplications">) =>
  s.owner.as.mutation(api.applications.finalizeDeal, { idempotencyKey: crypto.randomUUID(), orgId: s.orgId, applicationId });

/** SCRUM-411 P2-01: pays S to the finance company BEFORE finalizing (null when nothing is owed), then finalizes. */
export async function payThenFinalize(s: Seeded, applicationId: Id<"financeApplications">) {
  const forwardId = await payForwardBeforeFinalize(s, s.owner.as, applicationId);
  await finalize(s, applicationId);
  return forwardId;
}

/** Takes a recorded payment back (recorded in error), before the transfer is confirmed. */
export const takeForwardBack = (s: Seeded, applicationId: Id<"financeApplications">, forwardId: Id<"financeCompanyForwards">) =>
  s.owner.as.mutation(api.financeCompanyForward.reverseFinanceCompanyForward, {
    orgId: s.orgId, applicationId, forwardId, reason: "Recorded in error.", idempotencyKey: crypto.randomUUID(),
  });

export async function finalizedManualDeal(tag: string, c: Case) {
  const s = await seedDealership(tag);
  const { applicationId } = await readyManualDeal(s, c);
  const forwardId = await payThenFinalize(s, applicationId);
  return { s, applicationId, forwardId };
}

export const GAP = 1_000_000; // OR-12: the company approves G - GAP, so the sale price exceeds the letter by GAP
export const NO_DEPOSIT = { S: 0, H: 0 } as const;

/** A manual deal whose letter is GAP below the sale price, optionally with the gap already split (customer cash, or dealer absorbs). */
export async function shortfallDeal(tag: string, split: "CASH" | "ABSORB" | null) {
  const s = await seedDealership(tag);
  const { applicationId } = await manualApplication(s);
  await enterLetter(s, applicationId, { approvedAmountMinor: G - GAP }, NO_DEPOSIT);
  if (split !== null) {
    const app = await s.t.run((ctx) => ctx.db.get(applicationId));
    await s.approver.as.mutation(api.financingEconomics.resolveAppraisalGap, {
      orgId: s.orgId, applicationId,
      economicsStamp: economicsStamp(app!),
      customerGapShareMinor: split === "CASH" ? GAP : 0,
      dealerGapShareMinor: split === "ABSORB" ? GAP : 0,
      customerGapCashToDealerMinor: split === "CASH" ? GAP : 0,
      customerGapInstallmentToDealerMinor: 0,
      customerGapToFinanceCompanyMinor: 0,
    });
  }
  return { s, applicationId };
}
export const record = (
  s: Seeded,
  applicationId: Id<"financeApplications">,
  c: Pick<Case, "S">,
  over: Partial<{ expectedAmountMinor: number; idempotencyKey: string }> = {},
  as = s.owner.as
) =>
  seedBank(s.t, s.orgId).then((bankAccountId) =>
    as.mutation(api.financeCompanyForward.recordFinanceCompanyForward, {
      orgId: s.orgId, applicationId, method: "BANK_TRANSFER", bankAccountId, paidAt: Date.now(),
      expectedAmountMinor: over.expectedAmountMinor ?? c.S,
      idempotencyKey: over.idempotencyKey ?? crypto.randomUUID(),
    })
  );

export const confirmTransfer = (s: Seeded, applicationId: Id<"financeApplications">, amount = G) =>
  insertReceiptBank(s).then((bankAccountId) =>
    s.owner.as.mutation(api.applications.confirmDisbursement, {
      orgId: s.orgId, applicationId, disbursedAmountMinor: amount, idempotencyKey: crypto.randomUUID(), bankAccountId,
    })
  );

export async function netByAccount(s: Seeded, eventType: string) {
  return await s.t.run(async (ctx) => {
    const events = (await ctx.db.query("accountingEvents").withIndex("by_org", (q) => q.eq("orgId", s.orgId)).collect()).filter(
      (e) => e.eventType === eventType && e.status !== "REVERSED"
    );
    const net = new Map<string, number>();
    for (const event of events) {
      const entries = await ctx.db.query("journalEntries").withIndex("by_org", (q) => q.eq("orgId", s.orgId)).collect();
      for (const entry of entries.filter((e) => e.accountingEventId === event._id)) {
        const lines = await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", entry._id)).collect();
        for (const line of lines) {
          const account = await ctx.db.get(line.accountId);
          const key = account?.systemKey ?? String(line.accountId);
          net.set(key, (net.get(key) ?? 0) + line.debitMinor - line.creditMinor);
        }
      }
    }
    return Object.fromEntries(net) as Record<string, number>;
  });
}

/** Every journal line on the finance-company receivable/payable accounts, with the payer identity it carries. */
export const financeLines = (s: Seeded) =>
  s.t.run(async (ctx) => {
    const out: { systemKey: string; payerNameSnapshot?: string; financeCompanyId?: string }[] = [];
    for (const line of await ctx.db.query("journalLines").collect()) {
      if (line.orgId !== s.orgId) continue;
      const account = await ctx.db.get(line.accountId);
      if (
        account?.systemKey === "ACCOUNTS_RECEIVABLE_FINANCE_COMPANIES" ||
        account?.systemKey === "ACCOUNTS_PAYABLE_FINANCE_COMPANIES"
      ) {
        const l = line as { payerNameSnapshot?: string; financeCompanyId?: string };
        out.push({ systemKey: account.systemKey, payerNameSnapshot: l.payerNameSnapshot, financeCompanyId: l.financeCompanyId });
      }
    }
    return out;
  });

export const proofOf = (s: Seeded, applicationId: Id<"financeApplications">) =>
  s.t.run(async (ctx) => deriveForwardState(ctx, (await ctx.db.get(applicationId))!));

export function codeOf(error: unknown): string | null {
  const data = (error as { data?: unknown })?.data;
  if (typeof data === "object" && data !== null && typeof (data as { code?: unknown }).code === "string") {
    return (data as { code: string }).code;
  }
  return null;
}
export async function refusalCodeOf(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
  } catch (error) {
    return codeOf(error) ?? `UNCODED: ${messageOf(error)}`;
  }
  return null;
}
export const readApp = (s: Seeded, id: Id<"financeApplications">) => s.t.run((ctx) => ctx.db.get(id));

/** A manual application that is only submitted (not approved at credit stage yet). */
export async function unapprovedManualApplication(s: Seeded) {
  const quoteId = await s.owner.as.mutation(api.quotes.saveQuote, {
    orgId: s.orgId, customerId: s.customerId, vehicleId: s.vehicleId,
    vehiclePrice: G / SCALE, downPayment: 0, termMonths: 48,
    mode: "MANUAL_FINANCE_COMPANY", manualProviderName: "Other finance option", manualAdminFees: 0, manualProfitRate: 5,
  });
  return await s.owner.as.mutation(api.applications.createFromQuote, { orgId: s.orgId, quoteId });
}

/** Handover, expected payment and the reconciled-cost step, with no direct database write. */
export async function finishWithoutPatches(s: Seeded, applicationId: Id<"financeApplications">) {
  await registerHandover(s.owner.as, api, s.orgId, applicationId);
  await s.owner.as.mutation(api.applications.registerExpectedPayment, {
    orgId: s.orgId, applicationId, method: "BANK_TRANSFER", expectedDate: Date.now(),
  });
  await recordReconciledZeroCost(s.owner.as, api, s.orgId, applicationId);
}
