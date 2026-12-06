import type { Id } from "../convex/_generated/dataModel";
import type { MutationCtx } from "../convex/_generated/server";

/**
 * SCRUM-455: a lender decides a finance application, so a test that REJECTS one needs a real financed quote (a company-less, mode-less
 * quote is a cash deal, and a cash deal cannot be rejected). Spread the result into `quotes.saveQuote`; the application is then created
 * by the public `applications.createFromQuote` door as a CONFIGURED_FINANCE_COMPANY deal.
 */
export async function financedQuoteTerms(
  t: { run<R>(fn: (ctx: MutationCtx) => Promise<R>): Promise<R> },
  orgId: Id<"organizations">,
  totalFinancedAmount: number,
) {
  const companyId = await t.run((ctx) =>
    ctx.db.insert("financeCompanies", {
      orgId, name: "Jordan Auto Finance", profitRate: 5, maxTermMonths: 60, gracePeriodMonths: 0, isActive: true, defaultLtvPercent: 100, adminFees: 0,
    })
  );
  const statusId = await t.run((ctx) => ctx.db.insert("orgCustomerStatuses", { orgId, label: "Eligible", isActive: true, order: 1 }));
  return { mode: "CONFIGURED_FINANCE_COMPANY" as const, companyId, customerEligibilityStatusIds: [statusId], totalFinancedAmount };
}