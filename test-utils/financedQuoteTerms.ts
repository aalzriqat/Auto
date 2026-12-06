import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import type { MutationCtx } from "../convex/_generated/server";

type Runner = { run<R>(fn: (ctx: MutationCtx) => Promise<R>): Promise<R> };

/**
 * SCRUM-455: a lender decides a finance application, so a test that REJECTS one needs a real financed quote (a company-less, mode-less
 * quote is a cash deal, and a cash deal cannot be rejected). Spread the result into `quotes.saveQuote`; the application is then created
 * by the public `applications.createFromQuote` door as a CONFIGURED_FINANCE_COMPANY deal.
 */
export async function financedQuoteTerms(t: Runner, orgId: Id<"organizations">, totalFinancedAmount: number) {
  const companyId = await financedCompanyId(t, orgId);
  const statusId = await t.run((ctx) => ctx.db.insert("orgCustomerStatuses", { orgId, label: "Eligible", isActive: true, order: 1 }));
  return { mode: "CONFIGURED_FINANCE_COMPANY" as const, companyId, customerEligibilityStatusIds: [statusId], totalFinancedAmount };
}

/** A finance company in the organization, for a test row that is seeded directly and must name one. */
export function financedCompanyId(t: Runner, orgId: Id<"organizations">) {
  return t.run((ctx) =>
    ctx.db.insert("financeCompanies", {
      orgId, name: "Jordan Auto Finance", profitRate: 5, maxTermMonths: 60, gracePeriodMonths: 0, isActive: true, defaultLtvPercent: 100, adminFees: 0,
    })
  );
}

/** A financed single-vehicle quote saved through the public door by `asUser`, financed in full except for the down payment. */
export async function financedQuote(
  t: Runner,
  asUser: { mutation: (...args: never[]) => Promise<unknown> },
  q: { orgId: Id<"organizations">; customerId: Id<"customers">; vehicleId: Id<"vehicles">; price: number; down?: number },
): Promise<Id<"quotes">> {
  const down = q.down ?? 0;
  const mutate = asUser.mutation as unknown as (ref: typeof api.quotes.saveQuote, args: Record<string, unknown>) => Promise<Id<"quotes">>;
  return await mutate(api.quotes.saveQuote, {
    orgId: q.orgId, customerId: q.customerId, vehicleId: q.vehicleId, vehiclePrice: q.price, downPayment: down, termMonths: 48,
    ...(await financedQuoteTerms(t, q.orgId, q.price - down)),
  });
}