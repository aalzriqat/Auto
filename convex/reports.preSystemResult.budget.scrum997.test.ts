// @vitest-environment node
// SCRUM-997 (owner ruling 2026-11-30, SCRUM-997 comment 26459): the pre-system figure costs the sales report exactly the
// database calls it declares. Whole-query enforcement of Convex's 4,096-call limit stays in reports.callBudget.test.ts
// (with a recognition present); this file proves the DECLARED count equals the reads made, which a total under the limit
// cannot show. Evidence boundary: convex-test, not the Convex runtime.
import { describe, expect, test, vi } from "vitest";
import { DATE, reportDealFixture } from "../test-utils/reportDealFixture";
import { api } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { DEFAULT_ROLE_TEMPLATES } from "./utils/permissions";
import { readLivePreSystemRows, REPORT_PRE_SYSTEM_READS } from "./utils/reportPreSystemResult";

const declared = vi.hoisted(() => [] as number[]);
vi.mock("./utils/reportFigures", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./utils/reportFigures")>();
  return {
    ...actual,
    loadReportFigures: (...args: Parameters<typeof actual.loadReportFigures>) => {
      declared.push(args[1].callsAlreadySpent);
      return actual.loadReportFigures(...args);
    },
  };
});

type World = Awaited<ReturnType<typeof reportDealFixture>>;

async function seedLiveRows(s: World) {
  await s.t.run(async (ctx) => {
    const openingDraftId = await ctx.db.insert("openingBalanceDrafts", { orgId: s.orgId, status: "REJECTED", lines: [], asOfDate: 1, createdBy: s.userId, createdAt: 1 });
    for (const status of ["APPROVED", "UNDO_PENDING", "PENDING"] as const) {
      await ctx.db.insert("openingPreSystemRecognitions", { orgId: s.orgId, openingDraftId, status, netResultMinor: 1_000_000, currency: "JOD",
        windowStart: Date.UTC(2026, 10, 1), windowEnd: DATE, reason: "Synthetic", requestedBy: s.userId, requestedAt: 1 });
    }
  });
}

/** Counts every db.get and db.query the callback makes, the two calls Convex meters. */
async function metered(s: World, roleId: World["roleId"], read: (ctx: QueryCtx, role: Doc<"roles">) => Promise<unknown>) {
  return s.t.run(async (ctx) => {
    let calls = 0;
    const db = new Proxy(ctx.db, {
      get(target, property) {
        if (property === "get" || property === "query") calls += 1;
        return Reflect.get(target, property);
      },
    });
    const role = await ctx.db.get(roleId);
    if (!role) throw new Error("Missing role");
    const result = await read({ ...ctx, db } as QueryCtx, role);
    return { calls, result };
  });
}

describe("SCRUM-997 the pre-system figure's database calls are exactly the declared count", () => {
  test("a finance reader's read makes exactly REPORT_PRE_SYSTEM_READS calls and sees both live statuses but not the pending row", async () => {
    const s = await reportDealFixture();
    await seedLiveRows(s);
    const { calls, result } = await metered(s, s.roleId, (ctx, role) => readLivePreSystemRows(ctx, s.orgId, role as never));
    expect(REPORT_PRE_SYSTEM_READS).toBe(2);
    expect(calls).toBe(REPORT_PRE_SYSTEM_READS);
    expect(result).toMatchObject({ kind: "ROWS" });
    expect((result as { rows: unknown[] }).rows).toHaveLength(2);
  });

  test("a reader without view:finance makes no recognition read at all", async () => {
    const s = await reportDealFixture();
    await seedLiveRows(s);
    const manager = DEFAULT_ROLE_TEMPLATES.find((template) => template.name === "MANAGER");
    if (!manager) throw new Error("MANAGER template missing");
    await s.t.run((ctx) => ctx.db.patch(s.roleId, { permissions: [...manager.permissions] }));
    const { calls, result } = await metered(s, s.roleId, (ctx, role) => readLivePreSystemRows(ctx, s.orgId, role as never));
    expect(calls).toBe(0);
    expect(result).toEqual({ kind: "WITHHELD" });
  });

  test("the sales report declares the five fixed calls plus exactly the pre-system reads for a finance reader, and only the five otherwise", async () => {
    const s = await reportDealFixture();
    await seedLiveRows(s);
    declared.length = 0;
    await s.report();
    expect(declared).toEqual([5 + REPORT_PRE_SYSTEM_READS]);
    const manager = DEFAULT_ROLE_TEMPLATES.find((template) => template.name === "MANAGER");
    if (!manager) throw new Error("MANAGER template missing");
    await s.t.run((ctx) => ctx.db.patch(s.roleId, { permissions: [...manager.permissions] }));
    declared.length = 0;
    await s.asUser.query(api.reports.getSalesAndProfitReport, { orgId: s.orgId, startDate: DATE, endDate: DATE });
    expect(declared).toEqual([5]);
  });
});
