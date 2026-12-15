/**
 * SCRUM-1057 part 4 (ADR D8): the unrestricted manual journal screen.
 *  - the memo is the reason (non-empty after trimming); no pre-filled accounting date and no cap at today;
 *  - every active account is listed, with a WARNING (never a refusal) on accounts that are not for manual posting;
 *  - a bank picker on a bank-control line, sent as bankAccountId;
 *  - reversals awaiting approval can be approved (by another person) or dismissed.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ManualJournalTab } from "./ManualJournalTab";
import {
  ACCOUNTS, BANKS, ar, en, installPointerStubs, openCreateDialog, pendingDraft, pendingReversal,
  pickOption, setAmount, setDate, setMemo, setSideCredit, submitCreate,
} from "./__fixtures__/manualJournalScreenKit";

const state: {
  drafts: Array<Record<string, unknown>>;
  reversals: Array<Record<string, unknown>> | undefined;
  banks: Array<Record<string, unknown>>;
  mutations: Map<string, ReturnType<typeof vi.fn>>;
  canViewBanks: boolean;
  locale: "en" | "ar";
} = { drafts: [], reversals: [], banks: [], mutations: new Map(), canViewBanks: true, locale: "en" };

vi.mock("@/components/providers/OrgProvider", () => ({ useOrg: () => ({ activeOrgId: "org_123" }) }));
vi.mock("@/components/providers/LanguageProvider", () => ({
  useLanguage: () => ({
    t: (key: string) => ((state.locale === "ar" ? ar : en) as Record<string, string>)[key] ?? key,
    isRtl: state.locale === "ar",
    locale: state.locale,
  }),
}));
vi.mock("@/hooks/useCurrency", () => ({ useCurrency: () => ({ code: "JOD" }) }));
vi.mock("@/hooks/useCurrencyFormatter", () => ({
  useCurrencyFormatter: () => (n: number) => String(n),
  useCurrencyFormatterInCurrency: () => (n: number, currency: string, digits = 0) => `${currency} ${n.toFixed(digits)}`,
}));
vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({
    isOwner: false,
    isLoading: false,
    canManageFinance: true,
    hasPermission: () => state.canViewBanks,
    hasAllPermissions: () => state.canViewBanks,
  }),
}));
vi.mock("@/components/ui/sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (reference: never, args: unknown) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(reference);
      if (name === "users:getMe") return { _id: "user_me" };
      if (name === "manualJournalCurrency:getManualJournalOrgCurrency") return "JOD";
      if (name === "chartOfAccounts:list") return ACCOUNTS;
      if (name === "bankAccounts:list") return state.banks;
      if (name === "financialAudit:listPendingManualJournals") return state.drafts;
      if (name === "manualJournalReversal:listPendingManualJournalReversals") return state.reversals;
      return undefined;
    },
    useMutation: (reference: never) => {
      const name = getFunctionName(reference);
      if (!state.mutations.has(name)) state.mutations.set(name, vi.fn(async () => ({})));
      return state.mutations.get(name)!;
    },
  };
});

const mutation = (name: string) => state.mutations.get(name);
const calls = (name: string) => state.mutations.get(name)?.mock.calls ?? [];

beforeEach(() => {
  installPointerStubs();
  state.drafts = [];
  state.reversals = [];
  state.banks = BANKS;
  state.canViewBanks = true;
  state.locale = "en";
  state.mutations = new Map();
});
afterEach(() => cleanup());

describe("D8 create form: reason, date and accounts", () => {
  test("the accounting date is empty and has no cap at today", () => {
    render(<ManualJournalTab />);
    openCreateDialog();
    const date = screen.getByTestId("manual-journal-accounting-date") as HTMLInputElement;
    expect(date.value).toBe("");
    expect(date.hasAttribute("max")).toBe(false);
  });

  test("every active account is listed, including accounts not for manual posting and the bank control", async () => {
    render(<ManualJournalTab />);
    openCreateDialog();
    fireEvent.click(screen.getByTestId("journal-line-account-0"));
    expect(await screen.findByRole("option", { name: /Cash on hand/ })).toBeTruthy();
    expect(screen.getByRole("option", { name: /Bank control/ })).toBeTruthy();
    expect(screen.getByRole("option", { name: /Vehicle sales/ })).toBeTruthy();
  });

  test("an account that is not for manual posting shows a warning and does not block the line", async () => {
    render(<ManualJournalTab />);
    openCreateDialog();
    expect(screen.queryByTestId("manual-journal-account-warning-0")).toBeNull();
    await pickOption("journal-line-account-0", /Vehicle sales/);
    const warning = screen.getByTestId("manual-journal-account-warning-0");
    expect(warning.textContent).toContain(en.ManualJournalAccountWarning);
    await pickOption("journal-line-account-1", /Cash on hand/);
    expect(screen.queryByTestId("manual-journal-account-warning-1")).toBeNull();
  });

  test("a whitespace-only memo is refused and nothing is sent", async () => {
    render(<ManualJournalTab />);
    openCreateDialog();
    setMemo("   ");
    setDate("2026-12-01");
    await pickOption("journal-line-account-0", /Cash on hand/);
    await pickOption("journal-line-account-1", /Vehicle sales/);
    await setSideCredit(1);
    setAmount(0, "10");
    setAmount(1, "10");
    await submitCreate();
    expect(await screen.findByText(en.ManualJournalMemoRequired)).toBeTruthy();
    expect(calls("financialAudit:createManualJournal")).toHaveLength(0);
  });

  test("the date is required (no default) and any chosen date is sent as a UTC day, past or future", async () => {
    render(<ManualJournalTab />);
    openCreateDialog();
    setMemo("  Correct the cash account  ");
    await pickOption("journal-line-account-0", /Cash on hand/);
    await pickOption("journal-line-account-1", /Vehicle sales/);
    await setSideCredit(1);
    setAmount(0, "12.5");
    setAmount(1, "12.5");
    await submitCreate();
    expect(await screen.findByText(en.ManualJournalDateRequired)).toBeTruthy();
    expect(calls("financialAudit:createManualJournal")).toHaveLength(0);

    setDate("2031-03-04");
    await submitCreate();
    await waitFor(() => expect(mutation("financialAudit:createManualJournal")).toHaveBeenCalledTimes(1));
    const sent = mutation("financialAudit:createManualJournal")!.mock.calls[0][0] as Record<string, unknown>;
    expect(sent.accountingDate).toBe(Date.UTC(2031, 2, 4));
    expect(sent.memo).toBe("Correct the cash account");
    expect(sent.orgId).toBe("org_123");
    const lines = sent.lines as Array<Record<string, unknown>>;
    expect(lines).toEqual([
      { accountId: "acc_cash", debitMinor: 12500, creditMinor: 0 },
      { accountId: "acc_sales", debitMinor: 0, creditMinor: 12500 },
    ]);
  });
});

describe("D8 create form: bank picker", () => {
  async function fillBankJournal() {
    openCreateDialog();
    setMemo("Cash received at the bank");
    setDate("2026-12-01");
    await pickOption("journal-line-account-0", /Bank control/);
    await pickOption("journal-line-account-1", /Vehicle sales/);
    await setSideCredit(1);
    setAmount(0, "7");
    setAmount(1, "7");
  }

  test("a bank picker appears only on a bank-control line and lists every active bank, whatever its currency", async () => {
    render(<ManualJournalTab />);
    openCreateDialog();
    expect(screen.queryByTestId("journal-line-bank-0")).toBeNull();
    await pickOption("journal-line-account-0", /Bank control/);
    expect(screen.getByTestId("journal-line-bank-0")).toBeTruthy();
    expect(screen.queryByTestId("journal-line-bank-1")).toBeNull();
    fireEvent.click(screen.getByTestId("journal-line-bank-0"));
    expect(await screen.findByRole("option", { name: /Main JOD bank/ })).toBeTruthy();
    expect(screen.getByRole("option", { name: /Dollar bank/ })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /Closed bank/ })).toBeNull();
  });

  test("a bank line without a bank is not sent; with a bank it sends bankAccountId on that line only", async () => {
    render(<ManualJournalTab />);
    await fillBankJournal();
    await submitCreate();
    expect(await screen.findByText(en.ManualJournalBankRequired)).toBeTruthy();
    expect(calls("financialAudit:createManualJournal")).toHaveLength(0);

    await pickOption("journal-line-bank-0", /Main JOD bank/);
    await submitCreate();
    await waitFor(() => expect(mutation("financialAudit:createManualJournal")).toHaveBeenCalledTimes(1));
    const sent = mutation("financialAudit:createManualJournal")!.mock.calls[0][0] as { lines: Array<Record<string, unknown>> };
    expect(sent.lines).toEqual([
      { accountId: "acc_bank", bankAccountId: "bank_jod", debitMinor: 7000, creditMinor: 0 },
      { accountId: "acc_sales", debitMinor: 0, creditMinor: 7000 },
    ]);
  });

  test("changing a bank line to another account drops its bank", async () => {
    render(<ManualJournalTab />);
    await fillBankJournal();
    await pickOption("journal-line-bank-0", /Main JOD bank/);
    await pickOption("journal-line-account-0", /Cash on hand/);
    expect(screen.queryByTestId("journal-line-bank-0")).toBeNull();
    await submitCreate();
    await waitFor(() => expect(mutation("financialAudit:createManualJournal")).toHaveBeenCalledTimes(1));
    const sent = mutation("financialAudit:createManualJournal")!.mock.calls[0][0] as { lines: Array<Record<string, unknown>> };
    expect(sent.lines[0]).toEqual({ accountId: "acc_cash", debitMinor: 7000, creditMinor: 0 });
  });

  test("with no usable bank the picker says so; without permission to see banks it says that", async () => {
    state.banks = [];
    const { unmount } = render(<ManualJournalTab />);
    openCreateDialog();
    await pickOption("journal-line-account-0", /Bank control/);
    expect(screen.getByText(en.ManualJournalNoBanks)).toBeTruthy();
    unmount();
    cleanup();

    state.canViewBanks = false;
    render(<ManualJournalTab />);
    openCreateDialog();
    await pickOption("journal-line-account-0", /Bank control/);
    expect(screen.getByText(en.ManualJournalBanksNoAccess)).toBeTruthy();
  });
});

describe("D8 pending drafts show the bank of a bank line", () => {
  test("the draft card names the bank", () => {
    state.drafts = [pendingDraft({
      lines: [
        { accountId: "acc_bank", bankAccountId: "bank_jod", debitMinor: 5000, creditMinor: 0 },
        { accountId: "acc_sales", debitMinor: 0, creditMinor: 5000 },
      ],
    })];
    render(<ManualJournalTab />);
    expect(within(screen.getByTestId("manual-journal-draft-card")).getByText(/Main JOD bank/)).toBeTruthy();
  });
});

describe("D8 reversals awaiting approval", () => {
  test("loading shows a spinner, empty shows the empty text", () => {
    state.reversals = undefined;
    const { unmount } = render(<ManualJournalTab />);
    expect(screen.getByTestId("manual-journal-reversals-loading")).toBeTruthy();
    unmount();
    state.reversals = [];
    render(<ManualJournalTab />);
    expect(screen.getByText(en.NoPendingManualJournalReversals)).toBeTruthy();
  });

  test("another person's request can be approved and dismissed through the existing doors", async () => {
    state.reversals = [pendingReversal()];
    render(<ManualJournalTab />);
    const card = screen.getByTestId("manual-journal-reversal-card");
    expect(within(card).getByText(/JE-000042/)).toBeTruthy();
    expect(within(card).getByText(/Wrong account/)).toBeTruthy();
    expect(within(card).getByText(/Requester Rana/)).toBeTruthy();
    const approve = screen.getByTestId("approve-reversal-btn") as HTMLButtonElement;
    expect(approve.disabled).toBe(false);
    fireEvent.click(approve);
    await waitFor(() => expect(mutation("manualJournalReversal:approveManualJournalReversal")).toHaveBeenCalledWith({ orgId: "org_123", requestId: "req_1" }));
    fireEvent.click(screen.getByTestId("dismiss-reversal-btn"));
    await waitFor(() => expect(mutation("manualJournalReversal:dismissManualJournalReversal")).toHaveBeenCalledWith({ orgId: "org_123", requestId: "req_1" }));
  });

  test("the requester cannot approve their own request, and sees why", () => {
    state.reversals = [pendingReversal({ requestedBy: "user_me" })];
    render(<ManualJournalTab />);
    expect((screen.getByTestId("approve-reversal-btn") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(en.ManualJournalReversalOwnNotice)).toBeTruthy();
    expect((screen.getByTestId("dismiss-reversal-btn") as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("D8 Arabic", () => {
  test("labels, account names and warnings render in Arabic, and every new key has an Arabic text", async () => {
    state.locale = "ar";
    render(<ManualJournalTab />);
    expect(screen.getByText(ar.PendingManualJournalReversals)).toBeTruthy();
    openCreateDialog();
    fireEvent.click(screen.getByTestId("journal-line-account-0"));
    expect(await screen.findByRole("option", { name: /مبيعات المركبات/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("option", { name: /مبيعات المركبات/ }));
    expect(screen.getByTestId("manual-journal-account-warning-0").textContent).toContain(ar.ManualJournalAccountWarning);
    for (const key of Object.keys(en).filter((k) => k.startsWith("ManualJournal") && k !== "ManualJournalsPilotOffNotice")) {
      expect(ar[key], key).toBeTruthy();
    }
  });
});