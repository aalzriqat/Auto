import { expect, test } from "vitest";
import { withFrozenScheduler } from "../test-utils/outboxWork";
import { approveVoid, entireDatabase, fixture, posted, request } from "../test-utils/openingBalanceScrum850Fixture";

// SCRUM-968 round 8: an approval records the opening deposit rows its terms counted (`openingDepositIds`). The void reads it through the
// generic reference scan, in EVERY status: the live-approval lock (assertCashBalanceTermsNotLocked) covers only live approvals, and a
// CANCELLED or CONSUMED approval still names the deposit it counted.
async function approvalNamingTheOpeningDepositPreventsVoid(status: "APPROVED" | "CANCELLED" | "CONSUMED") {
  return withFrozenScheduler(async () => {
  const s = await fixture(true);
  const draftId = await posted(s);
  await request(s, draftId);
  await s.t.run(async (ctx) => {
    const deposit = await ctx.db.query("deposits").first();
    const vehicle = await ctx.db.query("vehicles").first();
    if (!deposit || !vehicle) throw new Error("Missing opening deposit or vehicle");
    const quoteId = await ctx.db.insert("quotes", {
      orgId: s.orgId, customerId: s.customerId, vehicleId: vehicle._id, vehiclePrice: 1, downPayment: 0, termMonths: 1, status: "ACCEPTED", createdBy: s.ownerId, createdAt: Date.now(),
    } as never);
    const applicationId = await ctx.db.insert("financeApplications", { orgId: s.orgId, quoteId, customerId: s.customerId, vehicleId: vehicle._id, salespersonId: s.ownerId, status: "APPROVED", createdAt: Date.now(), updatedAt: Date.now() } as never);
    await ctx.db.insert("cashSaleBalanceApprovals", {
      orgId: s.orgId, subjectKind: "APPLICATION", applicationId, quoteId, customerId: s.customerId, vehicleId: vehicle._id, currency: "JOD",
      invoiceMinor: 1, quoteDepositMinor: 0, openingDepositMinor: 1, openingDepositIds: [deposit._id], appliedMinor: 1, balanceMinor: 0,
      promisedDate: Date.now(), termsFingerprint: "s968", reason: "Synthetic", status, requestedBy: s.ownerId, requestedAt: Date.now(),
      idempotencyKey: "s968-approval",
    });
  });
  const before = await entireDatabase(s);
  await expect(s.reviewer.mutation(approveVoid, { orgId: s.orgId, draftId })).rejects.toThrow(/OPENING_VOID_CONFLICT/);
  expect(await entireDatabase(s)).toEqual(before);
  });
}
test("SCRUM-968 a live approval that names an opening deposit prevents the void", () => approvalNamingTheOpeningDepositPreventsVoid("APPROVED"));
test("SCRUM-968 a cancelled approval that still names an opening deposit prevents the void", () => approvalNamingTheOpeningDepositPreventsVoid("CANCELLED"));
test("SCRUM-968 a consumed approval that still names an opening deposit prevents the void", () => approvalNamingTheOpeningDepositPreventsVoid("CONSUMED"));
