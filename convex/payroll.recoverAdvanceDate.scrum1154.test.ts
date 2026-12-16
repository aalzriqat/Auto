import { convexTestWithComponents } from "../test-utils/convexTest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import schema from "./schema";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";

vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

const PAYROLL_CLOCK = new Date("2026-12-15T12:00:00.000Z");

beforeEach(() => {
  vi.setSystemTime(PAYROLL_CLOCK);
});

afterEach(() => {
  vi.useRealTimers();
});

async function seedPayrollOrgWithChart(
  t: ReturnType<typeof convexTestWithComponents>,
  suffix: string
) {
  const orgId = await t.run((ctx) =>
    ctx.db.insert("organizations", { name: `PayRecDate ${suffix}`, createdAt: Date.now() })
  );
  await t.run((ctx) =>
    ctx.db.insert("subscriptions", {
      orgId,
      plan: "professional",
      status: "active",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    })
  );
  const adminId = await t.run((ctx) =>
    ctx.db.insert("users", {
      clerkId: `adm_${suffix}`,
      email: `adm_${suffix}@example.com`,
      name: "Admin",
    })
  );
  const employeeId = await t.run((ctx) =>
    ctx.db.insert("users", {
      clerkId: `emp_${suffix}`,
      email: `emp_${suffix}@example.com`,
      name: "Employee",
    })
  );
  const roleId = await t.run((ctx) =>
    ctx.db.insert("roles", {
      orgId,
      name: "Owner",
      isSystemOwnerRole: true,
      permissions: [
        "view:payroll",
        "manage:payroll",
        "view:commissions",
        "manage:commissions",
        "view:finance",
        "manage:finance",
      ],
    })
  );
  await t.run((ctx) => ctx.db.insert("memberships", { orgId, userId: adminId, roleId }));
  await t.run((ctx) => ctx.db.insert("memberships", { orgId, userId: employeeId, roleId }));
  await t.run((ctx) =>
    ctx.db.insert("orgSettings", {
      orgId,
      currency: "JOD",
      currencySymbol: "JD",
      enabledPaymentTypes: ["CASH", "BANK_TRANSFER"],
    })
  );
  const asAdmin = t.withIdentity({ subject: `adm_${suffix}`, clerkId: `adm_${suffix}` });
  await asAdmin.mutation(api.chartOfAccounts.initialize, { orgId });
  return { orgId, adminId, employeeId, asAdmin };
}

async function openMonth(
  asAdmin: ReturnType<ReturnType<typeof convexTestWithComponents>["withIdentity"]>,
  orgId: Id<"organizations">,
  year: number,
  monthIdx: number,
  periodNumber: number
) {
  await asAdmin.mutation(api.accountingPeriods.create, {
    orgId,
    startDate: Date.UTC(year, monthIdx, 1),
    endDate: Date.UTC(year, monthIdx + 1, 1) - 1,
    fiscalYear: year,
    periodNumber,
    openImmediately: true,
  });
}

describe("SCRUM-1154: payroll.recoverAdvance accepts repayment date", () => {
  test("(a) a prior-month date with that month open posts with that date", async () => {
    const t = convexTestWithComponents(schema, import.meta.glob("./**/*.ts"));
    const { orgId, employeeId, asAdmin } = await seedPayrollOrgWithChart(t, "open_prior");
    await openMonth(asAdmin, orgId, 2026, 10, 11); // November 2026
    await openMonth(asAdmin, orgId, 2026, 11, 12); // December 2026

    const advanceDate = Date.UTC(2026, 10, 5, 10, 0, 0);
    const recoveryDate = Date.UTC(2026, 10, 20, 14, 30, 0);

    const advanceId = await asAdmin.mutation(api.payroll.recordAdvance, {
      orgId,
      userId: employeeId,
      amount: 100,
      date: advanceDate,
      method: "CASH",
      idempotencyKey: "adv-open-prior",
    });

    const recoveryId = await asAdmin.mutation(api.payroll.recoverAdvance, {
      orgId,
      advanceId,
      date: recoveryDate,
      method: "CASH",
      idempotencyKey: "rec-open-prior",
    });

    const recovery = await t.run((ctx) => ctx.db.get(recoveryId));
    expect(recovery?.recoveredAt).toBe(recoveryDate);

    const posted = await t.run((ctx) =>
      ctx.db
        .query("accountingEvents")
        .withIndex("by_org_idempotency", (q) =>
          q.eq("orgId", orgId).eq("idempotencyKey", `employee_advance_recovered_${recoveryId}`)
        )
        .collect()
    );
    expect(posted).toHaveLength(1);
    expect(posted[0].status).toBe("POSTED");
    expect(posted[0].occurredAt).toBe(recoveryDate);
    expect(posted[0].accountingDate).toBe(recoveryDate);

    const journal = await t.run(async (ctx) =>
      posted[0].journalEntryId ? await ctx.db.get(posted[0].journalEntryId) : null
    );
    expect(journal).not.toBeNull();
    expect(journal?.accountingDate).toBe(recoveryDate);
  });

  test("(b) a prior-month date with no open period queues as pending with that date", async () => {
    const t = convexTestWithComponents(schema, import.meta.glob("./**/*.ts"));
    const { orgId, employeeId, asAdmin } = await seedPayrollOrgWithChart(t, "queued_prior");
    await openMonth(asAdmin, orgId, 2026, 11, 12); // Only December 2026 is open

    const advanceDate = Date.UTC(2026, 10, 5, 10, 0, 0);
    const recoveryDate = Date.UTC(2026, 10, 20, 14, 30, 0);

    const advanceId = await asAdmin.mutation(api.payroll.recordAdvance, {
      orgId,
      userId: employeeId,
      amount: 100,
      date: advanceDate,
      method: "CASH",
      idempotencyKey: "adv-queued-prior",
    });

    const recoveryId = await asAdmin.mutation(api.payroll.recoverAdvance, {
      orgId,
      advanceId,
      date: recoveryDate,
      method: "CASH",
      idempotencyKey: "rec-queued-prior",
    });

    const recovery = await t.run((ctx) => ctx.db.get(recoveryId));
    expect(recovery?.recoveredAt).toBe(recoveryDate);

    const posted = await t.run((ctx) =>
      ctx.db
        .query("accountingEvents")
        .withIndex("by_org_idempotency", (q) =>
          q.eq("orgId", orgId).eq("idempotencyKey", `employee_advance_recovered_${recoveryId}`)
        )
        .collect()
    );
    expect(posted).toHaveLength(0);

    const pending = await t.run((ctx) =>
      ctx.db
        .query("pendingAccountingEvents")
        .withIndex("by_org_idempotency", (q) =>
          q.eq("orgId", orgId).eq("idempotencyKey", `employee_advance_recovered_${recoveryId}`)
        )
        .collect()
    );
    expect(pending).toHaveLength(1);
    expect(pending[0].status).toBe("PENDING");
    expect(pending[0].occurredAt).toBe(recoveryDate);
    expect(pending[0].accountingDate).toBe(recoveryDate);
  });

  test("(c) a future date is refused", async () => {
    const t = convexTestWithComponents(schema, import.meta.glob("./**/*.ts"));
    const { orgId, employeeId, asAdmin } = await seedPayrollOrgWithChart(t, "future_date");
    await openMonth(asAdmin, orgId, 2026, 11, 12); // December 2026

    const advanceId = await asAdmin.mutation(api.payroll.recordAdvance, {
      orgId,
      userId: employeeId,
      amount: 100,
      method: "CASH",
      idempotencyKey: "adv-future",
    });

    const futureDate = PAYROLL_CLOCK.getTime() + 60_000;
    await expect(
      asAdmin.mutation(api.payroll.recoverAdvance, {
        orgId,
        advanceId,
        date: futureDate,
        method: "CASH",
        idempotencyKey: "rec-future",
      })
    ).rejects.toThrow(/future/i);

    const recoveries = await t.run((ctx) =>
      ctx.db
        .query("employeeAdvanceRecoveries")
        .withIndex("by_advance", (q) => q.eq("advanceId", advanceId))
        .collect()
    );
    expect(recoveries).toHaveLength(0);
  });

  test("a repayment dated before its advance is refused and writes nothing", async () => {
    const t = convexTestWithComponents(schema, import.meta.glob("./**/*.ts"));
    const { orgId, employeeId, asAdmin } = await seedPayrollOrgWithChart(t, "before_advance");
    await openMonth(asAdmin, orgId, 2026, 10, 11); // November 2026
    await openMonth(asAdmin, orgId, 2026, 11, 12); // December 2026

    const advanceId = await asAdmin.mutation(api.payroll.recordAdvance, {
      orgId,
      userId: employeeId,
      amount: 100,
      method: "CASH",
      idempotencyKey: "adv-before",
    });

    await expect(
      asAdmin.mutation(api.payroll.recoverAdvance, {
        orgId,
        advanceId,
        date: Date.UTC(2026, 10, 15),
        method: "CASH",
        idempotencyKey: "rec-before",
      })
    ).rejects.toThrow(/before its advance/i);

    const recoveries = await t.run((ctx) =>
      ctx.db
        .query("employeeAdvanceRecoveries")
        .withIndex("by_advance", (q) => q.eq("advanceId", advanceId))
        .collect()
    );
    expect(recoveries).toHaveLength(0);
  });

  test("the November 2026 close instant is refused, so a repayment never reads as a close occurrence", async () => {
    const t = convexTestWithComponents(schema, import.meta.glob("./**/*.ts"));
    const { orgId, employeeId, asAdmin } = await seedPayrollOrgWithChart(t, "close_instant");
    await openMonth(asAdmin, orgId, 2026, 10, 11); // November 2026
    await openMonth(asAdmin, orgId, 2026, 11, 12); // December 2026

    const advanceId = await asAdmin.mutation(api.payroll.recordAdvance, {
      orgId,
      userId: employeeId,
      amount: 100,
      date: Date.UTC(2026, 10, 5),
      method: "CASH",
      idempotencyKey: "adv-close-instant",
    });

    await expect(
      asAdmin.mutation(api.payroll.recoverAdvance, {
        orgId,
        advanceId,
        date: 1796083199999, // SCRUM1083_CLOSE_INSTANT, 2026-11-30T23:59:59.999Z
        method: "CASH",
        idempotencyKey: "rec-close-instant",
      })
    ).rejects.toThrow(/reserved for the November 2026 close/i);

    const recoveries = await t.run((ctx) =>
      ctx.db
        .query("employeeAdvanceRecoveries")
        .withIndex("by_advance", (q) => q.eq("advanceId", advanceId))
        .collect()
    );
    expect(recoveries).toHaveLength(0);
  });

  test("(d) no date posts at the current time, unchanged", async () => {
    const t = convexTestWithComponents(schema, import.meta.glob("./**/*.ts"));
    const { orgId, employeeId, asAdmin } = await seedPayrollOrgWithChart(t, "default_now");
    await openMonth(asAdmin, orgId, 2026, 11, 12); // December 2026

    const advanceId = await asAdmin.mutation(api.payroll.recordAdvance, {
      orgId,
      userId: employeeId,
      amount: 100,
      method: "CASH",
      idempotencyKey: "adv-default-now",
    });

    const recoveryId = await asAdmin.mutation(api.payroll.recoverAdvance, {
      orgId,
      advanceId,
      method: "CASH",
      idempotencyKey: "rec-default-now",
    });

    const expectedNow = PAYROLL_CLOCK.getTime();
    const recovery = await t.run((ctx) => ctx.db.get(recoveryId));
    expect(recovery?.recoveredAt).toBe(expectedNow);

    const posted = await t.run((ctx) =>
      ctx.db
        .query("accountingEvents")
        .withIndex("by_org_idempotency", (q) =>
          q.eq("orgId", orgId).eq("idempotencyKey", `employee_advance_recovered_${recoveryId}`)
        )
        .collect()
    );
    expect(posted).toHaveLength(1);
    expect(posted[0].occurredAt).toBe(expectedNow);
    expect(posted[0].accountingDate).toBe(expectedNow);

    const journal = await t.run(async (ctx) =>
      posted[0].journalEntryId ? await ctx.db.get(posted[0].journalEntryId) : null
    );
    expect(journal?.accountingDate).toBe(expectedNow);
  });

  test("invalid accounting dates (non-finite, fractional, out-of-range) are refused", async () => {
    const t = convexTestWithComponents(schema, import.meta.glob("./**/*.ts"));
    const { orgId, employeeId, asAdmin } = await seedPayrollOrgWithChart(t, "invalid_date");
    await openMonth(asAdmin, orgId, 2026, 11, 12);

    const advanceId = await asAdmin.mutation(api.payroll.recordAdvance, {
      orgId,
      userId: employeeId,
      amount: 100,
      method: "CASH",
      idempotencyKey: "adv-invalid-date",
    });

    for (const badDate of [Number.NaN, Number.POSITIVE_INFINITY, Date.UTC(2026, 11, 1) + 0.5, -8_640_000_000_000_001]) {
      await expect(
        asAdmin.mutation(api.payroll.recoverAdvance, {
          orgId,
          advanceId,
          date: badDate,
          method: "CASH",
          idempotencyKey: `rec-bad-${String(badDate)}`,
        })
      ).rejects.toThrow(/Repayment date/);
    }
  });

  test("reusing an idempotency key with a different date fails closed", async () => {
    const t = convexTestWithComponents(schema, import.meta.glob("./**/*.ts"));
    const { orgId, employeeId, asAdmin } = await seedPayrollOrgWithChart(t, "idem_date");
    await openMonth(asAdmin, orgId, 2026, 10, 11);
    await openMonth(asAdmin, orgId, 2026, 11, 12);

    const advanceId = await asAdmin.mutation(api.payroll.recordAdvance, {
      orgId,
      userId: employeeId,
      amount: 100,
      date: Date.UTC(2026, 10, 1),
      method: "CASH",
      idempotencyKey: "adv-idem-date",
    });

    const firstDate = Date.UTC(2026, 10, 10);
    const r1 = await asAdmin.mutation(api.payroll.recoverAdvance, {
      orgId,
      advanceId,
      date: firstDate,
      amount: 40,
      method: "CASH",
      idempotencyKey: "rec-idem-date",
    });
    const replay = await asAdmin.mutation(api.payroll.recoverAdvance, {
      orgId,
      advanceId,
      date: firstDate,
      amount: 40,
      method: "CASH",
      idempotencyKey: "rec-idem-date",
    });
    expect(replay).toBe(r1);

    await expect(
      asAdmin.mutation(api.payroll.recoverAdvance, {
        orgId,
        advanceId,
        date: Date.UTC(2026, 10, 11),
        amount: 40,
        method: "CASH",
        idempotencyKey: "rec-idem-date",
      })
    ).rejects.toThrow(/reused with different request content/i);
  });
});
