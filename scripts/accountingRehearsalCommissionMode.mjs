// SCRUM-778 (owner ruling SCRUM-778 c23819): an organisation that never stored a commission mode is MANUAL.
// S853 proves that on the real backend, then makes the explicit owner opt-in its premise needs.
export async function chooseAutomaticCommission({ ownerMust, orgId, expectEqual, fail }) {
  const initial = await ownerMust("query", "orgSettings:getCommissionMode", { orgId });
  if (initial !== "MANUAL") fail("S853 initial effective policy: expected MANUAL, got " + initial);
  await ownerMust("mutation", "orgSettings:setCommissionMode", { orgId, commissionMode: "AUTO_MEMBER" });
  expectEqual(await ownerMust("query", "orgSettings:getCommissionMode", { orgId }), "AUTO_MEMBER", "S853 explicit automatic policy");
}
