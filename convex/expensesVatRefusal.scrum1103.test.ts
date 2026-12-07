import { convexTestWithComponents, registerRateLimiter } from "../test-utils/convexTest";
import { afterEach, beforeEach, expect, test, describe, vi } from "vitest";
import schema from "./schema";
import { api } from "./_generated/api";

const PERMISSIONS = [
  "create:expenses", "edit:expenses", "delete:expenses",
  "view:expenses", "view:vehicles", "view:users",
];
const VAT_REFUSAL = "VAT amount cannot exceed the expense amount.";

type Harness = ReturnType<typeof convexTestWithComponents>;
let current: Harness | undefined;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(async () => {
  // Drain anything a mutation scheduled before the fake clock goes away.
  if (current) await current.finishAllScheduledFunctions(() => vi.runAllTimers());
  current = undefined;
  vi.useRealTimers();
});

async function setup() {
  const t = convexTestWithComponents(schema, import.meta.glob("./**/*.*s"));
  registerRateLimiter(t);
  current = t;
  const orgId = await t.run((ctx) =>
    ctx.db.insert("organizations", { name: "Test Dealer", createdAt: Date.now() })
  );
  const userId = await t.run((ctx) =>
    ctx.db.insert("users", { clerkId: "user_vat", email: "vat@test.com", name: "Expense User" })
  );
  const roleId = await t.run((ctx) =>
    ctx.db.insert("roles", { orgId, name: "ADMIN", permissions: PERMISSIONS })
  );
  await t.run((ctx) => ctx.db.insert("memberships", { orgId, userId, roleId }));
  const asUser = t.withIdentity({ subject: "user_vat" });
  return { t, orgId, asUser };
}

/** Everything an expense write can leave behind. */
function witness(t: Harness) {
  return t.run(async (ctx) => ({
    expenses: await ctx.db.query("expenses").collect(),
    transactions: await ctx.db.query("transactions").collect(),
    events: await ctx.db.query("accountingEvents").collect(),
    journals: await ctx.db.query("journalEntries").collect(),
    lines: await ctx.db.query("journalLines").collect(),
    pending: await ctx.db.query("pendingAccountingEvents").collect(),
    commands: await ctx.db.query("commandIdempotency").collect(),
  }));
}

describe("SCRUM-1103 VAT above the expense amount is refused", () => {
  test("expenses.create refuses VAT 100.5 on an amount of 100 and writes nothing", async () => {
    const { t, orgId, asUser } = await setup();
    const before = await witness(t);

    await expect(asUser.mutation(api.expenses.create, {
      orgId, title: "VAT above amount", amount: 100, taxAmount: 100.5, date: Date.now(),
      category: "RENT", status: "PENDING", idempotencyKey: "vat-above-amount-create",
    })).rejects.toThrow(VAT_REFUSAL);

    const after = await witness(t);
    expect(after.expenses).toEqual([]);
    expect(after.transactions).toEqual([]);
    expect(after.journals).toEqual([]);
    expect(after).toEqual(before);
  });

  test("expenses.create accepts VAT equal to the amount (100 on 100) and inserts one expense", async () => {
    const { t, orgId, asUser } = await setup();

    const expenseId = await asUser.mutation(api.expenses.create, {
      orgId, title: "VAT equal to amount", amount: 100, taxAmount: 100, date: Date.now(),
      category: "RENT", status: "PENDING", idempotencyKey: "vat-equal-amount-create",
    });

    const after = await witness(t);
    expect(after.expenses).toHaveLength(1);
    expect(after.expenses[0]).toMatchObject({ _id: expenseId, amount: 100, taxAmount: 100 });
  });

  test("expenses.update refuses raising VAT to 100.5 on an amount of 100 and leaves the row unchanged", async () => {
    const { t, orgId, asUser } = await setup();
    const expenseId = await asUser.mutation(api.expenses.create, {
      orgId, title: "Pending rent", amount: 100, taxAmount: 10, date: Date.now(),
      category: "RENT", status: "PENDING", idempotencyKey: "vat-above-amount-update-seed",
    });
    const before = await witness(t);
    expect(before.expenses).toHaveLength(1);
    expect(before.expenses[0]).toMatchObject({ amount: 100, taxAmount: 10 });

    await expect(asUser.mutation(api.expenses.update, {
      orgId, expenseId, taxAmount: 100.5,
    })).rejects.toThrow(VAT_REFUSAL);

    const after = await witness(t);
    expect(after.expenses).toEqual(before.expenses);
    expect(after.transactions).toEqual([]);
    expect(after.journals).toEqual([]);
    expect(after).toEqual(before);
  });
});
