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
      viewerMayApprove: true,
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

/** A member of the deal's org holding `permissions`, optionally flagged as the system owner role. */
async function memberWith(d: Deal, tag: string, permissions: string[], ownerFlag: boolean): Promise<Viewer> {
  const clerkId = `p_${tag}`;
  await d.s.t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", { clerkId, email: `${clerkId}@example.com`, name: tag });
    const roleId = await ctx.db.insert("roles", { orgId: d.s.orgId, name: `P_${tag}`, permissions, isSystemOwnerRole: ownerFlag });
    await ctx.db.insert("memberships", { orgId: d.s.orgId, userId, roleId });
  });
  return d.s.t.withIdentity({ subject: clerkId, clerkId });
}

describe("SCRUM-1068 D13 - the owner branches and door parity (mutation-proof)", () => {
  test("an owner-flagged role whose stored permissions lack the pair requests through the door and is shown the request as the requester", async () => {
    const d = await dueSetOffDeal("q1", MODULES);
    const thinOwner = await memberWith(d, "thinowner", ["view:sales"], true);
    const requestId = await requestSetOff(d.s, d.applicationId, { as: thinOwner });
    const seen = (await cockpitAs(d, thinOwner))?.pendingForwardSetOff;
    expect(seen?.requestId).toBe(requestId);
    expect(seen?.viewerIsRequester).toBe(true);
    expect(seen?.viewerMayApprove).toBe(false);
  });

  test("the fixture owner who requested is told viewerIsRequester is true (no owner exemption from the second-person hint)", async () => {
    const d = await dueSetOffDeal("q2", MODULES);
    await requestSetOff(d.s, d.applicationId);
    expect((await cockpitAs(d, d.s.owner.as))?.pendingForwardSetOff?.viewerIsRequester).toBe(true);
  });

  test("cockpit visibility equals whether the cancel door accepts the role, over owner flag x confirm x view finance", async () => {
    const d = await dueSetOffDeal("q3", MODULES);
    let combo = 0;
    for (const ownerFlag of [true, false]) {
      for (const confirm of [true, false]) {
        for (const viewFinance of [true, false]) {
          combo += 1;
          const permissions = ["view:sales", ...(confirm ? ["confirm:finance_disbursement"] : []), ...(viewFinance ? ["view:finance"] : [])];
          const member = await memberWith(d, `combo${combo}`, permissions, ownerFlag);
          const requestId = await requestSetOff(d.s, d.applicationId);
          const visible = (await cockpitAs(d, member))?.pendingForwardSetOff !== null;
          const accepted = await cancelSetOffRequest(d.s, requestId, member).then(() => true, () => false);
          expect({ ownerFlag, confirm, viewFinance, visible }).toEqual({ ownerFlag, confirm, viewFinance, visible: accepted });
          expect(visible).toBe(ownerFlag || (confirm && viewFinance));
          if (!accepted) await cancelSetOffRequest(d.s, requestId);
        }
      }
    }
  });
});

describe("SCRUM-1068 D13 - viewerMayApprove repeats the approve door's own refusals", () => {
  test("true for the second person, false for the requester, and the door agrees with both", async () => {
    const d = await dueSetOffDeal("m1", MODULES);
    const requestId = await requestSetOff(d.s, d.applicationId);
    expect((await cockpitAs(d, d.s.approver.as))?.pendingForwardSetOff).toMatchObject({ viewerIsRequester: false, viewerMayApprove: true });
    expect((await cockpitAs(d, d.s.owner.as))?.pendingForwardSetOff).toMatchObject({ viewerIsRequester: true, viewerMayApprove: false });
    await expect(approveSetOff(d.s, requestId, { as: d.s.owner.as })).rejects.toThrow();
    await expect(approveSetOff(d.s, requestId, { as: d.s.approver.as })).resolves.toBeDefined();
  });

  test("a support session impersonating a second person still sees the request, but viewerMayApprove is false and the door refuses", async () => {
    const d = await dueSetOffDeal("m2", MODULES);
    const requestId = await requestSetOff(d.s, d.applicationId);
    expect((await cockpitAs(d, d.s.second.as))?.pendingForwardSetOff?.viewerMayApprove).toBe(true);
    await d.s.t.run(async (ctx) => {
      const membership = (await ctx.db
        .query("memberships")
        .withIndex("by_org_user", (q) => q.eq("orgId", d.s.orgId).eq("userId", d.s.second.userId))
        .unique())!;
      const grantId = await ctx.db.insert("impersonationGrants", {
        actorUserId: d.s.second.userId, targetUserId: d.s.approver.userId, orgId: d.s.orgId, membershipId: membership._id,
        reason: "Support session", grantedAt: Date.now(), expiresAt: Date.now() + 60_000,
      });
      await ctx.db.patch(membership._id, { impersonationGrantId: grantId });
    });
    const seen = (await cockpitAs(d, d.s.second.as))?.pendingForwardSetOff;
    expect(seen).toMatchObject({ requestId, viewerIsRequester: false, viewerMayApprove: false });
    await expect(approveSetOff(d.s, requestId, { as: d.s.second.as })).rejects.toThrow();
  });
});
