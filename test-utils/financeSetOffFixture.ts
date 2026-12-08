import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { C, G, H, finalizeThenTakeForwardBack, insertReceiptBank, readyDeal, seedFinancedDealership } from "./financedDealFixture";

/**
 * SCRUM-1068 - shared seeding for the finance-company forward SET-OFF suites. The deal is the owner's worked
 * example (G = 12,500 approved, H + C = 1,575 owed onward): paid, finalized, then the cash payment taken back,
 * so a CLOSED v3 deal owes the finance company F again and a set-off may settle it. The finance company then
 * remits only G - F.
 */
export { C, G, H };
export const FORWARD = H + C; // F = 1,575,000
export const RECEIPT = G - FORWARD; // G - F = 10,925,000

export const SET_OFF_PERMS = [
  "create:sales", "view:sales", "edit:sales", "view:vehicles", "create:vehicles", "edit:vehicles",
  "view:customers", "create:customers", "approve:requests",
  "view:finance_applications", "create:finance_application", "review:finance_application", "approve:finance_application",
  "manage:supplier_settlement", "cancel:closed_deal", "confirm:finance_disbursement",
  "verify:finance_documents", "register:vehicle_handover", "register:expected_payment",
  "manage:finance", "view:finance", "view:commissions", "manage:commissions", "view:reports", "manage:settings",
];
/** Holds exactly the set-off door's own permissions - and is NOT an owner. */
const DOOR_PERMS = ["view:sales", "confirm:finance_disbursement", "view:finance", "view:finance_applications"];

export async function seedSetOffDealership(tag: string, modules: Record<string, () => Promise<unknown>>) {
  const s = await seedFinancedDealership(tag, {
    modules, ownerPerms: SET_OFF_PERMS, label: "S1068", vinPrefix: "VIN1068",
    actors: { second: DOOR_PERMS, plain: ["view:sales"] },
  });
  return { ...s, second: s.actors.second, plain: s.actors.plain };
}
export type SetOffSeed = Awaited<ReturnType<typeof seedSetOffDealership>>;

/** A CLOSED deal that owes the finance company F again (version 1 was paid in cash, then taken back). */
export async function dueSetOffDeal(tag: string, modules: Record<string, () => Promise<unknown>>) {
  const s = await seedSetOffDealership(tag, modules);
  const { applicationId } = await readyDeal(s);
  const cashForwardId = await finalizeThenTakeForwardBack(s, applicationId);
  return { s, applicationId, cashForwardId: cashForwardId! };
}

type Who = SetOffSeed["owner"]["as"];

export const requestSetOff = (
  s: SetOffSeed,
  applicationId: Id<"financeApplications">,
  over: Partial<{ as: Who; expected: number; advice: string; reason: string; key: string }> = {}
) =>
  (over.as ?? s.owner.as).mutation(api.financeCompanyForwardSetOff.requestFinanceCompanyForwardSetOff, {
    orgId: s.orgId, applicationId, expectedAmountMinor: over.expected ?? FORWARD,
    adviceReference: over.advice ?? "FC-ADVICE-1068", reason: over.reason ?? "Net funding per the settlement advice.",
    idempotencyKey: over.key ?? crypto.randomUUID(),
  });

export const approveSetOff = (
  s: SetOffSeed,
  requestId: Id<"financeCompanyForwardSetOffRequests">,
  over: Partial<{ as: Who; expected: number }> = {}
) =>
  (over.as ?? s.approver.as).mutation(api.financeCompanyForwardSetOff.approveFinanceCompanyForwardSetOff, {
    orgId: s.orgId, requestId, expectedAmountMinor: over.expected ?? FORWARD,
  });

export const cancelSetOffRequest = (s: SetOffSeed, requestId: Id<"financeCompanyForwardSetOffRequests">, as: Who = s.owner.as) =>
  as.mutation(api.financeCompanyForwardSetOff.cancelFinanceCompanyForwardSetOffRequest, { orgId: s.orgId, requestId });

/** Request (owner) then approve (the other owner-status identity): the set-off is on the books. */
export async function approvedSetOffDeal(tag: string, modules: Record<string, () => Promise<unknown>>) {
  const deal = await dueSetOffDeal(tag, modules);
  const requestId = await requestSetOff(deal.s, deal.applicationId);
  const approved = await approveSetOff(deal.s, requestId);
  return { ...deal, requestId, approved };
}

export const voidForward = (
  s: SetOffSeed,
  applicationId: Id<"financeApplications">,
  forwardId: Id<"financeCompanyForwards">,
  as: Who = s.owner.as
) =>
  as.mutation(api.financeCompanyForward.reverseFinanceCompanyForward, {
    orgId: s.orgId, applicationId, forwardId, reason: "Set off in error.", idempotencyKey: crypto.randomUUID(),
  });

export const receiveFromFinanceCompany = async (
  s: SetOffSeed,
  applicationId: Id<"financeApplications">,
  amount: number,
  bankAccountId?: Id<"bankAccounts">,
  expectedDisbursementVersion?: number
) =>
  s.owner.as.mutation(api.applications.confirmDisbursement, {
    orgId: s.orgId, applicationId, disbursedAmountMinor: amount, idempotencyKey: crypto.randomUUID(),
    bankAccountId: bankAccountId ?? (await insertReceiptBank(s)),
    ...(expectedDisbursementVersion === undefined ? {} : { expectedDisbursementVersion }),
  });

/** Net movement per system account across every POSTED, un-reversed event of a type, debit-positive. */
export async function netByAccount(s: SetOffSeed, eventType: string) {
  return await s.t.run(async (ctx) => {
    const events = (await ctx.db.query("accountingEvents").withIndex("by_org", (q) => q.eq("orgId", s.orgId)).collect()).filter(
      (e) => e.eventType === eventType && e.status === "POSTED"
    );
    const net: Record<string, number> = {};
    for (const event of events) {
      const entries = (await ctx.db.query("journalEntries").withIndex("by_org", (q) => q.eq("orgId", s.orgId)).collect()).filter(
        (e) => e.accountingEventId === event._id
      );
      for (const entry of entries) {
        for (const line of await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", entry._id)).collect()) {
          const account = await ctx.db.get(line.accountId);
          const key = account?.systemKey ?? String(line.accountId);
          net[key] = (net[key] ?? 0) + line.debitMinor - line.creditMinor;
        }
      }
    }
    return net;
  });
}

export const financeReceivableOf = (s: SetOffSeed, applicationId: Id<"financeApplications">) =>
  s.t.run((ctx) =>
    ctx.db
      .query("receivableDocuments")
      .withIndex("by_org_source", (q) => q.eq("orgId", s.orgId).eq("sourceType", "finance_application").eq("sourceId", applicationId))
      .unique()
  );

export const activeAllocationsOf = (s: SetOffSeed, receivableId: Id<"receivableDocuments">) =>
  s.t.run(async (ctx) =>
    (await ctx.db.query("paymentAllocations").withIndex("by_receivable", (q) => q.eq("receivableDocumentId", receivableId)).collect()).filter(
      (a) => a.status === "ACTIVE"
    )
  );

export const forwardRowsOf = (s: SetOffSeed, applicationId: Id<"financeApplications">) =>
  s.t.run(async (ctx) =>
    (await ctx.db.query("financeCompanyForwards").withIndex("by_org_application", (q) => q.eq("orgId", s.orgId).eq("applicationId", applicationId)).collect()).sort(
      (a, b) => a.version - b.version
    )
  );

export const paymentByKey = (s: SetOffSeed, key: string) =>
  s.t.run((ctx) =>
    ctx.db.query("canonicalPayments").withIndex("by_org_idempotency", (q) => q.eq("orgId", s.orgId).eq("idempotencyKey", key)).unique()
  );

/** A live finance-company cheque on file for the deal, face `amountMinor`, as the expected payment. */
export async function putFinanceCheque(
  s: SetOffSeed,
  applicationId: Id<"financeApplications">,
  amountMinor: number,
  chequeNumber = "CHQ-1068-1"
) {
  return await s.t.run(async (ctx) => {
    await ctx.db.patch(applicationId, { expectedPaymentMethod: "CHEQUE" });
    return await ctx.db.insert("postDatedCheques", {
      orgId: s.orgId, customerId: s.customerId, applicationId, originApplicationId: applicationId, drawerType: "FINANCE_COMPANY",
      financeCompanyId: s.companyId, amountMinor, currency: "JOD", bank: "Arab Bank", chequeNumber,
      chequeDate: Date.now(), amount: amountMinor / 1_000, status: "HELD", createdBy: s.owner.userId, createdAt: Date.now(), updatedAt: Date.now(),
    } as never);
  });
}

/**
 * The cheque as an operator puts it on file through the real doors: the expected payment is withdrawn first when one is
 * already registered, then a finance-company cheque of face G - F is registered. Returns the new cheque's id.
 */
export async function registerFinanceCheque(s: SetOffSeed, applicationId: Id<"financeApplications">, chequeNumber: string) {
  const app = await s.t.run((ctx) => ctx.db.get(applicationId));
  if (app?.expectedPaymentRegisteredAt || app?.expectedPaymentMethod) {
    await s.owner.as.mutation(api.applications.correctExpectedPayment, { orgId: s.orgId, applicationId, reason: "Replace the expected payment." });
  }
  await s.owner.as.mutation(api.applications.registerExpectedPayment, {
    orgId: s.orgId, applicationId, method: "CHEQUE", expectedDate: Date.now(), chequeDetails: { bank: "Arab Bank", chequeNumber },
    faceAmount: (RECEIPT / 1_000).toFixed(3),
  });
  const cheques = await s.t.run((ctx) => ctx.db.query("postDatedCheques").collect());
  return cheques.find((c) => c.applicationId === applicationId && c.chequeNumber === chequeNumber && c.status === "HELD")!._id;
}

/** Net debit-positive movement per system account across EVERY journal line of the org (zeroes dropped). */
export async function glNet(s: SetOffSeed) {
  return await s.t.run(async (ctx) => {
    const net: Record<string, number> = {};
    for (const entry of await ctx.db.query("journalEntries").withIndex("by_org", (q) => q.eq("orgId", s.orgId)).collect()) {
      for (const line of await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", entry._id)).collect()) {
        const account = await ctx.db.get(line.accountId);
        const key = account?.systemKey ?? String(line.accountId);
        net[key] = (net[key] ?? 0) + line.debitMinor - line.creditMinor;
      }
    }
    return Object.fromEntries(Object.entries(net).filter(([, value]) => value !== 0));
  });
}

/** Closes every accounting period, so nothing can post "now". */
export const closeEveryPeriod = (s: SetOffSeed) =>
  s.t.run(async (ctx) => {
    for (const period of await ctx.db.query("accountingPeriods").collect()) await ctx.db.patch(period._id, { status: "CLOSED" });
  });

/** Opens every accounting period again. */
export const openEveryPeriod = (s: SetOffSeed) =>
  s.t.run(async (ctx) => {
    for (const period of await ctx.db.query("accountingPeriods").collect()) await ctx.db.patch(period._id, { status: "OPEN" });
  });
