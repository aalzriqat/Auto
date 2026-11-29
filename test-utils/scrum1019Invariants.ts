import { expect } from "vitest";
import { dbSnapshot } from "./dbSnapshot";
import { SYSTEM_KEYS } from "../convex/utils/defaultChart";
import { allTables, journalNet, nz, reportNet, snapshotNet, type World } from "./scrum1019Fixture";

export const bankTables = allTables.filter((name) => /bank/i.test(name));
const WATCHED = [
  SYSTEM_KEYS.CASH_ON_HAND, SYSTEM_KEYS.BANK_ACCOUNT, SYSTEM_KEYS.OPENING_SUSPENSE, SYSTEM_KEYS.THIRD_PARTY_FUNDS_HELD,
  SYSTEM_KEYS.LOANS_FROM_INDIVIDUALS, SYSTEM_KEYS.SALES_CONSIDERATION_REDUCTIONS,
] as const;

/**
 * What must hold after EVERY posting case: the trial balance is zero, each account's running snapshot equals the sum of its
 * journal lines and the GL report's balance, every line is report-eligible, and no bank aggregate moved.
 */
export async function expectLedgerSound(w: World, bankBefore: Record<string, unknown[]>): Promise<void> {
  const lines = await w.t.run((ctx) => ctx.db.query("journalLines").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).collect());
  expect(lines.reduce((sum, l) => sum + l.debitMinor, 0)).toBe(lines.reduce((sum, l) => sum + l.creditMinor, 0));
  expect(lines.every((l) => l.reportPosted === true)).toBe(true);
  const net = await journalNet(w);
  const snap = await snapshotNet(w);
  const report = await reportNet(w, Date.now());
  for (const key of WATCHED) {
    expect(nz(snap, key), `${key} snapshot equals journal sum`).toBe(nz(net, key));
    expect(nz(report, key), `${key} GL report equals journal sum`).toBe(nz(net, key));
  }
  const eligibility = await w.t.run((ctx) => ctx.db.query("journalReportEligibility").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).collect());
  expect(eligibility.every((row) => row.phase !== "BLOCKED")).toBe(true);
  expect(await dbSnapshot(w.t, bankTables)).toEqual(bankBefore);
  // No correction line is on a bank account or carries a bank id.
  expect(lines.every((l) => l.bankAccountId === undefined)).toBe(true);
}
