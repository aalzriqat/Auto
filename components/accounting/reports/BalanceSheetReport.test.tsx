/**
 * SCRUM-1086 - the balance sheet screen marks a contra row (the backend's `isContra`, true exactly when the section total
 * subtracts the row) as a deduction, so the rows of a section visibly add up to its total. The row keeps its own-side
 * amount; only a visible "Less:" label and a screen-reader description are added. A row that is not contra, or that
 * comes from an older backend without the field, renders exactly as before. Fixtures follow the row shape that
 * convex/accounting/balanceSheetReport.ts returns.
 */
import { afterEach, describe, expect, test } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { dictionaries, type TranslationKey } from "@/lib/i18n/dictionaries";
import { BalanceSheetReport } from "./BalanceSheetReport";
import { formatMinorAmount } from "./FinancialReportShared";

afterEach(cleanup);

const enT = (key: string) => dictionaries.en[key as TranslationKey] ?? key;
const arT = (key: string) => dictionaries.ar[key as TranslationKey] ?? key;
const enMoney = (minor: number, currency: string) => formatMinorAmount(minor, currency, "en-US");
const arMoney = (minor: number, currency: string) => formatMinorAmount(minor, currency, "ar-JO");

type Row = {
  accountId: string; code: string; name: string; nameAr?: string; type: string; netMinor: number; currency: string;
  isContra?: boolean;
};

function row(code: string, name: string, nameAr: string, type: string, netMinor: number, isContra: boolean | undefined): Row {
  const base = { accountId: `acc_${code}`, code, name, nameAr, type, netMinor, currency: "JOD" };
  return isContra === undefined ? base : { ...base, isContra };
}

/** Capital 3,000 less a draw of 1,000: equity 2,000. Assets 2,000 (cash 2,500 less accumulated depreciation 500). */
function report(flags: { drawings: boolean | undefined; ordinary: boolean | undefined; depreciation: boolean | undefined }) {
  return {
    assetRows: [
      row("1010", "Cash", "النقد", "ASSET", 2_500_000, flags.ordinary),
      row("1510", "Accumulated Depreciation", "مجمع الاستهلاك", "ASSET", 500_000, flags.depreciation),
    ],
    liabilityRows: [],
    equityRows: [
      row("3100", "Partner Capital", "رأس مال الشركاء", "EQUITY", 3_000_000, flags.ordinary),
      row("3300", "Partner Drawings", "مسحوبات الشركاء", "EQUITY", 1_000_000, flags.drawings),
    ],
    totalsByCurrency: [
      { currency: "JOD", totalAssets: 2_000_000, totalLiabilities: 0, totalEquity: 2_000_000, netIncomeMinor: 0, isBalanced: true },
    ],
    isBalanced: true,
  };
}

const CURRENT = { drawings: true, ordinary: false, depreciation: true };
const OLDER_BACKEND = { drawings: undefined, ordinary: undefined, depreciation: undefined };

function rowByCode(code: string): HTMLTableRowElement {
  const match = screen.getAllByRole("row").find((tr) => tr.textContent?.includes(`${code} - `));
  if (!match) throw new Error(`no row for ${code}`);
  return match as HTMLTableRowElement;
}

function cells(tr: HTMLTableRowElement): [HTMLElement, HTMLElement] {
  const [account, amount] = Array.from(tr.querySelectorAll("td"));
  if (!account || !amount) throw new Error("expected an account cell and an amount cell");
  return [account, amount];
}

function renderEn(flags: typeof CURRENT | typeof OLDER_BACKEND) {
  return render(<BalanceSheetReport report={report(flags)} locale="en" t={enT} formatMoney={enMoney} />);
}

function renderAr(flags: typeof CURRENT | typeof OLDER_BACKEND) {
  return render(
    <div dir="rtl" lang="ar">
      <BalanceSheetReport report={report(flags)} locale="ar" t={arT} formatMoney={arMoney} />
    </div>,
  );
}

describe("SCRUM-1086: balance sheet contra rows read as deductions", () => {
  test("SCRUM-1086: EN balance sheet shows Partner Drawings and Accumulated Depreciation as deductions", () => {
    renderEn(CURRENT);
    for (const [code, name, amountMinor] of [["3300", "Partner Drawings", 1_000_000], ["1510", "Accumulated Depreciation", 500_000]] as const) {
      const [account, amount] = cells(rowByCode(code));
      expect(account.querySelector("div")?.textContent).toBe(`Less: ${code} - ${name}`);
      // The own-side amount is not rewritten; a visually hidden description carries the deduction to a screen reader
      // that reads the amount cell on its own.
      const description = amount.querySelector(".sr-only");
      expect(description?.textContent).toBe(" deducted from the section total");
      expect(amount.textContent).toBe(`${enMoney(amountMinor, "JOD")} deducted from the section total`);
    }
  });

  test("SCRUM-1086: AR balance sheet shows Partner Drawings and Accumulated Depreciation as deductions", () => {
    renderAr(CURRENT);
    for (const [code, nameAr, amountMinor] of [["3300", "مسحوبات الشركاء", 1_000_000], ["1510", "مجمع الاستهلاك", 500_000]] as const) {
      const [account, amount] = cells(rowByCode(code));
      expect(account.querySelector("div")?.textContent).toBe(`يُطرح: ${code} - ${nameAr}`);
      expect(amount.querySelector(".sr-only")?.textContent).toBe(" مطروح من مجموع القسم");
      expect(amount.textContent).toBe(`${arMoney(amountMinor, "JOD")} مطروح من مجموع القسم`);
    }
    // No English leaks into the RTL screen.
    expect(document.body.textContent).not.toContain("Less:");
    expect(document.body.textContent).not.toContain("deducted");
  });

  test("SCRUM-1086: an ordinary row renders exactly as before, in EN and AR", () => {
    renderEn(CURRENT);
    const [account, amount] = cells(rowByCode("3100"));
    expect(account.textContent).toBe("3100 - Partner CapitalJOD");
    expect(amount.textContent).toBe(enMoney(3_000_000, "JOD"));
    expect(amount.querySelector(".sr-only")).toBeNull();
    expect(account.querySelector("span")).toBeNull();
    cleanup();

    renderAr(CURRENT);
    const [arAccount, arAmount] = cells(rowByCode("3100"));
    expect(arAccount.textContent).toBe("3100 - رأس مال الشركاءJOD");
    expect(arAmount.textContent).toBe(arMoney(3_000_000, "JOD"));
    expect(arAccount.querySelector("span")).toBeNull();
  });

  test("SCRUM-1086: a row from an older backend without isContra renders exactly as an ordinary row", () => {
    const ordinary = renderEn({ drawings: false, ordinary: false, depreciation: false }).container.innerHTML;
    cleanup();
    const older = renderEn(OLDER_BACKEND).container.innerHTML;
    expect(older).toBe(ordinary);
    expect(older).not.toContain("Less:");
    expect(older).not.toContain("sr-only");
  });

  test("SCRUM-1086: the section totals are the backend's figures, unchanged by the contra marker", () => {
    renderEn(CURRENT);
    const metric = (label: string) => screen.getByText(label).nextElementSibling?.textContent;
    expect(metric("Assets (JOD)")).toBe(enMoney(2_000_000, "JOD"));
    expect(metric("Liabilities (JOD)")).toBe(enMoney(0, "JOD"));
    expect(metric("Equity (JOD)")).toBe(enMoney(2_000_000, "JOD"));
    expect(metric("Net Income (JOD)")).toBe(enMoney(0, "JOD"));
  });
});
