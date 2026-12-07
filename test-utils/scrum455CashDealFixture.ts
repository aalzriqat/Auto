/**
 * SCRUM-455 PR 1: a dealership that runs a REAL cash deal beside a financed one, through public doors only.
 *
 * One organization (JOD, 3 decimals) from `seedFinancedDealership`: two owner-status identities (`owner`, `approver`), a
 * default-template SALES user (given `create:sales` and `view:cost_price`, which the default SALES template lacks) and a
 * default-template MANAGER. The cash deal is opened from a CASH quote by the SALES user, paid in full by deposit, reviewed
 * and approved by the MANAGER, closed out with the no-cost declaration (SALES) and its confirmation (MANAGER), its expected
 * payment registered and its vehicle handed over - exactly the chain the ADR names. No status, stage or date is patched,
 * except where a test says so for the clock (the parity suite fakes `Date`).
 */
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { ALL_PERMISSIONS, DEFAULT_ROLE_TEMPLATES, PERMISSIONS } from "../convex/utils/permissions";
import { registerHandover } from "./convexTest";
import { seedFinancedDealership } from "./financedDealFixture";

const template = (name: string): string[] => [...(DEFAULT_ROLE_TEMPLATES.find((role) => role.name === name)?.permissions ?? [])];

/** The default SALES template cannot open a cash deal (`create:sales`) or complete a standalone sale; production's salespeople hold both. */
export const SALES_PERMS = [...new Set([...template("SALES"), PERMISSIONS.CREATE_SALES, PERMISSIONS.VIEW_COST_PRICE])];
export const MANAGER_PERMS = template("MANAGER");

export const CASH_PRICE_JOD = 12_500;
export const CASH_COST_JOD = 9_000;

export async function seedCashDealership(tag: string, modules: Record<string, () => Promise<unknown>>) {
  const s = await seedFinancedDealership(tag, {
    modules, ownerPerms: ALL_PERMISSIONS, label: "S455", vinPrefix: "VIN455F", commissionMode: "AUTO_MEMBER",
    actors: { sales: SALES_PERMS, manager: MANAGER_PERMS },
  });
  await s.t.run(async (ctx) => {
    const membership = (await ctx.db.query("memberships").collect()).find((row) => row.userId === s.actors.sales.userId);
    if (membership) await ctx.db.patch(membership._id, { commissionRate: 5 });
  });
  return s;
}
export type CashDealership = Awaited<ReturnType<typeof seedCashDealership>>;

/** One more showroom-owned car, for a second deal in the same organization. */
export function addStockCar(s: Pick<CashDealership, "t" | "orgId">, vin: string) {
  return s.t.run((ctx) =>
    ctx.db.insert("vehicles", {
      orgId: s.orgId, vin, make: "Toyota", model: "Camry", year: 2024, mileage: 0, color: "White", fuelType: "Petrol",
      transmission: "Automatic", sellingPrice: CASH_PRICE_JOD, status: "AVAILABLE", sourceType: "STOCK", purchasePrice: CASH_COST_JOD,
      landedCostTotal: 0,
    } as never)
  );
}

/** A CASH quote for `vehicleId`, paid in full by deposit (the pilot procedure), saved by the SALES user. */
export async function cashQuotePaidInFull(s: CashDealership, vehicleId: Id<"vehicles">) {
  const quoteId = await s.actors.sales.as.mutation(api.quotes.saveQuote, {
    orgId: s.orgId, customerId: s.customerId, vehicleId, vehiclePrice: CASH_PRICE_JOD, downPayment: 0, termMonths: 0, mode: "CASH",
  });
  await s.owner.as.mutation(api.deposits.create, {
    orgId: s.orgId, quoteId, amount: CASH_PRICE_JOD, method: "CASH", idempotencyKey: crypto.randomUUID(),
  });
  return quoteId;
}

/** The deal exactly as the SALES user opens it: `applications.createFromQuote` on a CASH quote. */
export async function openCashDeal(s: CashDealership, vehicleId: Id<"vehicles">) {
  const quoteId = await cashQuotePaidInFull(s, vehicleId);
  const applicationId = await s.actors.sales.as.mutation(api.applications.createFromQuote, { orgId: s.orgId, quoteId });
  return { quoteId, applicationId };
}

/** Review then approval, by a MANAGER other than the salesperson (the existing self-approval rule is unchanged). */
export async function approveByManager(s: CashDealership, applicationId: Id<"financeApplications">) {
  await s.actors.manager.as.mutation(api.applications.updateStatus, { orgId: s.orgId, applicationId, status: "UNDER_REVIEW" });
  await s.actors.manager.as.mutation(api.applications.updateStatus, { orgId: s.orgId, applicationId, status: "APPROVED" });
}

/** From APPROVED to ready: the no-cost closeout (SALES declares, MANAGER confirms), the expected payment, the handover. */
export async function readyToFinalize(s: CashDealership, applicationId: Id<"financeApplications">) {
  const args = { orgId: s.orgId, applicationId };
  const expectedVersion = await s.actors.sales.as.mutation(api.cashDealCloseout.declareNoCosts, args);
  await s.actors.manager.as.mutation(api.cashDealCloseout.confirmNoCosts, { ...args, expectedVersion });
  await s.actors.sales.as.mutation(api.applications.registerExpectedPayment, { ...args, method: "CASH", expectedDate: Date.now() });
  await registerHandover(s.actors.sales.as, api, s.orgId, applicationId);
}

export const finalizeByManager = (s: CashDealership, applicationId: Id<"financeApplications">) =>
  s.actors.manager.as.mutation(api.applications.finalizeDeal, { orgId: s.orgId, applicationId, idempotencyKey: crypto.randomUUID() });

/** The code a refused call carries (`ConvexError({ code })`), or the text of an uncoded one; null when the call succeeded. */
export async function refusalOf(call: Promise<unknown>): Promise<{ code?: string; message: string } | null> {
  try {
    await call;
  } catch (error) {
    const data = (error as { data?: unknown }).data;
    if (data && typeof data === "object" && "code" in data) {
      const { code, message } = data as { code: string; message?: string };
      return { code, message: message ?? "" };
    }
    return { message: typeof data === "string" ? data : error instanceof Error ? error.message : String(error) };
  }
  return null;
}

/** The deal's live stage and every stage state, as the cockpit serves them. */
export async function railOf(s: CashDealership, applicationId: Id<"financeApplications">, as = s.actors.manager.as) {
  const view = await as.query(api.applications.dealCockpit, { orgId: s.orgId, applicationId });
  if (!view) throw new Error("The cockpit did not load the deal");
  const states = Object.fromEntries(view.stages.map((stage) => [stage.key, stage.state])) as Record<string, string>;
  const live = view.stages.find((stage) => stage.state === "CURRENT" || stage.state === "BLOCKED")?.key;
  return { view, states, live };
}
