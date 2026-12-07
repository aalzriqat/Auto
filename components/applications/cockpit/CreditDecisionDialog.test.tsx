/**
 * SCRUM-455 PR 2 (docs/adr/2026-12-05-scrum455-cash-deal-without-finance-steps.md): no lender decides a cash deal, so
 * `applications.updateStatus` refuses REJECTED on one (CASH_DEAL_CANNOT_BE_REJECTED). The approval dialog therefore does
 * not offer the rejection on a cash deal, says why, and keeps it on every financed deal.
 *
 * The cockpit learns "cash deal" from the server's own rail (`isCashDealRail`: CREDIT_DECISION is NOT_APPLICABLE exactly
 * when `isCashDealApplication` holds), so the last test drives the real wiring through `DealClosingDialogs`.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

// The shared DialogContent reads the language for its close button; the dialog's own copy comes through `t`.
vi.mock("@/components/providers/LanguageProvider", () => ({
  useLanguage: () => ({ t: (key: string) => key, isRtl: false, locale: "en" }),
}));
import { dictionaries } from "@/lib/i18n/dictionaries";
import { CreditDecisionDialog } from "./CreditDecisionDialog";
import { DealClosingDialogs } from "./DealClosingDialogs";
import type { DealCockpitData } from "./DealStagePresentation";

afterEach(cleanup);

const identity = (key: string) => key;

function renderDialog(
  cashDeal: boolean | undefined,
  t: (key: string) => string = identity,
  { canApprove = true, isOwnDeal = false }: { canApprove?: boolean; isOwnDeal?: boolean } = {},
) {
  return render(
    <CreditDecisionDialog open submitting={false} error={null} canApprove={canApprove} canReject isOwnDeal={isOwnDeal}
      cashDeal={cashDeal} t={t} onOpenChange={() => {}} onSubmit={() => {}} />,
  );
}

/** Words that name a lender or financing, in either language. None may appear on a cash deal's dialog. */
const LENDER_WORDS = /financ|lender|تمويل/i;

describe("CreditDecisionDialog — a cash deal is approved or cancelled, never rejected", () => {
  test("a financed deal still offers both outcomes", () => {
    renderDialog(false);
    expect(screen.getAllByRole("radio").map((radio) => radio.dataset.testid)).toEqual([
      "credit-decision-APPROVED",
      "credit-decision-REJECTED",
    ]);
    expect(screen.queryByText("CreditDecisionCashDealNoReject")).toBeNull();
  });

  test("the default (no cash flag) is the financed dialog", () => {
    renderDialog(undefined);
    expect(screen.getByTestId("credit-decision-REJECTED")).toBeTruthy();
  });

  test.each(["en", "ar"] as const)("a cash deal offers approval only and says how to stop it (%s)", (locale) => {
    const dictionary = dictionaries[locale] as Record<string, string>;
    renderDialog(true, (key) => dictionary[key] ?? key);
    expect(screen.getAllByRole("radio").map((radio) => radio.dataset.testid)).toEqual(["credit-decision-APPROVED"]);
    expect(screen.queryByTestId("credit-decision-REJECTED")).toBeNull();
    expect(screen.getByText(dictionary.CreditDecisionCashDealNoReject)).toBeTruthy();
  });

  test.each(["en", "ar"] as const)("a cash deal is titled and worded as a cash approval, naming no lender (%s)", (locale) => {
    const dictionary = dictionaries[locale] as Record<string, string>;
    renderDialog(true, (key) => dictionary[key] ?? key);
    const dialog = screen.getByRole("dialog");
    expect(screen.getByRole("heading", { name: dictionary.CashDealApprovalTitle })).toBeTruthy();
    expect(screen.getByText(dictionary.CashDealApprovalDesc)).toBeTruthy();
    expect(screen.getByTestId("credit-decision-APPROVED").textContent).toBe(
      dictionary.CashDealApproveOption + dictionary.CashDealApproveHint,
    );
    expect(screen.getByRole("button", { name: dictionary.CashDealApproveConfirm })).toBeTruthy();
    // The note says the deal has no lender; every other line must not mention one at all.
    const withoutNote = (dialog.textContent ?? "").replace(dictionary.CreditDecisionCashDealNoReject, "");
    expect(withoutNote).not.toMatch(LENDER_WORDS);
  });

  test.each(["en", "ar"] as const)("a cash deal's refusal reasons name the approval, not a lender (%s)", (locale) => {
    const dictionary = dictionaries[locale] as Record<string, string>;
    const t = (key: string) => dictionary[key] ?? key;
    const { unmount } = renderDialog(true, t, { canApprove: false });
    expect(screen.getByTestId("credit-decision-APPROVED").textContent).toContain(dictionary.CashDealApproveNeedsPermission);
    unmount();
    renderDialog(true, t, { isOwnDeal: true });
    expect(screen.getByTestId("credit-decision-APPROVED").textContent).toContain(dictionary.CashDealOwnDeal);
    expect(dictionary.CashDealApproveNeedsPermission + dictionary.CashDealOwnDeal).not.toMatch(LENDER_WORDS);
  });

  // B1 (owner ruling c26609): the server lets another Manager OR an owner approve it (a genuine owner even their own CASH
  // deal), so the refusal must not say a Manager is the only way.
  test.each([
    ["en", /\bManager\b/, /\bowner\b/i],
    ["ar", /مدير/, /مالك/],
  ] as const)("the own-deal refusal states the real rule: another Manager or an owner (%s)", (locale, manager, owner) => {
    const text = (dictionaries[locale] as Record<string, string>).CashDealOwnDeal;
    expect(text).toMatch(manager);
    expect(text).toMatch(owner);
  });

  test.each(["en", "ar"] as const)("a financed deal keeps the finance company's wording (%s)", (locale) => {
    const dictionary = dictionaries[locale] as Record<string, string>;
    renderDialog(false, (key) => dictionary[key] ?? key);
    expect(screen.getByRole("heading", { name: dictionary.RecordCreditDecisionTitle })).toBeTruthy();
    expect(screen.getByText(dictionary.RecordCreditDecisionDesc)).toBeTruthy();
    expect(screen.getByTestId("credit-decision-APPROVED").textContent).toBe(
      dictionary.CreditDecisionApproved + dictionary.CreditDecisionApprovedHint,
    );
    expect(screen.getByRole("button", { name: dictionary.RecordCreditDecisionConfirm })).toBeTruthy();
  });

  test("the cockpit passes the server's cash verdict: the CREDIT_DECISION stage NOT_APPLICABLE hides the rejection", () => {
    const creditDecision = {
      deciding: true, submitting: false, error: null, canApprove: true, canReject: true, isOwnDeal: false,
      documentsIncomplete: false, onOpenChange: () => {}, onSubmit: () => {},
    };
    const dealWith = (state: string) =>
      ({ stages: [{ key: "CREDIT_DECISION", state }, { key: "HANDOVER", state: "CURRENT" }] }) as unknown as DealCockpitData;
    const props = {
      creditDecision, handoverEvidence: null,
      handoverManagementProfit: { managementProfitMinor: null, managementProfitClassification: null },
      factor: 1000, money: (minor: number) => String(minor), t: identity,
    } as unknown as Omit<Parameters<typeof DealClosingDialogs>[0], "deal">;

    const { unmount } = render(<DealClosingDialogs {...props} deal={dealWith("NOT_APPLICABLE")} />);
    expect(screen.queryByTestId("credit-decision-REJECTED")).toBeNull();
    unmount();
    render(<DealClosingDialogs {...props} deal={dealWith("CURRENT")} />);
    expect(screen.getByTestId("credit-decision-REJECTED")).toBeTruthy();
  });
});
