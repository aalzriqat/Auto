// @vitest-environment node
// SCRUM-1054 certification rows. Each row calls the public doors through the generated `api` reference, which is what the
// SCRUM-795 door inventory and the SCRUM-486 matrix bind to. The money detail lives in the other SCRUM-1054 test files.
import { afterEach, expect, test, vi } from "vitest";
import { convexTestWithComponents } from "../test-utils/convexTest";
import { FIRST_ITEM, journalOf, ledgerCounts, seedExpenseToPrepaid } from "../test-utils/openingExpensePrepaidFixture";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

afterEach(() => { vi.useRealTimers(); });
async function seed() {
  await import("./accountingOutbox");
  return seedExpenseToPrepaid(convexTestWithComponents(schema, import.meta.glob("./**/*.*s")), { ready: true });
}
const request = (orgId: Awaited<ReturnType<typeof seed>>["orgId"]) => ({ orgId, title: "Annual insurance paid in October", amountMinor: FIRST_ITEM,
  expenseSystemKey: "GENERAL_EXPENSE", termMonths: 6 });

test("moves 218.200 of an opening general expense to prepaid expenses over six months through a request and a different approver", async () => {
  const s = await seed();
  const range = { orgId: s.orgId, fromDate: Date.UTC(2026, 10, 1), toDate: Date.UTC(2026, 10, 30, 23, 59, 59, 999) };
  const before = await s.reviewer.query(api.accountingReports.incomeStatement, range);
  const { correctionId } = await s.preparer.mutation(api.openingExpenseToPrepaid.requestCorrection, request(s.orgId));
  const result = await s.reviewer.mutation(api.openingExpenseToPrepaid.approveCorrection, { orgId: s.orgId, correctionId: correctionId as Id<"openingExpensePrepaidCorrections">,
    expectedTitle: "Annual insurance paid in October", expectedAmountMinor: FIRST_ITEM, expectedExpenseSystemKey: "GENERAL_EXPENSE", expectedTermMonths: 6 });
  const posted = await journalOf(s, result.journalEntryId);
  expect(posted.lines).toEqual([
    { code: "1450", debitMinor: FIRST_ITEM, creditMinor: 0, accountingDate: s.asOfDate },
    { code: "6300", debitMinor: 0, creditMinor: FIRST_ITEM, accountingDate: s.asOfDate },
  ]);
  expect(await s.t.run((ctx) => ctx.db.get(result.scheduleId))).toMatchObject({ kind: "OPENING", totalMinor: FIRST_ITEM, termMonths: 6, startYearMonth: "2026-11", status: "ACTIVE" });
  const after = await s.reviewer.query(api.accountingReports.incomeStatement, range);
  expect(after.netIncome).toBe(before.netIncome + FIRST_ITEM);
});

test("a pending correction request can be dismissed and posts nothing", async () => {
  const s = await seed();
  const { correctionId } = await s.preparer.mutation(api.openingExpenseToPrepaid.requestCorrection, request(s.orgId));
  const counts = await ledgerCounts(s);
  await s.reviewer.mutation(api.openingExpenseToPrepaid.dismissCorrection, { orgId: s.orgId, correctionId: correctionId as Id<"openingExpensePrepaidCorrections"> });
  expect((await s.t.run((ctx) => ctx.db.query("openingExpensePrepaidCorrections").unique()))?.status).toBe("DISMISSED");
  expect(await ledgerCounts(s)).toEqual({ ...counts });
});
