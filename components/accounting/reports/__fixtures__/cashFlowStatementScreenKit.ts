/**
 * SCRUM-1045 - shared fixtures and table readers for the cash receipts and payments statement tests
 * (components/accounting/reports/CashReceiptsPaymentsReport.statements.test.tsx and CashFlowStatementView.backendShape.test.tsx). Test-only.
 * It lives in __fixtures__ beside those tests (test-like for the guardrails, typechecked by the root tsconfig), not in
 * test-utils/, which convex/tsconfig.json typechecks without the `@/` alias.
 */
import { fireEvent, screen } from "@testing-library/react";
import type { Id } from "@/convex/_generated/dataModel";
import { buildStatements, publicAccount } from "@/convex/accounting/cashFlowStatement";
import type { AccountResult, FeedLine } from "@/convex/accounting/cashFlowShapes";
import { dictionaries, type TranslationKey } from "@/lib/i18n/dictionaries";
import { formatMinorAmount } from "@/components/accounting/reports/FinancialReportShared";
import type { CashFlowReport } from "@/components/accounting/reports/CashFlowShared";

export const enT = (key: TranslationKey) => dictionaries.en[key] ?? key;
export const arT = (key: TranslationKey) => dictionaries.ar[key] ?? key;
export const enMoney = (minor: number, currency: string) => formatMinorAmount(minor, currency, "en-US");
export const arMoney = (minor: number, currency: string) => formatMinorAmount(minor, currency, "ar-JO");
export const jod = (minor: number) => enMoney(minor, "JOD");

export const FROM = Date.UTC(2026, 10, 1);
export const TO = Date.UTC(2026, 10, 30, 23, 59, 59, 999);
export const DAY = 86_400_000;
export const BANK = "bank_1" as Id<"bankAccounts">;

/** Radix Select (components/ui/select.tsx) needs these pointer and scroll APIs, which jsdom does not implement. */
export function installRadixPointerShims(): void {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
}

/** The cell texts of every body row of `table`, keyed by the column headers of its first header row. */
export function rowsOf(table: HTMLElement): Record<string, string>[] {
  const element = table as HTMLTableElement;
  const headers = Array.from(element.tHead?.rows[0]?.cells ?? []).map((cell) => cell.textContent ?? "");
  return Array.from(element.tBodies).flatMap((body) => Array.from(body.rows)).map((row) => {
    const record: Record<string, string> = {};
    let column = 0;
    for (const cell of Array.from(row.cells)) {
      record[headers[column] ?? `#${column}`] = cell.textContent ?? "";
      column += cell.colSpan || 1;
    }
    return record;
  });
}

export function footOf(table: HTMLElement): string[][] {
  const foot = (table as HTMLTableElement).tFoot;
  return Array.from(foot?.rows ?? []).map((row) => Array.from(row.cells).map((cell) => cell.textContent ?? ""));
}

export function openFilter(name = "Filter by account"): HTMLElement {
  const filter = screen.getByRole("combobox", { name });
  fireEvent.pointerDown(filter, { button: 0, ctrlKey: false, pointerType: "mouse" });
  return filter;
}

export function chooseAccount(option: string, filterName = "Filter by account"): void {
  openFilter(filterName);
  fireEvent.click(screen.getByRole("option", { name: option }));
}

/** One journal line of an account's internal feed, as convex/accounting/cashFlowShapes.ts FeedLine. */
export function feedLine(id: string, over: Partial<FeedLine> & { debitMinor?: number; creditMinor?: number }): FeedLine {
  return {
    lineId: id as Id<"journalLines">, journalEntryId: `je_${id}` as Id<"journalEntries">, journalNumber: `JE-${id}`, lineNumber: 1,
    date: FROM + DAY, description: `memo ${id}`, family: "EXPENSE", reversal: false, transfer: false,
    debitMinor: 0, creditMinor: 0, restricted: false, ...over,
  };
}

export function accountResult(over: Partial<AccountResult> & Pick<AccountResult, "kind" | "name" | "status">): AccountResult {
  return { active: true, deleted: false, groups: [], lines: [], ...over };
}

/**
 * A report whose `accounts` and `statements` are what the query returns for these per-account results: the statements
 * come from the backend's own buildStatements, so the fixture has the real shape (no hand-made totals).
 */
export function reportFrom(accounts: AccountResult[], bankControl: { opening: number; closing: number } | null = null): CashFlowReport {
  return {
    status: "OK", currency: "JOD", fromDate: FROM, toDate: TO, generatedAt: TO, basis: "UTC_LEDGER_POSTED",
    notYetPosted: { count: 0, atLeast: false },
    accounts: accounts.map(publicAccount),
    combined: { status: "WITHHELD", reason: "ACCOUNT_WITHHELD", groups: [] },
    statements: buildStatements(accounts, bankControl),
  };
}
