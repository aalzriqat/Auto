/**
 * SCRUM-778 part 2 of 3: policy changes and the deliberate choice of an automatic mode
 * (SCRUM-853 locks, legacy settings saves, owner-only audited writer).
 * NON-PILOT-CERTIFYING: the SCRUM-853 payout lifecycle needs the direct commission payout door open (RT11-DOORS);
 * the shipped-state refusal lives in rt11DoorContainment.test.ts.
 */
import { describe, expect, test, vi } from "vitest";
import schema from "./schema";
import { api } from "./_generated/api";
import { effectiveCommissionMode } from "./utils/commissionMode";
import { dbSnapshot } from "../test-utils/dbSnapshot";
import { expectAppError } from "../test-utils/expectAppError";
import { makeSeedDealer, PERMISSIONS } from "../test-utils/commissionDefaultModeFixture";

vi.mock("./rateLimit", () => ({
  rateLimiter: {
    limit: vi.fn().mockResolvedValue({ ok: true }),
    check: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
  },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

vi.mock("./utils/rt11DoorContainment", async (importOriginal) =>
  (await import("../test-utils/rt11DoorSwitches")).openRt11Doors(
    await importOriginal<typeof import("./utils/rt11DoorContainment")>()
  ));

const seedDealer = makeSeedDealer(import.meta.glob("./**/*.*s"));
describe("SCRUM-853: commission policy changes preserve existing accrual locks", () => {
  test("unexpected settings faults return a generic error and leave all rows unchanged", async () => {
    const d = await seedDealer("853_settings_fault", "AUTO_MEMBER");
    await d.t.run((ctx) => ctx.db.insert("orgSettings", {
      orgId: d.orgId, currency: "USD", currencySymbol: "$", enabledPaymentTypes: ["CASH"],
    }));
    const before = await dbSnapshot(d.t, Object.keys(schema.tables));
    await expect(d.as.mutation(api.orgSettings.setCommissionMode, {
      orgId: d.orgId, commissionMode: "MANUAL",
    })).rejects.toMatchObject({ data: "An unexpected error occurred. Please try again later." });
    expect(await dbSnapshot(d.t, Object.keys(schema.tables))).toEqual(before);
  });

  test.each([0, undefined])("a genuine no-accrual amount of %s does not strand the owner in AUTO", async (amount) => {
    const d = await seedDealer(`853_legacy_${amount}`, "AUTO_MEMBER", 0);
    const saleId = await d.completeSale();
    expect(await d.commissionPayableMinor()).toBe(0);
    await d.t.run((ctx) => ctx.db.patch(saleId, { commissionAmount: amount }));
    await expectAppError(d.as.mutation(api.sales.markCommissionPaid, {
      orgId: d.orgId, saleId, idempotencyKey: crypto.randomUUID(),
    }), "VALIDATION_FAILED", "This sale has no commission amount to pay.");
    await d.as.mutation(api.orgSettings.setCommissionMode, {
      orgId: d.orgId, commissionMode: "MANUAL",
    });
    expect(await d.as.query(api.orgSettings.getCommissionMode, { orgId: d.orgId })).toBe("MANUAL");
    expect(await d.commissionPayableMinor()).toBe(0);
    await d.as.mutation(api.sales.setCommissionAmount, { orgId: d.orgId, saleId, commissionAmount: 250 });
    expect(await d.commissionPayableMinor()).toBe(25_000);
  });

  test.each([
    ["NaN", NaN], ["negative NaN", -NaN], ["infinity", Infinity],
    ["negative infinity", -Infinity], ["negative", -1],
  ] as const)("a corrupt unpaid %s amount requires accounting review, without writes", async (label, amount) => {
    const d = await seedDealer(`853_corrupt_${label}`, "AUTO_MEMBER");
    const saleId = await d.completeSale();
    // Historical amount shapes around finite rows exercise both index extrema.
    // These inserts are index/validation fixtures, not accounting-flow proof.
    await d.t.run(async (ctx) => {
      const sale = await ctx.db.get(saleId);
      if (!sale) throw new Error("fixture sale missing");
      const { _id, _creationTime, ...fields } = sale;
      await ctx.db.patch(_id, { commissionAmount: amount });
      await ctx.db.insert("sales", { ...fields, commissionAmount: 0 });
      await ctx.db.insert("sales", { ...fields, commissionAmount: 1 });
    });
    const before = await dbSnapshot(d.t, Object.keys(schema.tables));
    await expectAppError(d.as.mutation(api.orgSettings.setCommissionMode, {
      orgId: d.orgId, commissionMode: "MANUAL",
    }), "VALIDATION_FAILED", "Completed sale commission amounts need accounting review before changing the commission mode.");
    expect(await dbSnapshot(d.t, Object.keys(schema.tables))).toEqual(before);
  });

  test("an unpaid AUTO commission does not prevent switching between automatic policies", async () => {
    const d = await seedDealer("853_auto_auto", "AUTO_MEMBER");
    const saleId = await d.completeSale();
    const before = await d.commissionPayableMinor();
    await d.as.mutation(api.orgSettings.setCommissionMode, { orgId: d.orgId, commissionMode: "AUTO_TIERS" });
    expect(await d.as.query(api.orgSettings.getCommissionMode, { orgId: d.orgId })).toBe("AUTO_TIERS");
    expect(await d.commissionPayableMinor()).toBe(before);
    await expectAppError(d.as.mutation(api.sales.setCommissionAmount, {
      orgId: d.orgId, saleId, commissionAmount: 1,
    }), "SALE_ALREADY_COMPLETED", "Completed sale commission amounts are locked. Use a correction workflow.");
  });

  test.each(["paid", "cancelled", "deleted"] as const)("%s sales do not block a deliberate mode choice", async (state) => {
    const d = await seedDealer(`853_${state}`, "AUTO_MEMBER");
    const saleId = await d.completeSale();
    // Historical lifecycle shapes isolate policy eligibility; payment and
    // cancellation accounting have their own public-door regression suites.
    await d.t.run((ctx) => ctx.db.patch(saleId, state === "paid"
      ? { commissionPaidAt: 0 }
      : state === "cancelled" ? { status: "CANCELLED" } : { isDeleted: true }));
    const ledgerBefore = await d.commissionPayableMinor();
    await d.as.mutation(api.orgSettings.setCommissionMode, { orgId: d.orgId, commissionMode: "MANUAL" });
    expect(await d.as.query(api.orgSettings.getCommissionMode, { orgId: d.orgId })).toBe("MANUAL");
    expect(await d.commissionPayableMinor()).toBe(ledgerBefore);
    expect(await d.t.run((ctx) => ctx.db.query("adminAuditLog").collect())).toHaveLength(1);
  });

  test("another tenant's unpaid sale does not block the owner and grants no access to that tenant", async () => {
    const d = await seedDealer("853_tenant", "AUTO_MEMBER");
    const otherOrgId = await d.t.run((ctx) => ctx.db.insert("organizations", { name: "Other dealer", createdAt: Date.now() }));
    const saleId = await d.completeSale();
    await d.t.run((ctx) => ctx.db.patch(saleId, { orgId: otherOrgId }));
    await d.as.mutation(api.orgSettings.setCommissionMode, { orgId: d.orgId, commissionMode: "MANUAL" });
    expect(await d.as.query(api.orgSettings.getCommissionMode, { orgId: d.orgId })).toBe("MANUAL");
    const before = await dbSnapshot(d.t, Object.keys(schema.tables));
    await expectAppError(d.as.mutation(api.orgSettings.setCommissionMode, {
      orgId: otherOrgId, commissionMode: "MANUAL",
    }), "UNAUTHORIZED", "Unauthorized: You are not a member of this organization.");
    expect(await dbSnapshot(d.t, Object.keys(schema.tables))).toEqual(before);
  });

  test("a large paid history permits switching and does not hide a later unpaid obligation", async () => {
    const d = await seedDealer("853_limit", "AUTO_MEMBER");
    const saleId = await d.completeSale();
    const historicalSale = await d.t.run(async (ctx) => {
      const sale = await ctx.db.get(saleId);
      if (!sale) throw new Error("fixture sale missing");
      const { _id, _creationTime, ...fields } = sale;
      await ctx.db.patch(_id, { commissionPaidAt: 1 });
      return { ...fields, commissionPaidAt: 1 };
    });
    await d.t.run(async (ctx) => {
      for (let index = 1; index < 1001; index++) await ctx.db.insert("sales", historicalSale);
    });
    await d.as.mutation(api.orgSettings.setCommissionMode, { orgId: d.orgId, commissionMode: "MANUAL" });
    await d.as.mutation(api.orgSettings.setCommissionMode, { orgId: d.orgId, commissionMode: "AUTO_MEMBER" });
    await d.t.run((ctx) => ctx.db.insert("sales", {
      ...historicalSale, saleDate: historicalSale.saleDate + 1, commissionPaidAt: undefined,
    }));
    const before = await dbSnapshot(d.t, Object.keys(schema.tables));
    await expectAppError(d.as.mutation(api.orgSettings.setCommissionMode, {
      orgId: d.orgId, commissionMode: "MANUAL",
    }), "VALIDATION_FAILED", "Settle completed sale commissions before switching to manual mode.");
    expect(await dbSnapshot(d.t, Object.keys(schema.tables))).toEqual(before);
  });

  test.each(["AUTO_MEMBER", "AUTO_TIERS"] as const)(
    "an unpaid completed sale under %s prevents a switch to MANUAL",
    async (initialMode) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const d = await seedDealer(`853_${initialMode ?? "unset"}`, initialMode);
        const saleId = await d.completeSale();
        const sale = await d.t.run((ctx) => ctx.db.get(saleId));
        expect(sale?.status).toBe("COMPLETED");
        expect(sale?.commissionPaidAt).toBeUndefined();
        expect(sale?.commissionAmount).toBeGreaterThan(1);
        expect(await d.commissionPayableMinor()).toBeGreaterThan(0);

        const edit = () => d.as.mutation(api.sales.setCommissionAmount, {
          orgId: d.orgId, saleId, commissionAmount: 1,
        });
        const lockedMessage = "Completed sale commission amounts are locked. Use a correction workflow.";
        // Control: the same edit is refused before the policy changes.
        await expectAppError(edit(), "SALE_ALREADY_COMPLETED", lockedMessage);
        const before = await dbSnapshot(d.t, Object.keys(schema.tables));
        await expectAppError(d.as.mutation(api.orgSettings.setCommissionMode, {
          orgId: d.orgId, commissionMode: "MANUAL",
        }), "VALIDATION_FAILED", "Settle completed sale commissions before switching to manual mode.");
        expect(await dbSnapshot(d.t, Object.keys(schema.tables))).toEqual(before);
        expect(await d.as.query(api.orgSettings.getCommissionMode, { orgId: d.orgId })).toBe(initialMode ?? "AUTO_MEMBER");
        await expectAppError(edit(), "SALE_ALREADY_COMPLETED", lockedMessage);
        expect(await dbSnapshot(d.t, Object.keys(schema.tables))).toEqual(before);
      } finally {
        vi.useRealTimers();
      }
    },
  );
});

/**
 * Replaces main's `undefined` row of the SCRUM-853 lock table (owner decision, SCRUM-778 comments 23846 and 26346):
 * an unset organisation is MANUAL, where a manager may correct a completed sale's commission. The explicit
 * AUTO_MEMBER / AUTO_TIERS lock rows above are unchanged.
 */
describe("SCRUM-778: an unset organisation is not locked like an automatic one", () => {
  test("unset org with an unpaid automatically accrued commission: member without manage is refused, a manager corrects it once, no mode is stored", async () => {
    const d = await seedDealer("unset_unlocked", "AUTO_MEMBER");
    const saleId = await d.completeSale();
    await d.t.run(async (ctx) => {
      const row = await ctx.db.query("orgSettings").withIndex("by_org", (q) => q.eq("orgId", d.orgId)).unique();
      if (!row) throw new Error("fixture settings missing");
      await ctx.db.patch(row._id, { commissionMode: undefined });
    });
    expect(await d.commissionPayableMinor()).toBe(50_000);
    const member = async (tag: string, permissions: string[]) => {
      const userId = await d.t.run((ctx) => ctx.db.insert("users", { clerkId: tag, email: `${tag}@example.com`, name: tag }));
      const roleId = await d.t.run((ctx) => ctx.db.insert("roles", { orgId: d.orgId, name: tag, permissions }));
      await d.t.run((ctx) => ctx.db.insert("memberships", { orgId: d.orgId, userId, roleId }));
      return d.t.withIdentity({ subject: tag, clerkId: tag });
    };
    const setAmount = (as: Awaited<ReturnType<typeof member>>) =>
      as.mutation(api.sales.setCommissionAmount, { orgId: d.orgId, saleId, commissionAmount: 375 });

    // (a) no manage permission: refused, nothing changes
    const plain = await member("s778_unlocked_plain", ["view:commissions", "view:sales"]);
    const before = await dbSnapshot(d.t, Object.keys(schema.tables));
    await expect(setAmount(plain)).rejects.toThrow(/permission|forbidden|not authorized/i);
    expect(await dbSnapshot(d.t, Object.keys(schema.tables))).toEqual(before);

    // (b) authorised manager: exactly one compensating COMMISSION_ADJUSTED for the delta; payable equals the new amount
    const manager = await member("s778_unlocked_manager", ["view:commissions", "manage:commissions", "view:sales", "edit:sales", "approve:requests", "manage:finance"]);
    await setAmount(manager);
    const adjustments = await d.t.run((ctx) =>
      ctx.db.query("accountingEvents").withIndex("by_org_eventType", (q) => q.eq("orgId", d.orgId).eq("eventType", "COMMISSION_ADJUSTED")).collect()
    );
    expect(adjustments).toHaveLength(1);
    expect(adjustments[0]).toMatchObject({ status: "POSTED", payload: { saleId, deltaMinor: -12_500 } });
    expect(await d.commissionPayableMinor()).toBe(37_500);

    // (c) the stored mode is still nothing
    const row = await d.t.run((ctx) => ctx.db.query("orgSettings").withIndex("by_org", (q) => q.eq("orgId", d.orgId)).unique());
    expect(row?.commissionMode).toBeUndefined();
  });
});

/**
 * SCRUM-778 seat finding F1 (Codex HIGH / Opus MEDIUM): a mobile bundle built
 * before this change defaults an unset mode to AUTO_MEMBER inside its general
 * settings form and sends it on every save. A generic settings save must not
 * be able to switch a dealership into automatic commission — only a deliberate
 * mode choice may, through `setCommissionMode`.
 */
describe("SCRUM-778: an automatic mode needs a deliberate choice", () => {
  // The RAW stored field (null = nothing stored; convex-test t.run cannot return undefined); the effective mode is read with `effectiveMode`.
  const storedMode = (d: Awaited<ReturnType<typeof seedDealer>>) =>
    d.t.run(async (ctx) => {
      const row = await ctx.db
        .query("orgSettings")
        .withIndex("by_org", (q) => q.eq("orgId", d.orgId))
        .unique();
      return row?.commissionMode ?? null;
    });
  const effectiveMode = (d: Awaited<ReturnType<typeof seedDealer>>) =>
    d.t.run(async (ctx) => {
      const row = await ctx.db
        .query("orgSettings")
        .withIndex("by_org", (q) => q.eq("orgId", d.orgId))
        .unique();
      return effectiveCommissionMode(row);
    });

  test("a legacy general-settings save carrying a different mode cannot switch an org that never chose one", async () => {
    const d = await seedDealer("legacy_save");
    await expect(
      d.as.mutation(api.orgSettings.upsert, {
        orgId: d.orgId, dealershipPhone: "+962790000000", commissionMode: "AUTO_MEMBER",
      })
    ).rejects.toThrow(/commission mode/i);
    expect(await storedMode(d)).toBeNull();
    expect(await effectiveMode(d)).toBe("MANUAL");

    await d.completeSale();
    expect(await d.commissionPayableMinor()).toBe(0);
  });

  test("a legacy save never changes a stored mode", async () => {
    const d = await seedDealer("legacy_stored", "MANUAL");
    await expect(
      d.as.mutation(api.orgSettings.upsert, { orgId: d.orgId, dealershipPhone: "+962790000003", commissionMode: "AUTO_TIERS" })
    ).rejects.toThrow(/commission mode/i);
    expect(await storedMode(d)).toBe("MANUAL");
  });

  test("a legacy save resending the effective default saves the other fields and stores no mode", async () => {
    const d = await seedDealer("legacy_resend_default");
    await d.as.mutation(api.orgSettings.upsert, { orgId: d.orgId, dealershipPhone: "+962790000004", commissionMode: "MANUAL" });
    const row = await d.t.run((ctx) =>
      ctx.db.query("orgSettings").withIndex("by_org", (q) => q.eq("orgId", d.orgId)).unique()
    );
    expect(row?.dealershipPhone).toBe("+962790000004");
    expect(row?.commissionMode).toBeUndefined();
  });

  test("the same legacy save on an org with no settings row creates no stored mode", async () => {
    const d = await seedDealer("legacy_norow");
    await d.t.run(async (ctx) => {
      const row = await ctx.db.query("orgSettings").withIndex("by_org", (q) => q.eq("orgId", d.orgId)).unique();
      if (row) await ctx.db.delete(row._id);
    });
    await expect(
      d.as.mutation(api.orgSettings.upsert, { orgId: d.orgId, dealershipPhone: "+962790000001", commissionMode: "AUTO_MEMBER" })
    ).rejects.toThrow(/commission mode/i);
    expect(await storedMode(d)).toBeNull();
    expect(await effectiveMode(d)).toBe("MANUAL");
  });

  // Control: resending the mode already in force is not a change and still saves.
  test("a settings save that resends the mode already in force still saves", async () => {
    const d = await seedDealer("resend", "AUTO_MEMBER");
    await d.as.mutation(api.orgSettings.upsert, { orgId: d.orgId, dealershipPhone: "+962790000002", commissionMode: "AUTO_MEMBER" });
    expect(await storedMode(d)).toBe("AUTO_MEMBER");
    const phone = await d.t.run(async (ctx) =>
      (await ctx.db.query("orgSettings").withIndex("by_org", (q) => q.eq("orgId", d.orgId)).unique())?.dealershipPhone
    );
    expect(phone).toBe("+962790000002");
  });

  test("choosing MANUAL is an explicit owner action: it is stored, audited, and stops automatic accrual", async () => {
    const d = await seedDealer("choose_manual");
    expect(await storedMode(d)).toBeNull();
    await d.as.mutation(api.orgSettings.setCommissionMode, { orgId: d.orgId, commissionMode: "MANUAL" });
    expect(await storedMode(d)).toBe("MANUAL");
    const rows = await d.t.run((ctx) => ctx.db.query("adminAuditLog").collect());
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: "commission mode changed",
      before: { commissionMode: "MANUAL" },
      after: { commissionMode: "MANUAL" },
    });

    await d.completeSale();
    expect(await d.commissionPayableMinor()).toBe(0);

    await d.as.mutation(api.orgSettings.setCommissionMode, { orgId: d.orgId, commissionMode: "AUTO_TIERS" });
    expect(await storedMode(d)).toBe("AUTO_TIERS");
  });

  test("only the owner may change the commission mode", async () => {
    const d = await seedDealer("nonowner");
    const managerId = await d.t.run((ctx) =>
      ctx.db.insert("users", { clerkId: "s778_mgr", email: "s778mgr@example.com", name: "Manager" })
    );
    const roleId = await d.t.run((ctx) =>
      ctx.db.insert("roles", { orgId: d.orgId, name: "MANAGER", permissions: PERMISSIONS })
    );
    await d.t.run((ctx) => ctx.db.insert("memberships", { orgId: d.orgId, userId: managerId, roleId }));
    const asManager = d.t.withIdentity({ subject: "s778_mgr", clerkId: "s778_mgr" });

    for (const requested of ["MANUAL", "AUTO_MEMBER"] as const) {
      const refusal = await asManager
        .mutation(api.orgSettings.setCommissionMode, { orgId: d.orgId, commissionMode: requested })
        .then(() => null, (e: unknown) => e as { data?: { code?: string } });
      expect(refusal?.data?.code, requested).toBe("FORBIDDEN");
      expect(await storedMode(d), requested).toBeNull();
      expect(await d.t.run((ctx) => ctx.db.query("adminAuditLog").collect()), requested).toHaveLength(0);
    }
  });

  test("setting the mode already stored writes no audit row, and an unset org explicitly opting into AUTO pins it", async () => {
    const d = await seedDealer("noop", "AUTO_MEMBER");
    await d.as.mutation(api.orgSettings.setCommissionMode, { orgId: d.orgId, commissionMode: "AUTO_MEMBER" });
    expect(await d.t.run((ctx) => ctx.db.query("adminAuditLog").collect())).toHaveLength(0);

    const unset = await seedDealer("pin");
    await unset.as.mutation(api.orgSettings.setCommissionMode, { orgId: unset.orgId, commissionMode: "AUTO_MEMBER" });
    expect(await storedMode(unset)).toBe("AUTO_MEMBER");
    expect(await unset.t.run((ctx) => ctx.db.query("adminAuditLog").collect())).toHaveLength(1);
  });

  // An access refusal reads as "no mode visible"; any other failure must surface.
  test("getCommissionMode returns null on an access refusal but rethrows other errors", async () => {
    const d = await seedDealer("rethrow", "AUTO_MEMBER");
    const strangerId = await d.t.run((ctx) =>
      ctx.db.insert("users", { clerkId: "s778_stranger", email: "s778stranger@example.com", name: "Stranger" })
    );
    const asStranger = d.t.withIdentity({ subject: "s778_stranger", clerkId: "s778_stranger" });
    expect(strangerId).toBeTruthy();
    // Signed out: no identity at all reads as no mode, not as an error.
    expect(await d.t.query(api.orgSettings.getCommissionMode, { orgId: d.orgId })).toBeNull();
    expect(await asStranger.query(api.orgSettings.getCommissionMode, { orgId: d.orgId })).toBeNull();

    // A membership whose role row is gone is corrupt data, not "no access".
    const brokenId = await d.t.run((ctx) =>
      ctx.db.insert("users", { clerkId: "s778_broken", email: "s778broken@example.com", name: "Broken" })
    );
    const goneRoleId = await d.t.run(async (ctx) => {
      const id = await ctx.db.insert("roles", { orgId: d.orgId, name: "GONE", permissions: [] });
      await ctx.db.insert("memberships", { orgId: d.orgId, userId: brokenId, roleId: id });
      await ctx.db.delete(id);
      return id;
    });
    expect(goneRoleId).toBeTruthy();
    const asBroken = d.t.withIdentity({ subject: "s778_broken", clerkId: "s778_broken" });
    await expect(asBroken.query(api.orgSettings.getCommissionMode, { orgId: d.orgId })).rejects.toThrow(/role not found/i);
  });

  // Seat finding F2 (Opus): a commissions reviewer without VIEW_SETTINGS read
  // orgSettings.get as null, so an AUTO org showed them the MANUAL work queue.
  test("a commissions reviewer without settings access reads the mode actually in force", async () => {
    const d = await seedDealer("reviewer", "AUTO_MEMBER");
    const reviewerId = await d.t.run((ctx) =>
      ctx.db.insert("users", { clerkId: "s778_rev", email: "s778rev@example.com", name: "Reviewer" })
    );
    const roleId = await d.t.run((ctx) =>
      ctx.db.insert("roles", { orgId: d.orgId, name: "SENIOR_ACCOUNTANT", permissions: ["view:commissions", "manage:commissions"] })
    );
    await d.t.run((ctx) => ctx.db.insert("memberships", { orgId: d.orgId, userId: reviewerId, roleId }));
    const asReviewer = d.t.withIdentity({ subject: "s778_rev", clerkId: "s778_rev" });

    expect(await asReviewer.query(api.orgSettings.get, { orgId: d.orgId })).toBeNull();
    expect(await asReviewer.query(api.orgSettings.getCommissionMode, { orgId: d.orgId })).toBe("AUTO_MEMBER");
  });
});
