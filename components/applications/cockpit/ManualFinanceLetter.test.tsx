/**
 * SCRUM-1067: the approval letter of a finance company that is not set up ("Other"), on the deal cockpit.
 *
 * The amounts are in USD (scale 2), deliberately not the organisation default, so a figure parsed or shown at a
 * guessed scale fails here. Translations are the real EN/AR dictionaries.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConvexError } from "convex/values";
import type { Id } from "@/convex/_generated/dataModel";
import { dictionaries } from "@/lib/i18n/dictionaries";

const mocks = vi.hoisted(() => ({
  locale: "en" as "en" | "ar",
  record: vi.fn(),
  names: ["Capital Bank", "Bank Al Etihad"] as string[] | undefined,
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

vi.mock("@/components/providers/LanguageProvider", async () => {
  const { dictionaries: dict } = await import("@/lib/i18n/dictionaries");
  return {
    useLanguage: () => ({
      locale: mocks.locale,
      isRtl: mocks.locale === "ar",
      dir: mocks.locale === "ar" ? "rtl" : "ltr",
      t: (key: string) => (dict[mocks.locale] as Record<string, string>)[key] ?? key,
    }),
  };
});
vi.mock("@/components/ui/sonner", () => ({ toast: mocks.toast }));
vi.mock("convex/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("convex/react")>()),
  useMutation: () => mocks.record,
  useQuery: () => mocks.names,
}));

import { ManualFinanceLetterCard } from "./ManualFinanceLetterCard";
import { ManualFinanceLetterDialog } from "./ManualFinanceLetterDialog";
import { useManualLetterDialog } from "./useManualLetterDialog";
import { useDealFinanceDecision } from "./useDealFinanceDecision";
import {
  manualLetterAvailability,
  manualLetterCorrections,
  minorToMajorText,
  type ManualFinanceWiring,
} from "./manualFinanceLetterActions";
import { buildEarlyDealStep } from "./dealEarlyWorkflow";
import { buildManualFinanceWiring } from "./useFinancedDealLetterDecision";
import { deriveStepChecklist } from "./dealStepChecklist";
import type { FinanceDecisionWiring } from "./DealCockpitViewProps";

const en = dictionaries.en as Record<string, string>;
const ar = dictionaries.ar as Record<string, string>;
const ORG = "org_1" as Id<"organizations">;
const APP = "app_1" as Id<"financeApplications">;

function wiring(overrides: Partial<ManualFinanceWiring> = {}): ManualFinanceWiring {
  return {
    orgId: ORG,
    applicationId: APP,
    letter: null,
    letterRecorded: false,
    salePriceMinor: 1_250_000,
    denomination: { code: "USD", scale: 2 },
    status: "APPROVED",
    closed: false,
    handedOver: false,
    canEnterLetter: true,
    isOwnDeal: false,
    ...overrides,
  };
}
const LETTER = { approvedAmountMinor: 1_300_000, financierName: "Capital Bank", dealerSendsMinor: 25_000 };
const track = <T,>(run: () => Promise<T>) => run();

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  mocks.locale = "en";
  mocks.names = ["Capital Bank", "Bank Al Etihad"];
});

describe("who may enter the letter", () => {
  test("the deal's own salesperson is told another approver enters it, and is offered no form", () => {
    render(<ManualFinanceLetterCard manual={wiring({ isOwnDeal: true })} onOpenLetter={vi.fn()} />);
    expect(screen.getByText(en.ManualLetterNotOwnDeal)).toBeTruthy();
    expect(screen.queryByRole("button", { name: en.EnterApprovalLetterAction })).toBeNull();
  });

  test("the salesperson hears the same sentence whether or not they hold the permission", () => {
    expect(manualLetterAvailability(wiring({ isOwnDeal: true, canEnterLetter: false })).reasonKey).toBe("ManualLetterNotOwnDeal");
  });

  test("an approver who is not the salesperson is offered the form", () => {
    const open = vi.fn();
    render(<ManualFinanceLetterCard manual={wiring()} onOpenLetter={open} />);
    fireEvent.click(screen.getByRole("button", { name: en.EnterApprovalLetterAction }));
    expect(open).toHaveBeenCalledTimes(1);
  });

  test("without the permission, a closed deal, or an application not yet approved: the reason, never the button", () => {
    expect(manualLetterAvailability(wiring({ canEnterLetter: false })).reasonKey).toBe("ManualLetterNeedsApprover");
    expect(manualLetterAvailability(wiring({ closed: true })).reasonKey).toBe("FinanceDecisionClosed");
    expect(manualLetterAvailability(wiring({ status: "UNDER_REVIEW" })).reasonKey).toBe("ManualLetterNeedsApprovedApplication");
    expect(manualLetterAvailability(wiring({ handedOver: true })).reasonKey).toBe("ManualLetterSealedByHandover");
  });
});

describe("the card", () => {
  test("marks the quotation not applicable instead of offering it", () => {
    render(<ManualFinanceLetterCard manual={wiring()} onOpenLetter={vi.fn()} />);
    expect(screen.getByText(en.ManualLetterQuotationNotApplicable)).toBeTruthy();
    expect(screen.queryByRole("button", { name: en.RecordQuotationAction })).toBeNull();
  });

  test("shows the difference the dealership keeps when the letter approves more than the sale price", () => {
    render(<ManualFinanceLetterCard manual={wiring({ letter: LETTER, letterRecorded: true })} onOpenLetter={vi.fn()} />);
    const excess = screen.getByTestId("manual-letter-excess");
    expect(excess.textContent).toContain(en.ManualLetterAboveSalePriceLabel);
    // The display policy drops a whole figure's zero decimals (lib/moneyDisplay).
    expect(excess.textContent).toContain("500 USD");
  });

  test("shows no difference to a caller who may not see the sale price", () => {
    render(<ManualFinanceLetterCard manual={wiring({ letter: LETTER, salePriceMinor: null })} onOpenLetter={vi.fn()} />);
    expect(screen.queryByTestId("manual-letter-excess")).toBeNull();
  });

  test("an unreadable currency is said, and no amount is guessed or offered for entry", () => {
    const manual = wiring({ denomination: null, letter: LETTER, letterRecorded: true });
    render(<ManualFinanceLetterCard manual={manual} onOpenLetter={vi.fn()} />);
    expect(screen.getAllByText(en.ManualLetterCurrencyUnreadable).length).toBeGreaterThan(0);
    expect(screen.queryByText(/JOD/)).toBeNull();
    expect(screen.queryByRole("button", { name: en.CorrectApprovalLetterAction })).toBeNull();
  });

  test("a recorded letter this role may not read is said to be entered, not missing", () => {
    render(<ManualFinanceLetterCard manual={wiring({ letterRecorded: true, canEnterLetter: false })} onOpenLetter={vi.fn()} />);
    expect(screen.getByText(en.ManualLetterHidden)).toBeTruthy();
  });
});

describe("the letter submit", () => {
  test("sends exactly the name typed and the amounts at the deal's own scale", async () => {
    mocks.record.mockResolvedValue(APP);
    const onClose = vi.fn();
    render(<ManualFinanceLetterDialog manual={wiring()} track={track} onClose={onClose} />);
    fireEvent.change(screen.getByLabelText(en.ManualLetterFinancierLabel), { target: { value: " Jordan Ahli Finance " } });
    fireEvent.change(screen.getByLabelText(new RegExp(en.ManualLetterApprovedLabel)), { target: { value: "13000.5" } });
    fireEvent.change(screen.getByLabelText(new RegExp(en.ManualLetterDealerSendsLabel)), { target: { value: "250" } });
    fireEvent.click(screen.getByRole("button", { name: en.EnterApprovalLetterAction }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(mocks.record).toHaveBeenCalledTimes(1);
    expect(mocks.record.mock.calls[0][0]).toStrictEqual({
      orgId: ORG,
      applicationId: APP,
      approvedAmountMinor: 1_300_050,
      financierName: " Jordan Ahli Finance ",
      dealerSendsMinor: 25_000,
    });
  });

  test("a figure finer than the currency holds is refused before anything is sent", () => {
    render(<ManualFinanceLetterDialog manual={wiring()} track={track} onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(en.ManualLetterFinancierLabel), { target: { value: "Capital Bank" } });
    fireEvent.change(screen.getByLabelText(new RegExp(en.ManualLetterApprovedLabel)), { target: { value: "13000.005" } });
    fireEvent.change(screen.getByLabelText(new RegExp(en.ManualLetterDealerSendsLabel)), { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: en.EnterApprovalLetterAction }));
    expect(screen.getByText(en.AmountTooPrecise)).toBeTruthy();
    expect(mocks.record).not.toHaveBeenCalled();
  });

  test("after handover only S is typed; the stored G and name are shown and sent unchanged", async () => {
    mocks.record.mockResolvedValue(APP);
    const onClose = vi.fn();
    const manual = wiring({ letter: LETTER, letterRecorded: true, handedOver: true });
    render(<ManualFinanceLetterDialog manual={manual} track={track} onClose={onClose} />);
    expect(screen.queryByLabelText(en.ManualLetterFinancierLabel)).toBeNull();
    expect(screen.getByText("Capital Bank")).toBeTruthy();
    const sends = screen.getByLabelText(new RegExp(en.ManualLetterDealerSendsLabel)) as HTMLInputElement;
    expect(sends.value).toBe("250");
    fireEvent.change(sends, { target: { value: "300" } });
    fireEvent.click(screen.getByRole("button", { name: en.CorrectDealerSendsAction }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(mocks.record.mock.calls[0][0]).toStrictEqual({
      orgId: ORG, applicationId: APP, approvedAmountMinor: 1_300_000, financierName: "Capital Bank", dealerSendsMinor: 30_000,
    });
  });

  test("a suggested name fills the field", () => {
    render(<ManualFinanceLetterDialog manual={wiring()} track={track} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Bank Al Etihad" }));
    expect((screen.getByLabelText(en.ManualLetterFinancierLabel) as HTMLInputElement).value).toBe("Bank Al Etihad");
  });

  test("suggestions say when they are loading and when there are none", () => {
    mocks.names = undefined;
    const { unmount } = render(<ManualFinanceLetterDialog manual={wiring()} track={track} onClose={vi.fn()} />);
    expect(screen.getByText(en.ManualLetterSuggestionsLoading)).toBeTruthy();
    unmount();
    mocks.names = [];
    render(<ManualFinanceLetterDialog manual={wiring()} track={track} onClose={vi.fn()} />);
    expect(screen.getByText(en.ManualLetterSuggestionsEmpty)).toBeTruthy();
  });
});

describe("refusals", () => {
  const CODES = [
    "MANUAL_FINANCE_QUOTATION_NOT_APPLICABLE",
    "MANUAL_FINANCE_LETTER_NOT_APPROVED",
    "MANUAL_FINANCIER_IS_CONFIGURED_COMPANY",
    "DEAL_ECONOMICS_FORWARD_LIVE",
  ] as const;

  test.each(CODES)("%s has its own English and Arabic text", (code) => {
    const key = `ServerError_${code}`;
    expect(en[key]).toBeTruthy();
    expect(ar[key]).toBeTruthy();
    expect(ar[key]).not.toBe(en[key]);
  });

  test.each(["en", "ar"] as const)("a coded refusal stays in the open dialog in the user's language (%s)", async (locale) => {
    mocks.locale = locale;
    const dict = dictionaries[locale] as Record<string, string>;
    mocks.record.mockRejectedValue(
      new ConvexError({ code: "MANUAL_FINANCIER_IS_CONFIGURED_COMPANY", message: "This name is a finance company that is already set up." }),
    );
    const onClose = vi.fn();
    render(<ManualFinanceLetterDialog manual={wiring({ letter: LETTER })} track={track} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: dict.CorrectApprovalLetterAction }));
    expect((await screen.findByRole("alert")).textContent).toBe(dict.ServerError_MANUAL_FINANCIER_IS_CONFIGURED_COMPANY);
    expect(onClose).not.toHaveBeenCalled();
  });

  test("a refusal that arrives after the dialog closed is a toast, not lost", async () => {
    let refuse: (error: unknown) => void = () => {};
    mocks.record.mockReturnValue(new Promise((_, reject) => { refuse = reject; }));
    const { unmount } = render(<ManualFinanceLetterDialog manual={wiring({ letter: LETTER })} track={track} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: en.CorrectApprovalLetterAction }));
    unmount();
    await act(async () => {
      refuse(new ConvexError({ code: "DEAL_ECONOMICS_FORWARD_LIVE", message: "forward live" }));
    });
    expect(mocks.toast.warning).toHaveBeenCalledWith(en.ServerError_DEAL_ECONOMICS_FORWARD_LIVE);
  });
});

function DecisionHarness({ manual }: Readonly<{ manual: ManualFinanceWiring }>) {
  const facts = {
    approvedPurchaseRecorded: false, submittedQuotationMinor: null, approvedPurchaseAmountMinor: null,
    financeCompanyFundedPortionMinor: null, unfinancedPortionMinor: null, approvedFinancingAmountMinor: null,
    approvalExcessMinor: null, customerFirstPaymentMinor: null, dealerContributionMinor: null,
    customerGapToFinanceCompanyAppliedMinor: null, appliedLtvPercent: null, closed: false, ltvMissing: false,
    handedOver: false, appraisalAmountMinor: null,
  };
  const financeDecision = {
    facts, manual, currency: "USD", canRecordQuotation: true, canRecordApproval: true, canEstablishLtvPercent: true,
    canRecordAppraisal: true, isOwnDeal: false, calculation: { state: "LOADING" }, appraisal: null,
    onRecordQuotation: vi.fn(), onRecordApproved: vi.fn(), onReopenApproved: vi.fn(), onRecordAppraisal: vi.fn(),
  } as unknown as FinanceDecisionWiring;
  const actions = useDealFinanceDecision({
    financeDecision, decisionFactor: 100, decisionMoney: (minor) => String(minor), trackStep: track, t: (key) => en[key] ?? key,
  });
  return (
    <>
      {actions.panel}
      <button type="button" onClick={actions.openDialog.RECORD_MANUAL_LETTER}>focus</button>
      {actions.dialogs}
    </>
  );
}

describe("the finance-decision panel of a manual deal", () => {
  test("shows the letter card, not the quotation card, and the focus-row target opens the letter form", () => {
    render(<DecisionHarness manual={wiring()} />);
    expect(screen.getByText(en.ManualLetterQuotationNotApplicable)).toBeTruthy();
    expect(screen.queryByRole("button", { name: en.RecordQuotationAction })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "focus" }));
    expect(screen.getByRole("dialog").textContent).toContain(en.ManualLetterDialogDesc);
  });
});

function PinnedHarness({ manual }: Readonly<{ manual: ManualFinanceWiring }>) {
  const letter = useManualLetterDialog(manual, track);
  return (
    <>
      <button type="button" onClick={letter.open}>open</button>
      {letter.dialog}
    </>
  );
}

describe("the dialog is pinned to the letter it was opened on", () => {
  test("someone else's change closes it and says so", () => {
    const { rerender } = render(<PinnedHarness manual={wiring({ letter: LETTER })} />);
    fireEvent.click(screen.getByRole("button", { name: "open" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    rerender(<PinnedHarness manual={wiring({ letter: { ...LETTER, dealerSendsMinor: 1 } })} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mocks.toast.info).toHaveBeenCalledWith(en.ManualLetterChanged);
  });

  test("another deal never shows under a dialog opened for the first", () => {
    const { rerender } = render(<PinnedHarness manual={wiring()} />);
    fireEvent.click(screen.getByRole("button", { name: "open" }));
    rerender(<PinnedHarness manual={wiring({ applicationId: "app_2" as Id<"financeApplications"> })} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("the stage rail", () => {
  const decision = (manual: ManualFinanceWiring) => ({ manual } as unknown as FinanceDecisionWiring);
  const step = (manual: ManualFinanceWiring, blocker: string) =>
    buildEarlyDealStep({
      deal: { status: "APPROVED", money: null } as never,
      app: undefined,
      liveStage: { key: "APPROVED_PURCHASE", state: "BLOCKED", blocker } as never,
      isOwnDeal: manual.isOwnDeal,
      canApproveApplication: manual.canEnterLetter,
      canReviewApplication: true,
      canViewApplications: true,
      documentsIncomplete: false,
      financeDecision: decision(manual),
      openGap: vi.fn(),
      recordCreditStatus: vi.fn(),
      openCredit: vi.fn(),
    });

  test("waiting on the letter, the focus row opens the letter form", () => {
    expect(step(wiring(), "NoApprovalLetter")).toMatchObject({
      stageKey: "APPROVED_PURCHASE", actionKey: "EnterApprovalLetterAction", opens: "RECORD_MANUAL_LETTER", unavailableReasonKey: undefined,
    });
  });

  test("for the salesperson the focus row gives the card's reason", () => {
    expect(step(wiring({ isOwnDeal: true }), "NoApprovalLetter")).toMatchObject({ unavailableReasonKey: "ManualLetterNotOwnDeal" });
  });

  test("the checklist names the letter", () => {
    const items = deriveStepChecklist({ stageKey: "APPROVED_PURCHASE", stageState: "BLOCKED", blocker: "NoApprovalLetter" } as never);
    expect(items?.[0].labelKey).toBe("ChecklistApprovalLetterEntered");
  });

  test("the completed stage offers the letter correction before handover and the S correction after it", () => {
    const open = vi.fn();
    expect(manualLetterCorrections("APPROVED_PURCHASE", wiring({ letter: LETTER }), open)).toEqual([
      { labelKey: "CorrectApprovalLetterAction", onOpen: open },
    ]);
    expect(manualLetterCorrections("APPROVED_PURCHASE", wiring({ letter: LETTER, handedOver: true }), open)).toEqual([
      { labelKey: "CorrectDealerSendsAction", onOpen: open },
    ]);
    expect(manualLetterCorrections("APPROVED_PURCHASE", wiring({ letter: LETTER, closed: true }), open)).toEqual([]);
  });
});

describe("the wiring", () => {
  const app = {
    _id: APP,
    quoteModeAtSubmission: "MANUAL_FINANCE_COMPANY" as const,
    status: "APPROVED",
    salespersonId: "user_sales" as Id<"users">,
    economicsCurrency: "USD",
    targetSellingAmountMinor: 1_250_000,
  };
  const build = (overrides: Record<string, unknown> = {}, operatorId = "user_mgr" as Id<"users">) =>
    buildManualFinanceWiring({ orgId: ORG, app: { ...app, ...overrides }, stages: [], operatorId, canEnterLetter: true });

  test("only a manual application gets it", () => {
    expect(build()).toBeDefined();
    expect(build({ companyId: "fc_1" })).toBeUndefined();
    expect(build({ quoteModeAtSubmission: "CASH" })).toBeUndefined();
  });

  test("the salesperson is recognised, and a non-canonical currency is unreadable rather than defaulted", () => {
    expect(build({}, "user_sales" as Id<"users">)?.isOwnDeal).toBe(true);
    expect(build({ economicsCurrency: "usd" })?.denomination).toBeNull();
    expect(build({ economicsCurrency: undefined })?.denomination).toBeNull();
  });

  test("stored amounts round-trip through the field text exactly", () => {
    expect(minorToMajorText(1_300_050, 2)).toBe("13000.5");
    expect(minorToMajorText(5, 3)).toBe("0.005");
    expect(minorToMajorText(7, 0)).toBe("7");
  });
});
