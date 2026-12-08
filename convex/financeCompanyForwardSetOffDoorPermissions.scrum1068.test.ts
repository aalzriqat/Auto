/**
 * SCRUM-1068 - the request and approve doors each need BOTH permissions: a view-finance-only actor and a confirm-only
 * actor are refused with the exact missing-permission message, and nothing is written.
 *
 * Evidence boundary: convex-test only - repository behaviour, not the Convex runtime and not production data.
 */
import { describe, expect, test, vi } from "vitest";
import { dbSnapshot } from "../test-utils/dbSnapshot";
import { FORWARD, approveSetOff, dueSetOffDeal, requestSetOff } from "../test-utils/financeSetOffFixture";

vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }), check: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

const MODULES = import.meta.glob("./**/*.ts");
const WRITES = [
  "financeCompanyForwards", "financeCompanyForwardSetOffRequests", "canonicalPayments", "paymentAllocations", "accountingEvents",
  "journalEntries", "journalLines", "financialAuditLog",
] as const;

type Deal = Awaited<ReturnType<typeof dueSetOffDeal>>;

/** A non-owner member holding exactly `permissions`. */
async function memberHolding(d: Deal, tag: string, permissions: string[]) {
  const clerkId = `door_${tag}`;
  await d.s.t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", { clerkId, email: `${clerkId}@example.com`, name: tag });
    const roleId = await ctx.db.insert("roles", { orgId: d.s.orgId, name: `DOOR_${tag}`, permissions, isSystemOwnerRole: false });
    await ctx.db.insert("memberships", { orgId: d.s.orgId, userId, roleId });
  });
  return d.s.t.withIdentity({ subject: clerkId, clerkId });
}

const NEEDS_CONFIRM = "Forbidden: Missing required permissions: confirm:finance_disbursement";
const NEEDS_VIEW_FINANCE = "Forbidden: Missing required permissions: view:finance";

describe("SCRUM-1068 - each set-off door needs both permissions", () => {
  test("the request door refuses a view-finance-only actor and a confirm-only actor, and writes nothing", async () => {
    const d = await dueSetOffDeal("f1", MODULES);
    const viewOnly = await memberHolding(d, "reqview", ["view:finance"]);
    const confirmOnly = await memberHolding(d, "reqconfirm", ["confirm:finance_disbursement"]);
    const before = await dbSnapshot(d.s.t, WRITES);
    await expect(requestSetOff(d.s, d.applicationId, { as: viewOnly })).rejects.toThrow(NEEDS_CONFIRM);
    await expect(requestSetOff(d.s, d.applicationId, { as: confirmOnly })).rejects.toThrow(NEEDS_VIEW_FINANCE);
    expect(await dbSnapshot(d.s.t, WRITES)).toEqual(before);
  });

  test("the approve door refuses a view-finance-only actor and a confirm-only actor, and the request stays pending", async () => {
    const d = await dueSetOffDeal("f2", MODULES);
    const requestId = await requestSetOff(d.s, d.applicationId);
    const viewOnly = await memberHolding(d, "appview", ["view:finance"]);
    const confirmOnly = await memberHolding(d, "appconfirm", ["confirm:finance_disbursement"]);
    const before = await dbSnapshot(d.s.t, WRITES);
    await expect(approveSetOff(d.s, requestId, { as: viewOnly, expected: FORWARD })).rejects.toThrow(NEEDS_CONFIRM);
    await expect(approveSetOff(d.s, requestId, { as: confirmOnly, expected: FORWARD })).rejects.toThrow(NEEDS_VIEW_FINANCE);
    expect(await dbSnapshot(d.s.t, WRITES)).toEqual(before);
    expect((await d.s.t.run((ctx) => ctx.db.get(requestId)))?.status).toBe("PENDING");
  });
});