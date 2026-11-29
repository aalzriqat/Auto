// The harness on main also runs against candidate backends of pull requests. SCRUM-778 flips the unset-org
// default from AUTO_MEMBER to MANUAL, so the initial effective mode may be either; the S853 rehearsal then
// opts in to AUTO_MEMBER explicitly through the owner door. SCRUM-778's own change then tightens this acceptance to MANUAL only.
export async function chooseAutomaticCommission({ ownerMust, orgId, expectEqual, fail }) {
  const initial = await ownerMust("query", "orgSettings:getCommissionMode", { orgId });
  if (initial !== "MANUAL" && initial !== "AUTO_MEMBER") {
    fail("S853 initial effective policy: expected MANUAL or AUTO_MEMBER, got " + initial);
  }
  await ownerMust("mutation", "orgSettings:setCommissionMode", { orgId, commissionMode: "AUTO_MEMBER" });
  expectEqual(await ownerMust("query", "orgSettings:getCommissionMode", { orgId }), "AUTO_MEMBER", "S853 explicit automatic policy");
}
