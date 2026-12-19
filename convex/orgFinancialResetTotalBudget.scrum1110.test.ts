import { convexTestWithComponents } from "../test-utils/convexTest";
import { beginInProgressReset, rowsOf, type LooseDb } from "../test-utils/orgResetFixtures";
import { expect, test, describe, vi } from "vitest";
import schema from "./schema";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";

/**
 * SCRUM-1110: pins the per-call TOTAL delete budget of the financial reset.
 * `RESET_TOTAL_DELETE_BATCH` is shared across tables, so one call deletes at most
 * 500 rows in total however many tables hold rows. The numbers below are literal
 * on purpose: importing the constant would make a mutated constant pass its own test.
 */

vi.mock("./rateLimit", () => ({
  rateLimiter: {
    limit: vi.fn().mockResolvedValue({ ok: true }),
    check: vi.fn().mockResolvedValue({ ok: true }),
  },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

const MODULES = import.meta.glob("./**/*.*s");

type T = ReturnType<typeof convexTestWithComponents>;

const AUDIT_ROWS = 300;
const ACCOUNT_ROWS = 300;

async function seed(t: T): Promise<Id<"organizations">> {
  return await t.run(async (ctx) => {
    const orgId = await ctx.db.insert("organizations", { name: "Budget", createdAt: 1, suspended: true });
    const actorId = await ctx.db.insert("users", { clerkId: "budget_actor", email: "budget@x.com" });
    for (let i = 0; i < AUDIT_ROWS; i += 1) {
      await ctx.db.insert("financialAuditLog", {
        orgId, actorId, actionType: "POST_EVENT", resourceType: "x", resourceId: `r${i}`, description: "d", occurredAt: 1,
      });
    }
    for (let i = 0; i < ACCOUNT_ROWS; i += 1) {
      await ctx.db.insert("chartOfAccounts", {
        orgId, code: `A${i}`, name: `Account ${i}`, type: "ASSET", normalBalance: "DEBIT",
        isControlAccount: false, allowManualPosting: true, active: true,
        createdAt: 1, updatedAt: 1,
      });
    }
    return orgId;
  });
}

async function countRows(t: T, orgId: Id<"organizations">) {
  return await t.run(async (ctx) => ({
    audit: (await rowsOf(ctx.db as unknown as LooseDb, "financialAuditLog", orgId)).length,
    accounts: (await rowsOf(ctx.db as unknown as LooseDb, "chartOfAccounts", orgId)).length,
  }));
}

describe("financial reset per-call total delete budget (SCRUM-1110)", () => {
  test("one call deletes exactly 500 rows across two tables, and later calls finish the reset", async () => {
    const t = convexTestWithComponents(schema, MODULES);
    const orgId = await seed(t);
    await beginInProgressReset(t, orgId);

    const first = await t.mutation(internal.orgFinancialReset.resetOrgFinancialData, { orgId, dryRun: false });
    // 300 audit rows go first, then the shared budget leaves exactly 200 for the second table.
    expect(first.perTable).toEqual({ financialAuditLog: 300, chartOfAccounts: 200 });
    expect(first.total).toBe(500);
    // `remaining` is capped at one past the table's limit, so it only says "more to do".
    expect(first.remaining).toBeGreaterThan(0);
    expect(first.resetCompleted).toBe(false);
    expect(await countRows(t, orgId)).toEqual({ audit: 0, accounts: 100 });

    const second = await t.mutation(internal.orgFinancialReset.resetOrgFinancialData, { orgId, dryRun: false });
    expect(second.perTable).toEqual({ chartOfAccounts: 100 });
    expect(second.total).toBe(100);
    expect(second.remaining).toBe(0);
    expect(second.resetCompleted).toBe(true);
    expect(await countRows(t, orgId)).toEqual({ audit: 0, accounts: 0 });
  }, 60_000);
});
