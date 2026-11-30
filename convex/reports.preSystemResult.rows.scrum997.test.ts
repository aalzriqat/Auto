// @vitest-environment node
// SCRUM-997 (owner ruling 2026-11-30, SCRUM-997 comment 26459): the pre-system figure never touches the sale-row figures,
// and it fails closed. These cases build the recognition rows DIRECTLY beside a real deal with profit, because the approval
// doors cannot produce a row that disagrees with its siblings or a currency that differs from the organisation's, and the
// reader depends only on the rows. Evidence boundary: convex-test, not the Convex runtime.
import { describe, expect, test } from "vitest";
import { DATE, reportDealFixture } from "../test-utils/reportDealFixture";
import { api } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { DEFAULT_ROLE_TEMPLATES } from "./utils/permissions";

type World = Awaited<ReturnType<typeof reportDealFixture>>;
type RowFields = Partial<Pick<Doc<"openingPreSystemRecognitions">, "status" | "salesMinor" | "costMinor" | "netResultMinor" | "currency" | "windowStart" | "windowEnd">>;

const WINDOW_START = Date.UTC(2026, 10, 1);

/** Inserts one recognition row of the fixture's organisation, with the opening it hangs off. */
async function insertRow(s: World, fields: RowFields = {}, orgId = s.orgId) {
  return s.t.run(async (ctx) => {
    const openingDraftId = await ctx.db.insert("openingBalanceDrafts", { orgId, status: "REJECTED", lines: [], asOfDate: 1, createdBy: s.userId, createdAt: 1 });
    return ctx.db.insert("openingPreSystemRecognitions", {
      orgId, openingDraftId, status: "APPROVED", currency: "JOD", windowStart: WINDOW_START, windowEnd: DATE,
      reason: "Synthetic recognition", requestedBy: s.userId, requestedAt: 1, ...(fields.salesMinor === undefined ? { netResultMinor: 4_393_700 } : {}), ...fields,
    });
  });
}

describe("SCRUM-997 the pre-system figure is separate from the sale rows and fails closed", () => {
  test("the sale rows, totals and counters are identical with and without a recognition in the period", async () => {
    const without = await reportDealFixture();
    const withRow = await reportDealFixture();
    await insertRow(withRow);
    const base = (await without.report())!;
    const result = (await withRow.report())!;
    expect(base.preSystemResult).toEqual({ status: "NONE" });
    expect(result.preSystemResult).toMatchObject({ status: "AVAILABLE", amountMinor: 4_393_700, currency: "JOD", recognitionCount: 1, basis: "NET_ONLY" });
    expect(base.totalProfit).toBe(1133.7);
    expect(result.totalProfit).toBe(1133.7);
    expect(base.sales).toHaveLength(1);
    const { preSystemResult: ignoredBase, sales: baseRows, ...baseRest } = base;
    const { preSystemResult: ignoredResult, sales: resultRows, ...resultRest } = result;
    expect(ignoredBase.status).not.toBe(ignoredResult.status);
    expect(resultRest).toEqual(baseRest);
    // Two harnesses hand out identical ids, so the rows compare whole; only the creation time may differ.
    const stable = (rows: typeof baseRows) => rows.map((row) => ({ ...row, _creationTime: 0 }));
    expect(stable(resultRows)).toEqual(stable(baseRows));
  });

  test("live rows that name different accounting dates are unavailable, never summed", async () => {
    const s = await reportDealFixture();
    await insertRow(s);
    await insertRow(s, { windowEnd: DATE + 3_600_000 });
    const wide = await s.asUser.query(api.reports.getSalesAndProfitReport, { orgId: s.orgId, startDate: DATE, endDate: DATE + 86_400_000 });
    expect(wide!.preSystemResult).toEqual({ status: "UNAVAILABLE", reason: "ROWS_DISAGREE" });
  });

  test("live rows that name different window starts are unavailable", async () => {
    const s = await reportDealFixture();
    await insertRow(s);
    await insertRow(s, { windowStart: WINDOW_START + 86_400_000 });
    expect((await s.report())!.preSystemResult).toEqual({ status: "UNAVAILABLE", reason: "ROWS_DISAGREE" });
  });

  test("live rows in different currencies are unavailable", async () => {
    const s = await reportDealFixture();
    await insertRow(s);
    await insertRow(s, { currency: "USD" });
    expect((await s.report())!.preSystemResult).toEqual({ status: "UNAVAILABLE", reason: "ROWS_DISAGREE" });
  });

  test("a recognition in another currency than the organisation's is unavailable", async () => {
    const s = await reportDealFixture();
    await insertRow(s, { currency: "USD" });
    expect((await s.report())!.preSystemResult).toEqual({ status: "UNAVAILABLE", reason: "REPORT_CURRENCY_DIFFERS" });
  });

  test("a row that has neither a valid sales-and-cost nor a net figure is unavailable, never counted as zero", async () => {
    const s = await reportDealFixture();
    await insertRow(s, { salesMinor: 5_000_000 });
    expect((await s.report())!.preSystemResult).toEqual({ status: "UNAVAILABLE", reason: "ROW_INVALID" });
  });

  test("more live rows than the bounded read can prove is unavailable, and exactly the bound is still read", async () => {
    const s = await reportDealFixture();
    for (let index = 0; index < 100; index += 1) await insertRow(s);
    expect((await s.report())!.preSystemResult).toMatchObject({ status: "AVAILABLE", recognitionCount: 100, amountMinor: 100 * 4_393_700 });
    await insertRow(s);
    expect((await s.report())!.preSystemResult).toEqual({ status: "UNAVAILABLE", reason: "READ_LIMIT" });
  }, 60000);

  test("a row outside the period never makes the period unavailable, whatever its currency", async () => {
    const s = await reportDealFixture();
    await insertRow(s);
    await insertRow(s, { currency: "USD", windowEnd: DATE + 30 * 86_400_000 });
    expect((await s.report())!.preSystemResult).toMatchObject({ status: "AVAILABLE", amountMinor: 4_393_700, recognitionCount: 1 });
  });

  test("without view:finance the report keeps every sale figure and names no recognition", async () => {
    const s = await reportDealFixture();
    await insertRow(s);
    const manager = DEFAULT_ROLE_TEMPLATES.find((template) => template.name === "MANAGER");
    if (!manager) throw new Error("MANAGER template missing");
    const full = (await s.report())!;
    await s.t.run((ctx) => ctx.db.patch(s.roleId, { permissions: [...manager.permissions] }));
    const withheld = (await s.report())!;
    expect(withheld.preSystemResult).toEqual({ status: "WITHHELD" });
    expect(withheld.totalProfit).toBe(full.totalProfit);
    expect(withheld.totalRevenue).toBe(full.totalRevenue);
    expect(JSON.stringify(withheld)).not.toContain("4393700");
  });
});
