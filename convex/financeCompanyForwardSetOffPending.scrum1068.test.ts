/**
 * SCRUM-1068 D13 - the cockpit carries the pending set-off request, for the two doors' permission pair only.
 *
 * Evidence boundary: convex-test only - repository behaviour, not the Convex runtime and not production data.
 */
import { describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import { FORWARD, approveSetOff, cancelSetOffRequest, dueSetOffDeal, requestSetOff } from "../test-utils/financeSetOffFixture";

vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }), check: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

const MODULES = import.meta.glob("./**/*.ts");

type Deal = Awaited<ReturnType<typeof dueSetOffDeal>>;
type Viewer = Deal["s"]["owner"]["as"];

const cockpitAs = (d: Deal, as: Viewer) => as.query(api.applications.dealCockpit, { orgId: d.s.orgId, applicationId: d.applicationId });

describe("SCRUM-1068 D13 - pending request read on the cockpit", () => {
  test("null when there is no request, and the forward due F is on the cockpit for the same viewer", async () => {
    const d = await dueSetOffDeal("p1", MODULES);
    const deal = await cockpitAs(d, d.s.owner.as);
    expect(deal?.pendingForwardSetOff).toBeNull();
    expect(deal?.money?.forward.dueMinor).toBe(FORWARD);
  });

  test("the object when one is PENDING, naming the requester", async () => {
    const d = await dueSetOffDeal("p2", MODULES);
    const requestId = await requestSetOff(d.s, d.applicationId, { advice: "FC-ADVICE-P2", reason: "Net funding per advice." });
    const row = await d.s.t.run((ctx) => ctx.db.get(requestId));
    const owner = await d.s.t.run((ctx) => ctx.db.get(d.s.owner.userId));
    const deal = await cockpitAs(d, d.s.approver.as);
    expect(deal?.pendingForwardSetOff).toEqual({
      requestId,
      amountMinor: FORWARD,
      currency: row!.currency,
      adviceReference: "FC-ADVICE-P2",
      reason: "Net funding per advice.",
      requestedByName: owner!.name,
      requestedAt: row!.requestedAt,
      viewerIsRequester: false,
    });
  });

  test("null after the request is approved, and after it is cancelled", async () => {
    const approvedDeal = await dueSetOffDeal("p3", MODULES);
    await approveSetOff(approvedDeal.s, await requestSetOff(approvedDeal.s, approvedDeal.applicationId));
    expect((await cockpitAs(approvedDeal, approvedDeal.s.owner.as))?.pendingForwardSetOff).toBeNull();

    const cancelledDeal = await dueSetOffDeal("p4", MODULES);
    await cancelSetOffRequest(cancelledDeal.s, await requestSetOff(cancelledDeal.s, cancelledDeal.applicationId));
    expect((await cockpitAs(cancelledDeal, cancelledDeal.s.owner.as))?.pendingForwardSetOff).toBeNull();
  });

  test("viewerIsRequester is true for the requester and false for another person", async () => {
    const d = await dueSetOffDeal("p5", MODULES);
    await requestSetOff(d.s, d.applicationId, { as: d.s.second.as });
    expect((await cockpitAs(d, d.s.second.as))?.pendingForwardSetOff?.viewerIsRequester).toBe(true);
    expect((await cockpitAs(d, d.s.owner.as))?.pendingForwardSetOff?.viewerIsRequester).toBe(false);
    expect((await cockpitAs(d, d.s.approver.as))?.pendingForwardSetOff?.viewerIsRequester).toBe(false);
  });

  test("null for a viewer without the permission pair, even though the request exists", async () => {
    const d = await dueSetOffDeal("p6", MODULES);
    await requestSetOff(d.s, d.applicationId);
    expect((await cockpitAs(d, d.s.plain.as))?.pendingForwardSetOff).toBeNull();

    // View finance but not the confirm permission, and the reverse.
    const roleless = await d.s.t.run(async (ctx) => {
      const make = async (tag: string, permissions: string[]) => {
        const clerkId = `p6_${tag}`;
        const userId = await ctx.db.insert("users", { clerkId, email: `${clerkId}@example.com`, name: tag });
        const roleId = await ctx.db.insert("roles", { orgId: d.s.orgId, name: `P6_${tag}`, permissions });
        await ctx.db.insert("memberships", { orgId: d.s.orgId, userId, roleId });
        return clerkId;
      };
      return {
        viewOnly: await make("viewonly", ["view:sales", "view:finance"]),
        confirmOnly: await make("confirmonly", ["view:sales", "confirm:finance_disbursement"]),
      };
    });
    for (const clerkId of [roleless.viewOnly, roleless.confirmOnly]) {
      const as = d.s.t.withIdentity({ subject: clerkId, clerkId });
      expect((await cockpitAs(d, as))?.pendingForwardSetOff).toBeNull();
    }
  });

  test("another organization's request never shows", async () => {
    const d = await dueSetOffDeal("p7", MODULES);
    await d.s.t.run(async (ctx) => {
      const otherOrgId = await ctx.db.insert("organizations", { name: "Other dealership", createdAt: Date.now() });
      await ctx.db.insert("financeCompanyForwardSetOffRequests", {
        orgId: otherOrgId,
        applicationId: d.applicationId,
        status: "PENDING",
        amountMinor: FORWARD,
        currency: "JOD",
        adviceReference: "FOREIGN",
        reason: "foreign",
        idempotencyKey: "p7-foreign",
        requestedBy: d.s.owner.userId,
        requestedAt: Date.now(),
      });
    });
    expect((await cockpitAs(d, d.s.owner.as))?.pendingForwardSetOff).toBeNull();
  });
});
