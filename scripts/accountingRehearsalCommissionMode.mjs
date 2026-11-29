// SCRUM-778 (owner ruling c23819): an organisation that never stored a commission mode is MANUAL, so the S853
// rehearsal first proves the real backend reads MANUAL, then makes the explicit owner opt-in its premise needs.
// The case's `finally` keeps AUTO selected on purpose: its unpaid accrual must refuse a switch back to MANUAL.
export async function chooseAutomaticCommission({ ownerMust, orgId, expectEqual }) {
  expectEqual(await ownerMust("query", "orgSettings:getCommissionMode", { orgId }), "MANUAL", "S853 initial effective policy");
  await ownerMust("mutation", "orgSettings:setCommissionMode", { orgId, commissionMode: "AUTO_MEMBER" });
  expectEqual(await ownerMust("query", "orgSettings:getCommissionMode", { orgId }), "AUTO_MEMBER", "S853 explicit automatic policy");
}