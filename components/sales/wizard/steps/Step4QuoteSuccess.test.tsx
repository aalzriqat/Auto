/**
 * SCRUM-417 — once the finance application exists, the wizard's single primary
 * action opens THAT deal (the screen that names its next step), not the Deals
 * list where the operator had to find it again. Nothing navigates on its own.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import type { WizardData } from "../types";
import { formatMoneyDisplay } from "@/lib/moneyDisplay";

const ORG = "org_1" as Id<"organizations">;
const QUOTE = "quote_1" as Id<"quotes">;
const APP = "app_2048" as Id<"financeApplications">;
const customer = {
  _id: "customer_1" as Id<"customers">, _creationTime: 1764000000000, orgId: ORG,
  firstName: "Sami", lastName: "Khalil",
} satisfies Doc<"customers">;
const wizardData = {
  vehicleId: "vehicle_1", vehiclePrice: 3000, desiredProfit: 0, downPayment: 200, termMonths: 48,
} satisfies WizardData;

const stubs = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  toastError: vi.fn(),
  /** When set, `t` resolves keys from it (the real dictionary); otherwise `t` is the identity. */
  dictionary: null as Record<string, string> | null,
  /** When set, `sales.completeFromQuote` rejects with it. */
  completeError: null as unknown,
  depositCount: 0,
  receiptStatus: "HELD" as "HELD" | "VOIDED",
  cashBalance: null as {
    currency: string; scale: number; totalMinor: number; receivedMinor: number; remainingMinor: number;
  } | null,
  /** `quotes:get`; the default carries no vehicle, so no cash deal can be offered. */
  quote: { _id: "quote_1", items: [] } as Record<string, unknown>,
  /** `memberships:getMyMembership`; null is a caller with no permissions (the default). */
  permissions: null as string[] | null,
  /** Every `applications:createFromQuote` call, and what it does: resolve APP, reject, or wait on `release`. */
  createCalls: [] as unknown[],
  createError: null as unknown,
  createGate: null as Promise<void> | null,
  /** Every `sales:completeFromQuote` call; it waits on `completeGate` when set, then rejects with `completeError` or resolves one sale. */
  completeCalls: [] as unknown[],
  completeGate: null as Promise<void> | null,
}));

vi.mock("@/components/providers/LanguageProvider", () => ({
  useLanguage: () => ({
    t: (key: string) => stubs.dictionary?.[key] ?? key,
    isRtl: stubs.dictionary !== null,
    locale: stubs.dictionary !== null ? "ar" : "en",
  }),
}));
vi.mock("@/components/providers/OrgProvider", () => ({
  useOrg: () => ({ activeOrgId: ORG }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: stubs.push, replace: stubs.replace }),
}));
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (reference: never, args: unknown) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(reference);
      if (name === "financingEconomics:previewCreationQuotation") {
        return { available: false, reason: "NOT_CONFIGURED_COMPANY" };
      }
      if (name === "quotes:get") return stubs.quote;
      if (name === "memberships:getMyMembership") {
        return stubs.permissions ? { permissions: stubs.permissions, isSystemOwnerRole: false } : null;
      }
      if (name === "users:getMe") return { _id: "user_1" };
      if (name === "paymentVouchers:cashQuoteReceiptBalance") return stubs.cashBalance;
      if (name === "paymentVouchers:listQuoteReceipts") {
        return {
          receipts: Array.from({ length: stubs.depositCount }, (_, index) => ({
            _id: `deposit_${index + 1}`, amount: 200, currency: "JOD", status: stubs.receiptStatus,
          })),
          truncated: false,
        };
      }
      if (name === "paymentVouchers:getByDeposit") {
        if (!args || typeof args !== "object" || !("depositId" in args) || typeof args.depositId !== "string") {
          throw new Error("Expected a deposit voucher query");
        }
        const { depositId } = args;
        return {
          voucherNumber: `voucher-${depositId}`, customerNameSnapshot: "Sami Khalil",
          descriptionAr: "عربون", amount: 200, currency: "JOD", issuedAt: 1764000000000,
        };
      }
      return null;
    },
    useMutation: (reference: never) => {
      const name = getFunctionName(reference);
      return async (args: unknown) => {
        if (name === "sales:completeFromQuote") {
          stubs.completeCalls.push(args);
          if (stubs.completeGate) await stubs.completeGate;
          if (stubs.completeError) throw stubs.completeError;
          return ["sale_1"];
        }
        if (name !== "applications:createFromQuote") return null;
        stubs.createCalls.push(args);
        if (stubs.createGate) await stubs.createGate;
        if (stubs.createError) throw stubs.createError;
        return APP;
      };
    },
  };
});
vi.mock("@/hooks/useOrgSettings", () => ({ useOrgSettings: () => null }));
vi.mock("@/lib/htmlToPdf", () => ({ downloadElementAsPdf: vi.fn(async () => true) }));
vi.mock("@/components/ui/sonner", () => ({ toast: { success: vi.fn(), error: stubs.toastError } }));
vi.mock("@/components/deposits/QuoteDepositManager", () => ({ QuoteDepositManager: () => null }));
vi.mock("../../ConsignedSettlementSection", () => ({ ConsignedSettlementSection: () => null }));
vi.mock("../components/RecordDepositDialog", () => ({
  RecordDepositDialog: ({ open, onOpenChange }: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
  }) => open ? (
    <button onClick={() => {
      stubs.depositCount += 1;
      onOpenChange(false);
    }}>Confirm received deposit</button>
  ) : null,
}));
vi.mock("../../QuotePrintTemplate", () => ({ QuotePrintTemplate: () => null }));
vi.mock("../../ReceiptVoucherPrintTemplate", () => ({ ReceiptVoucherPrintTemplate: () => null }));

import { Step4QuoteSuccess } from "./Step4QuoteSuccess";

afterEach(() => {
  cleanup();
  stubs.push.mockClear();
  stubs.replace.mockClear();
  stubs.toastError.mockClear();
  stubs.dictionary = null;
  stubs.completeError = null;
  stubs.depositCount = 0;
  stubs.receiptStatus = "HELD";
  stubs.cashBalance = null;
  stubs.quote = { _id: QUOTE, items: [] };
  stubs.permissions = null;
  stubs.createCalls = [];
  stubs.createError = null;
  stubs.createGate = null;
  stubs.completeCalls = [];
  stubs.completeGate = null;
});

describe("Step4QuoteSuccess — the started application opens its own deal", () => {
  test.each(["en", "ar"] as const)("shows server-proven cash quote balances in %s", async (locale) => {
    const { dictionaries } = await import("@/lib/i18n/dictionaries");
    if (locale === "ar") stubs.dictionary = dictionaries.ar;
    stubs.cashBalance = {
      currency: "JOD", scale: 3, totalMinor: 20_000_000, receivedMinor: 8_000_000,
      remainingMinor: 12_000_000,
    };
    render(<Step4QuoteSuccess paymentType="CASH" wizardData={wizardData} selectedCustomer={customer}
      quoteId={QUOTE} selectedResult={null} onClose={() => {}} />);
    const label = stubs.dictionary?.CashQuoteReceiptRemaining ?? "CashQuoteReceiptRemaining";
    const figures = screen.getByText(label).closest("dl");
    expect(figures?.getAttribute("dir")).toBe(locale === "ar" ? "rtl" : "ltr");
    expect(figures?.textContent).toContain(formatMoneyDisplay(12_000, "JOD", locale, 3));
    expect(figures?.textContent).toContain(formatMoneyDisplay(8_000, "JOD", locale, 3));
  });

  test.each(["en", "ar"] as const)("offers another deposit and keeps both vouchers on the open cash quote (%s)", async (locale) => {
    const { dictionaries } = await import("@/lib/i18n/dictionaries");
    const dictionary = dictionaries[locale];
    if (locale === "ar") stubs.dictionary = dictionary;
    const label = (key: keyof typeof dictionary) => stubs.dictionary?.[key] ?? key;
    const wizard = (
      <Step4QuoteSuccess
        paymentType="CASH"
        wizardData={wizardData}
        selectedCustomer={customer}
        quoteId={QUOTE}
        selectedResult={null}
        onClose={() => {}}
      />
    );
    const { unmount } = render(wizard);

    fireEvent.click(screen.getByRole("button", { name: label("RequestDeposit") }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm received deposit" }));
    expect(screen.getByRole("button", { name: label("DepositRecorded") })).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByRole("button", { name: label("RequestAdditionalDeposit") }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm received deposit" }));

    const vouchers = screen.getByRole("combobox", { name: label("ReceiptVoucherTitle") });
    expect(screen.getByText("voucher-deposit_2")).toBeTruthy();
    fireEvent.change(vouchers, { target: { value: "deposit_1" } });
    expect(screen.getByText("voucher-deposit_1")).toBeTruthy();
    unmount();
    render(wizard);
    expect(screen.getByRole("combobox", { name: label("ReceiptVoucherTitle") })).toBeTruthy();
    expect(screen.getByText("voucher-deposit_2")).toBeTruthy();
  });

  test("the only voided receipt retains its status without a receipt picker", () => {
    stubs.depositCount = 1;
    stubs.receiptStatus = "VOIDED";
    render(
      <Step4QuoteSuccess paymentType="CASH" wizardData={wizardData} selectedCustomer={customer}
        quoteId={QUOTE} selectedResult={null} onClose={() => {}} />,
    );
    expect(screen.queryByRole("combobox", { name: "ReceiptVoucherTitle" })).toBeNull();
    expect(screen.getByText("DepositReceiptVoided")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "DepositRecorded" })).toBeNull();
  });

  test("after starting the application, the primary link targets that application's deal", async () => {
    render(
      <Step4QuoteSuccess
        paymentType="INSTALLMENT"
        wizardData={{} as never}
        selectedCustomer={{ firstName: "سامي", lastName: "خليل" } as Doc<"customers">}
        quoteId={QUOTE}
        selectedResult={null}
        onClose={() => {}}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /StartFinanceApplication/ }));
    const link = await waitFor(() => screen.getByRole("link", { name: /ViewApplication/ }));
    expect(link.getAttribute("href")).toBe(`/${ORG}/applications/${APP}/deal`);
    // No auto-navigation: the operator chooses when to leave the wizard.
    expect(stubs.push).not.toHaveBeenCalled();
    expect(stubs.replace).not.toHaveBeenCalled();
  });
});

describe("Step4QuoteSuccess — SCRUM-69 refusal is shown in the user's language", () => {
  test("ar locale: the finance-held-car refusal renders the Arabic string, not the English server text", async () => {
    const { dictionaries } = await import("@/lib/i18n/dictionaries");
    stubs.dictionary = dictionaries.ar as Record<string, string>;
    const { ConvexError } = await import("convex/values");
    stubs.completeError = new ConvexError({
      code: "SALE_COMPLETES_THROUGH_FINANCE_APPLICATION",
      message: "This car has a finance application in progress. Complete the sale from the deal page.",
    });

    render(
      <Step4QuoteSuccess
        paymentType="CASH"
        wizardData={{} as never}
        selectedCustomer={{ firstName: "سامي", lastName: "خليل" } as Doc<"customers">}
        quoteId={QUOTE}
        selectedResult={null}
        onClose={() => {}}
      />
    );

    // The Submit button's label is a key `t` resolves; the only enabled outline
    // button that is not a deposit control is the submit one.
    const submit = screen.getByRole("button", { name: stubs.dictionary.SubmitSale });
    fireEvent.click(submit);

    await waitFor(() => expect(stubs.toastError).toHaveBeenCalledTimes(1));
    expect(stubs.toastError).toHaveBeenCalledWith(
      "هذه السيارة عليها طلب تمويل قيد المعالجة. أكمل البيع من صفحة الصفقة."
    );
  });
});

describe("Step4QuoteSuccess — SCRUM-1098 a coded createFromQuote refusal is shown in the user's language", () => {
  test("ar locale: Start Finance Application toasts the Arabic text of the consigned-car refusal, not the English server text", async () => {
    const { dictionaries } = await import("@/lib/i18n/dictionaries");
    stubs.dictionary = dictionaries.ar as Record<string, string>;
    const { ConvexError } = await import("convex/values");
    stubs.createError = new ConvexError({
      code: "CASH_DEAL_SOURCED_VEHICLE_REFUSED",
      message: "A consigned car cannot be sold through a cash deal. Use Submit Sale for this car. Nothing has been changed.",
    });
    render(<Step4QuoteSuccess paymentType="INSTALLMENT" wizardData={wizardData} selectedCustomer={customer}
      quoteId={QUOTE} selectedResult={null} onClose={() => {}} />);

    fireEvent.click(screen.getByRole("button", { name: stubs.dictionary.StartFinanceApplication }));

    await waitFor(() => expect(stubs.toastError).toHaveBeenCalledTimes(1));
    expect(stubs.toastError).toHaveBeenCalledWith(dictionaries.ar.ServerError_CASH_DEAL_SOURCED_VEHICLE_REFUSED);
  });
});

/**
 * SCRUM-455 PR 2 (docs/adr/2026-12-05-scrum455-cash-deal-without-finance-steps.md): a single-car CASH quote of a
 * showroom-owned car can open a cash deal, beside the standalone completion, which stays exactly as it was.
 */
describe("Step4QuoteSuccess — a single-car cash quote opens a cash deal (SCRUM-455)", () => {
  const OWNED = { _id: "vehicle_1", year: 2022, make: "Kia", model: "K5", sourceType: "STOCK" } as unknown as Doc<"vehicles">;
  const SECOND = { ...OWNED, _id: "vehicle_3" } as unknown as Doc<"vehicles">;
  const CONSIGNED = { ...OWNED, _id: "vehicle_2", sourceType: "SOURCED" } as unknown as Doc<"vehicles">;
  const SINGLE_CASH_QUOTE = { _id: QUOTE, mode: "CASH", vehicleId: "vehicle_1", vehiclePrice: 3000 };

  beforeEach(() => {
    stubs.quote = SINGLE_CASH_QUOTE;
    stubs.permissions = ["create:sales"];
  });

  function renderStep(props: Partial<Parameters<typeof Step4QuoteSuccess>[0]> = {}) {
    return render(
      <Step4QuoteSuccess paymentType="CASH" wizardData={wizardData} selectedCustomer={customer} quoteId={QUOTE}
        selectedVehicle={OWNED} selectedResult={null} onClose={() => {}} {...props} />,
    );
  }
  const openButton = () => screen.queryByRole("button", { name: stubs.dictionary?.OpenCashDeal ?? "OpenCashDeal" });

  test.each(["en", "ar"] as const)("offers Open cash deal beside the standalone completion (%s)", async (locale) => {
    const { dictionaries } = await import("@/lib/i18n/dictionaries");
    if (locale === "ar") stubs.dictionary = dictionaries.ar;
    renderStep();
    expect(openButton()).toBeTruthy();
    expect(screen.getByRole("button", { name: stubs.dictionary?.SubmitSale ?? "SubmitSale" })).toBeTruthy();
  });

  test("a quote with two cars keeps only the standalone completion", () => {
    stubs.quote = { ...SINGLE_CASH_QUOTE, vehicleItems: [{ vehicleId: "vehicle_1", unitPrice: 1500 }, { vehicleId: "vehicle_3", unitPrice: 1500 }] };
    renderStep({ selectedVehicles: [{ vehicle: OWNED, unitPrice: 1500 }, { vehicle: SECOND, unitPrice: 1500 }] });
    expect(openButton()).toBeNull();
    expect(screen.getByRole("button", { name: "SubmitSale" })).toBeTruthy();
  });

  test("a consigned (SOURCED) car keeps only the standalone completion", () => {
    stubs.quote = { ...SINGLE_CASH_QUOTE, vehicleId: "vehicle_2" };
    renderStep({ selectedVehicle: CONSIGNED });
    expect(openButton()).toBeNull();
    expect(screen.getByRole("button", { name: "SubmitSale" })).toBeTruthy();
  });

  test("a caller without create:sales is not offered it", () => {
    stubs.permissions = ["view:sales"];
    renderStep();
    expect(openButton()).toBeNull();
  });

  test("a car the wizard cannot see, or a quote naming a finance company, is not offered it", () => {
    const { unmount } = renderStep({ selectedVehicle: undefined });
    expect(openButton()).toBeNull();
    unmount();
    stubs.quote = { ...SINGLE_CASH_QUOTE, companyId: "company_1" };
    renderStep();
    expect(openButton()).toBeNull();
  });

  test("an INSTALLMENT quote is unchanged: no cash deal, the finance application stays", () => {
    stubs.quote = { ...SINGLE_CASH_QUOTE, mode: "CONFIGURED_FINANCE_COMPANY" };
    renderStep({ paymentType: "INSTALLMENT" });
    expect(openButton()).toBeNull();
    expect(screen.getByRole("button", { name: /StartFinanceApplication/ })).toBeTruthy();
  });

  test("two clicks open ONE deal, then navigate to its cockpit", async () => {
    let release: () => void = () => {};
    stubs.createGate = new Promise<void>((resolve) => { release = resolve; });
    renderStep();
    const button = openButton();
    if (!button) throw new Error("Open cash deal is not offered");
    fireEvent.click(button);
    fireEvent.click(button);
    expect(stubs.createCalls).toEqual([{ orgId: ORG, quoteId: QUOTE }]);
    expect(button).toHaveProperty("disabled", true);
    expect(button.getAttribute("aria-busy")).toBe("true");
    release();
    await waitFor(() => expect(stubs.push).toHaveBeenCalledExactlyOnceWith(`/${ORG}/applications/${APP}/deal`));
    expect(stubs.createCalls).toHaveLength(1);
    // The deal exists now: the standalone completion is withdrawn, and the deal stays one link away.
    expect(screen.queryByRole("button", { name: "SubmitSale" })).toBeNull();
    expect(screen.getByRole("link", { name: "OpenCashDeal" }).getAttribute("href")).toBe(`/${ORG}/applications/${APP}/deal`);
  });

  // The fixture `playwright/visual/cash-deal-button.visual.spec.ts` paints: the real strip, in each language.
  test.each(["en", "ar"] as const)("writes the %s cash-deal strip for the visual gate", async (locale) => {
    const { dictionaries } = await import("@/lib/i18n/dictionaries");
    stubs.dictionary = dictionaries[locale] as Record<string, string>;
    const { container } = renderStep();
    expect(openButton()).toBeTruthy();
    const directory = process.env.STEP4_CASH_DEAL_VISUAL_FIXTURE_DIR;
    if (directory) {
      const { mkdirSync, writeFileSync } = await import("node:fs");
      const { resolve } = await import("node:path");
      mkdirSync(directory, { recursive: true });
      writeFileSync(resolve(directory, `cash-deal-${locale}.html`), container.innerHTML);
    }
  });

  test("ar: a coded refusal is shown in Arabic, nothing navigates, and the button can be tried again", async () => {
    const { dictionaries } = await import("@/lib/i18n/dictionaries");
    stubs.dictionary = dictionaries.ar as Record<string, string>;
    const { ConvexError } = await import("convex/values");
    stubs.createError = new ConvexError({ code: "CASH_DEAL_NO_FINANCIER_STEP", message: "English server text" });
    renderStep();
    fireEvent.click(openButton()!);
    await waitFor(() => expect(stubs.toastError).toHaveBeenCalledTimes(1));
    expect(stubs.toastError).toHaveBeenCalledWith(dictionaries.ar.ServerError_CASH_DEAL_NO_FINANCIER_STEP);
    expect(stubs.push).not.toHaveBeenCalled();
    await waitFor(() => expect(openButton()).toHaveProperty("disabled", false));
  });

  /**
   * Seat 2 round 1: the two ways to finish this quote compete. Once either is in flight the other must be neither
   * enabled nor called: the server would refuse the loser (SALE_COMPLETES_THROUGH_FINANCE_APPLICATION, or the quote
   * already completed), so offering it is offering a refusal. One lock covers both, set synchronously.
   */
  describe("one completion at a time: Open cash deal and Submit Sale share one in-flight lock", () => {
    const submitButton = () =>
      screen.getByRole("button", { name: /^(SubmitSale|Saving)$/ }) as HTMLButtonElement;
    const gate = () => {
      let release: () => void = () => {};
      const promise = new Promise<void>((resolve) => { release = resolve; });
      return { promise, release: () => release() };
    };

    test("open, then submit: Submit Sale is disabled while the deal opens, and is not called", async () => {
      const held = gate();
      stubs.createGate = held.promise;
      renderStep();
      fireEvent.click(openButton()!);
      expect(submitButton().disabled).toBe(true);
      fireEvent.click(submitButton());
      expect(stubs.completeCalls).toHaveLength(0);
      held.release();
      await waitFor(() => expect(stubs.push).toHaveBeenCalledTimes(1));
      expect(stubs.completeCalls).toHaveLength(0);
    });

    test("submit, then open: Open cash deal is disabled while the sale completes, and is not called", async () => {
      const held = gate();
      stubs.completeGate = held.promise;
      renderStep();
      fireEvent.click(submitButton());
      expect(openButton()).toHaveProperty("disabled", true);
      fireEvent.click(openButton()!);
      expect(stubs.createCalls).toHaveLength(0);
      held.release();
      await waitFor(() => expect(stubs.completeCalls).toHaveLength(1));
      await waitFor(() => expect(openButton()).toBeNull());
      expect(stubs.createCalls).toHaveLength(0);
    });

    // Both clicks inside one act: no re-render between them, so `disabled` cannot help. Only the synchronous lock can.
    test("two clicks in the same tick, either order, start exactly one completion", () => {
      stubs.createGate = gate().promise;
      stubs.completeGate = gate().promise;
      const { unmount } = renderStep();
      act(() => {
        fireEvent.click(openButton()!);
        fireEvent.click(submitButton());
      });
      expect([stubs.createCalls.length, stubs.completeCalls.length]).toEqual([1, 0]);
      unmount();
      stubs.createCalls = [];
      renderStep();
      act(() => {
        fireEvent.click(submitButton());
        fireEvent.click(openButton()!);
      });
      expect([stubs.createCalls.length, stubs.completeCalls.length]).toEqual([0, 1]);
    });

    test.each(["open", "submit"] as const)("after a refused %s, both actions are enabled again", async (first) => {
      const { ConvexError } = await import("convex/values");
      const refusal = new ConvexError({ code: "CASH_DEAL_NO_FINANCIER_STEP", message: "refused" });
      if (first === "open") stubs.createError = refusal;
      else stubs.completeError = refusal;
      renderStep();
      fireEvent.click(first === "open" ? openButton()! : submitButton());
      await waitFor(() => expect(stubs.toastError).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(submitButton().disabled).toBe(false));
      expect(openButton()).toHaveProperty("disabled", false);
    });
  });
});
