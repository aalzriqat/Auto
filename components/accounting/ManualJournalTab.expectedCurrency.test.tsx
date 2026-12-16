/**
 * SCRUM-1146 item 7 (backend: SCRUM-1142). The screen must:
 *  - send `expectedCurrency` on create = the journal currency the form scaled the amounts with (never the org currency
 *    when an account or bank restricts it), and show the server's coded refusals in the user's language;
 *  - show every pending draft in the draft's OWN saved currency; a draft with no saved currency says so, cannot be
 *    approved, and can still be rejected;
 *  - show the approval refusals CHANGED / UNRECORDED translated.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { toast } from "@/components/ui/sonner";
import { ManualJournalTab } from "./ManualJournalTab";
import {
  ACCOUNTS, BANKS, ar, en, installPointerStubs, openCreateDialog, pendingDraft, pickOption, setAmount, setDate, setMemo,
  setSideCredit, submitCreate,
} from "./__fixtures__/manualJournalScreenKit";

const state: {
  drafts: Array<Record<string, unknown>>;
  mutations: Map<string, ReturnType<typeof vi.fn>>;
  locale: "en" | "ar";
  orgCurrency: string | undefined;
  accounts: Array<Record<string, unknown>>;
} = { drafts: [], mutations: new Map(), locale: "en", orgCurrency: "JOD", accounts: ACCOUNTS as Array<Record<string, unknown>> };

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
  usePermissions: () => ({ isOwner: false, isLoading: false, canManageFinance: true, hasPermission: () => true, hasAllPermissions: () => true }),
}));
vi.mock("@/components/ui/sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (reference: never, args: unknown) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(reference);
      if (name === "users:getMe") return { _id: "user_me" };
      if (name === "manualJournalCurrency:getManualJournalOrgCurrency") return state.orgCurrency;
      if (name === "chartOfAccounts:list") return state.accounts;
      if (name === "bankAccounts:list") return BANKS;
      if (name === "financialAudit:listPendingManualJournals") return state.drafts;
      if (name === "manualJournalReversal:listPendingManualJournalReversals") return [];
      return undefined;
    },
    useMutation: (reference: never) => {
      const name = getFunctionName(reference);
      if (!state.mutations.has(name)) state.mutations.set(name, vi.fn(async () => ({})));
      return state.mutations.get(name)!;
    },
  };
});

const CREATE = "financialAudit:createManualJournal";
const APPROVE = "financialAudit:approveManualJournal";
const calls = (name: string) => state.mutations.get(name)?.mock.calls ?? [];
const toastError = toast.error as unknown as ReturnType<typeof vi.fn>;

beforeEach(() => {
  installPointerStubs();
  Object.assign(state, { drafts: [], mutations: new Map(), locale: "en", orgCurrency: "JOD", accounts: ACCOUNTS });
  toastError.mockClear();
});
afterEach(() => cleanup());

async function fillTwoLines(first: RegExp, second: RegExp, amount = "12.50", bankFirst?: RegExp) {
  openCreateDialog();
  setMemo("Expected currency");
  setDate("2026-12-01");
  await pickOption("journal-line-account-0", first);
  await pickOption("journal-line-account-1", second);
  if (bankFirst) await pickOption("journal-line-bank-0", bankFirst);
  await setSideCredit(1, state.locale === "ar" ? ar.Credit : "Credit");
  setAmount(0, amount);
  setAmount(1, amount);
}
const sent = () => calls(CREATE)[0][0] as { expectedCurrency?: string; lines: Array<Record<string, unknown>> };

describe("create sends the currency the form scaled the amounts with", () => {
  test("a USD-restricted account in a JOD organization sends expectedCurrency USD, never JOD", async () => {
    render(<ManualJournalTab />);
    await fillTwoLines(/Dollar clearing/, /Vehicle sales/);
    await submitCreate();
    await waitFor(() => expect(calls(CREATE)).toHaveLength(1));
    expect(sent().expectedCurrency).toBe("USD");
    expect(sent().lines[0]).toMatchObject({ debitMinor: 1250 });
  });

  test("no restriction: the organization currency is sent", async () => {
    render(<ManualJournalTab />);
    await fillTwoLines(/Cash on hand/, /Vehicle sales/);
    await submitCreate();
    await waitFor(() => expect(calls(CREATE)).toHaveLength(1));
    expect(sent().expectedCurrency).toBe("JOD");
  });

  test("a USD bank picked before the amounts are typed sends USD with no drift notice", async () => {
    render(<ManualJournalTab />);
    await fillTwoLines(/Bank control/, /Vehicle sales/, "7", /Dollar bank/);
    expect(screen.queryByTestId("manual-journal-currency-drift")).toBeNull();
    await submitCreate();
    await waitFor(() => expect(calls(CREATE)).toHaveLength(1));
    expect(sent().expectedCurrency).toBe("USD");
    expect(sent().lines[0]).toMatchObject({ debitMinor: 700 });
  });

  test("a USD bank picked after the amounts were typed in JOD shows the drift notice and sends USD only after confirming", async () => {
    render(<ManualJournalTab />);
    await fillTwoLines(/Bank control/, /Vehicle sales/, "7");
    await pickOption("journal-line-bank-0", /Dollar bank/);
    expect(screen.getByTestId("manual-journal-currency-drift").textContent).toMatch(/JOD.*USD|USD.*JOD/);
    expect((screen.getByTestId("submit-manual-journal-btn") as HTMLButtonElement).disabled).toBe(true);
    expect(calls(CREATE)).toHaveLength(0);
    fireEvent.click(screen.getByTestId("manual-journal-currency-drift-confirm"));
    await waitFor(() => expect((screen.getByTestId("submit-manual-journal-btn") as HTMLButtonElement).disabled).toBe(false));
    await submitCreate();
    await waitFor(() => expect(calls(CREATE)).toHaveLength(1));
    expect(sent().expectedCurrency).toBe("USD");
    expect(sent().lines[0]).toMatchObject({ debitMinor: 700 });
  });
  async function notAsEnteredIsShown(locale: "en" | "ar", expected: string) {
    state.locale = locale;
    state.mutations.set(
      CREATE,
      vi.fn(async () => {
        throw new ConvexError({ code: "MANUAL_JOURNAL_CURRENCY_NOT_AS_ENTERED", message: "raw english", enteredCurrency: "USD", currentCurrency: "JOD" });
      }),
    );
    render(<ManualJournalTab />);
    await fillTwoLines(locale === "ar" ? /تسوية الدولار/ : /Dollar clearing/, locale === "ar" ? /مبيعات المركبات/ : /Vehicle sales/);
    await submitCreate();
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(String(toastError.mock.calls[0][0])).toContain(expected);
    expect(String(toastError.mock.calls[0][0])).not.toContain("raw english");
  }
  test("a NOT_AS_ENTERED refusal is shown in English with both currencies filled in", () =>
    notAsEnteredIsShown("en", "These amounts were entered in USD, but this journal would be saved in JOD."));
  test("a NOT_AS_ENTERED refusal is shown in Arabic with both currencies filled in", () =>
    notAsEnteredIsShown("ar", "أُدخلت هذه المبالغ بعملة USD، لكن القيد سيُحفظ بعملة JOD."));
});
describe("pending draft cards use the draft's own saved currency", () => {
  const cash = (minor: number) => [
    { accountId: "acc_cash", debitMinor: minor, creditMinor: 0 },
    { accountId: "acc_sales", debitMinor: 0, creditMinor: minor },
  ];
  const card = () => screen.getByTestId("manual-journal-draft-card");

  test("a draft saved in USD on unrestricted accounts reads USD 12.50 although the organization is JOD", () => {
    state.drafts = [pendingDraft({ currency: "USD", lines: cash(1250) })];
    render(<ManualJournalTab />);
    expect(within(card()).getAllByText(/\$12\.50/)).toHaveLength(2);
    expect(card().textContent).not.toContain("JOD");
    expect((screen.getByTestId("approve-draft-btn") as HTMLButtonElement).disabled).toBe(false);
  });

  test("the saved currency wins over what the accounts say now: JOD 5.000 on a USD-restricted account", () => {
    state.drafts = [
      pendingDraft({
        currency: "JOD",
        lines: [{ accountId: "acc_usd", debitMinor: 5000, creditMinor: 0 }, { accountId: "acc_sales", debitMinor: 0, creditMinor: 5000 }],
      }),
    ];
    render(<ManualJournalTab />);
    expect(within(card()).getAllByText(/JOD\s5\.000/).length).toBeGreaterThan(0);
  });

  test("the saved currency is shown even while the organization currency is unknown", () => {
    state.orgCurrency = undefined;
    state.drafts = [pendingDraft({ currency: "USD", lines: cash(1250) })];
    render(<ManualJournalTab />);
    expect(within(card()).getAllByText(/\$12\.50/)).toHaveLength(2);
  });

  function unrecordedDraftIsBlocked(locale: "en" | "ar") {
    state.locale = locale;
    state.drafts = [pendingDraft({ currency: undefined, lines: cash(1250) })];
    render(<ManualJournalTab />);
    const dict = (locale === "ar" ? ar : en) as Record<string, string>;
    const note = within(card()).getByTestId("manual-journal-draft-currency-unrecorded");
    expect(dict.ManualJournalDraftCurrencyNotRecorded).toBeTruthy();
    expect(note.textContent).toContain(dict.ManualJournalDraftCurrencyNotRecorded);
    expect(card().textContent).not.toMatch(/12\.50|1\.250|12\.500/);
    // No amount in any digit system: Arabic-Indic digits (U+0660-0669) are what an Arabic rendering would use.
    expect(card().textContent).not.toMatch(/[\u0660-\u0669]/);
    expect((screen.getByTestId("approve-draft-btn") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("reject-draft-btn") as HTMLButtonElement).disabled).toBe(false);
  }
  test("an English draft with no saved currency shows the note, no amounts, Approve disabled and Reject enabled", () => unrecordedDraftIsBlocked("en"));
  test("an Arabic draft with no saved currency shows the note, no amounts, Approve disabled and Reject enabled", () => unrecordedDraftIsBlocked("ar"));
  test("English note says the currency was not recorded and to reject and re-enter", () => {
    state.drafts = [pendingDraft({ currency: undefined, lines: cash(1250) })];
    render(<ManualJournalTab />);
    expect(screen.getByTestId("manual-journal-draft-currency-unrecorded").textContent).toMatch(/currency.*not recorded.*reject.*(re-enter|enter)/i);
  });

  // The server (savedCurrencyOf) accepts a saved currency only when it is already exactly canonical and supported.
  function savedCurrencyIsRefused(saved: string) {
    state.drafts = [pendingDraft({ currency: saved, lines: cash(1250) })];
    render(<ManualJournalTab />);
    expect(screen.getByTestId("manual-journal-draft-currency-unrecorded").textContent).toContain(en.ManualJournalDraftCurrencyNotRecorded);
    expect(card().textContent).not.toMatch(/12\.50|1\.250|12\.500/);
    expect((screen.getByTestId("approve-draft-btn") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("reject-draft-btn") as HTMLButtonElement).disabled).toBe(false);
  }
  test("a saved currency in lower case (jod) is not approvable", () => savedCurrencyIsRefused("jod"));
  test("a saved currency with a leading space ( USD) is not approvable", () => savedCurrencyIsRefused(" USD"));
  test("a saved currency the product cannot price (XXX) is not approvable", () => savedCurrencyIsRefused("XXX"));
  test("a canonical saved currency (JOD) is approvable", () => {
    state.drafts = [pendingDraft({ currency: "JOD", lines: cash(1250) })];
    render(<ManualJournalTab />);
    expect(screen.queryByTestId("manual-journal-draft-currency-unrecorded")).toBeNull();
    expect((screen.getByTestId("approve-draft-btn") as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("amounts keep the currency they were entered in (SCRUM-1146 seat finding)", () => {
  const driftNote = () => screen.queryByTestId("manual-journal-currency-drift");
  const submitBtn = () => screen.getByTestId("submit-manual-journal-btn") as HTMLButtonElement;
  const cashBecomesUsd = () =>
    (state.accounts = ACCOUNTS.map((a) => (a._id === "acc_cash" ? { ...a, currencyRestriction: "USD" } : a)) as Array<Record<string, unknown>>);

  test("an account that turns USD under an open JOD form blocks Submit, names both currencies and sends nothing", async () => {
    const { rerender } = render(<ManualJournalTab />);
    await fillTwoLines(/Cash on hand/, /Vehicle sales/);
    expect(driftNote()).toBeNull();
    cashBecomesUsd();
    rerender(<ManualJournalTab />);
    expect(driftNote()?.textContent).toMatch(/JOD/);
    expect(driftNote()?.textContent).toMatch(/USD/);
    expect(submitBtn().disabled).toBe(true);
    fireEvent.submit(submitBtn().closest("form")!);
    await new Promise((r) => setTimeout(r, 50));
    expect(calls(CREATE)).toHaveLength(0);
  });

  test("after the user confirms the new currency the journal is sent in it", async () => {
    const { rerender } = render(<ManualJournalTab />);
    await fillTwoLines(/Cash on hand/, /Vehicle sales/);
    cashBecomesUsd();
    rerender(<ManualJournalTab />);
    fireEvent.click(screen.getByTestId("manual-journal-currency-drift-confirm"));
    expect(driftNote()).toBeNull();
    await waitFor(() => expect(submitBtn().disabled).toBe(false));
    await submitCreate();
    await waitFor(() => expect(calls(CREATE)).toHaveLength(1));
    expect(sent().expectedCurrency).toBe("USD");
    expect(sent().lines[0]).toMatchObject({ debitMinor: 1250 });
  });

  test("clearing every amount starts over: no drift note and the new currency is used", async () => {
    const { rerender } = render(<ManualJournalTab />);
    await fillTwoLines(/Cash on hand/, /Vehicle sales/);
    cashBecomesUsd();
    rerender(<ManualJournalTab />);
    expect(driftNote()).not.toBeNull();
    setAmount(0, "");
    setAmount(1, "");
    await waitFor(() => expect(driftNote()).toBeNull());
    setAmount(0, "12.50");
    setAmount(1, "12.50");
    await waitFor(() => expect(submitBtn().disabled).toBe(false));
    await submitCreate();
    await waitFor(() => expect(calls(CREATE)).toHaveLength(1));
    expect(sent().expectedCurrency).toBe("USD");
  });

  test("the Arabic drift note names both currencies and has a confirm button", async () => {
    state.locale = "ar";
    const { rerender } = render(<ManualJournalTab />);
    await fillTwoLines(/الصندوق/, /مبيعات المركبات/);
    cashBecomesUsd();
    rerender(<ManualJournalTab />);
    expect(driftNote()?.textContent).toContain("JOD");
    expect(driftNote()?.textContent).toContain("USD");
    expect(driftNote()?.textContent).toMatch(/[\u0600-\u06FF]/);
    expect(screen.getByTestId("manual-journal-currency-drift-confirm").textContent).toMatch(/[\u0600-\u06FF]/);
  });

  test("the organization currency changing under an open form is the same drift", async () => {
    const { rerender } = render(<ManualJournalTab />);
    await fillTwoLines(/Cash on hand/, /Vehicle sales/);
    state.orgCurrency = "USD";
    rerender(<ManualJournalTab />);
    expect(driftNote()).not.toBeNull();
    expect(submitBtn().disabled).toBe(true);
  });

  test("a restriction change arriving while a line is still incomplete shows the drift notice", async () => {
    const { rerender } = render(<ManualJournalTab />);
    await fillTwoLines(/Bank control/, /Vehicle sales/, "7");
    expect(driftNote()).toBeNull();
    state.accounts = ACCOUNTS.map((a) => (a._id === "acc_bank" ? { ...a, currencyRestriction: "USD" } : a)) as Array<Record<string, unknown>>;
    rerender(<ManualJournalTab />);
    expect(driftNote()?.textContent).toMatch(/JOD/);
    expect(driftNote()?.textContent).toMatch(/USD/);
    expect(submitBtn().disabled).toBe(true);
  });

  test("a double submit after confirming sends exactly once", async () => {
    const { rerender } = render(<ManualJournalTab />);
    await fillTwoLines(/Cash on hand/, /Vehicle sales/);
    cashBecomesUsd();
    rerender(<ManualJournalTab />);
    fireEvent.click(screen.getByTestId("manual-journal-currency-drift-confirm"));
    await waitFor(() => expect(submitBtn().disabled).toBe(false));
    const form = submitBtn().closest("form")!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    await waitFor(() => expect(calls(CREATE).length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 50));
    expect(calls(CREATE)).toHaveLength(1);
  });

  test("closing and reopening the dialog forgets the recorded currency", async () => {
    const { rerender } = render(<ManualJournalTab />);
    await fillTwoLines(/Cash on hand/, /Vehicle sales/);
    cashBecomesUsd();
    rerender(<ManualJournalTab />);
    expect(driftNote()).not.toBeNull();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await fillTwoLines(/Cash on hand/, /Vehicle sales/);
    expect(driftNote()).toBeNull();
    await waitFor(() => expect(submitBtn().disabled).toBe(false));
    await submitCreate();
    await waitFor(() => expect(calls(CREATE)).toHaveLength(1));
    expect(sent().expectedCurrency).toBe("USD");
  });
  const label = () => screen.getByTestId("manual-journal-currency").textContent ?? "";
  const setRestriction = (id: string, restriction: string | undefined) =>
    (state.accounts = ACCOUNTS.map((a) => (a._id === id ? { ...a, currencyRestriction: restriction } : a)) as Array<Record<string, unknown>>);

  test("a mix of currencies shows no journal currency, not the organization's", async () => {
    render(<ManualJournalTab />);
    await fillTwoLines(/Dollar clearing/, /Dinar clearing/);
    expect(screen.getByTestId("manual-journal-currency-error")).toBeTruthy();
    expect(label()).not.toMatch(/JOD|USD/);
    expect(label()).toContain("—");
  });

  test("mixed, amounts typed, then the JOD account swapped for an unrestricted one: the label shows USD and USD is what is sent", async () => {
    render(<ManualJournalTab />);
    await fillTwoLines(/Dollar clearing/, /Dinar clearing/);
    await pickOption("journal-line-account-1", /Vehicle sales/);
    expect(label()).toContain("USD");
    expect(driftNote()).toBeNull();
    await waitFor(() => expect(submitBtn().disabled).toBe(false));
    await submitCreate();
    await waitFor(() => expect(calls(CREATE)).toHaveLength(1));
    expect(sent().expectedCurrency).toBe("USD");
    expect(sent().lines[0]).toMatchObject({ debitMinor: 1250 });
  });

  test("an unsupported currency shows none, and fixing it to another currency sends the one then shown", async () => {
    setRestriction("acc_cash", "XXX");
    const { rerender } = render(<ManualJournalTab />);
    await fillTwoLines(/Cash on hand/, /Vehicle sales/);
    expect(label()).not.toMatch(/JOD|USD|XXX/);
    expect(screen.getByTestId("manual-journal-currency-error").textContent).toContain(en.ManualJournalUnsupportedCurrency);
    setRestriction("acc_cash", "USD");
    rerender(<ManualJournalTab />);
    expect(label()).toContain("USD");
    await waitFor(() => expect(submitBtn().disabled).toBe(false));
    await submitCreate();
    await waitFor(() => expect(calls(CREATE)).toHaveLength(1));
    expect(sent().expectedCurrency).toBe("USD");
  });

  test("JOD shown, then no currency while unsupported, then USD: the notice names JOD and USD and blocks Submit", async () => {
    const { rerender } = render(<ManualJournalTab />);
    await fillTwoLines(/Cash on hand/, /Vehicle sales/);
    expect(label()).toContain("JOD");
    setRestriction("acc_cash", "XXX");
    rerender(<ManualJournalTab />);
    expect(label()).not.toMatch(/JOD|USD/);
    expect(submitBtn().disabled).toBe(true);
    setRestriction("acc_cash", "USD");
    rerender(<ManualJournalTab />);
    expect(driftNote()?.textContent).toMatch(/JOD/);
    expect(driftNote()?.textContent).toMatch(/USD/);
    expect(submitBtn().disabled).toBe(true);
    expect(calls(CREATE)).toHaveLength(0);
    fireEvent.click(screen.getByTestId("manual-journal-currency-drift-confirm"));
    await waitFor(() => expect(submitBtn().disabled).toBe(false));
    await submitCreate();
    await waitFor(() => expect(calls(CREATE)).toHaveLength(1));
    expect(sent().expectedCurrency).toBe("USD");
  });
  const amountInput = (i: number) => screen.getByTestId(`journal-line-amount-${i}`) as HTMLInputElement;
  const unrestrictCash = () => setRestriction("acc_cash", undefined);
  test("while the drift notice is open every amount input and the add-line button are locked, pickers stay usable", async () => {
    const { rerender } = render(<ManualJournalTab />);
    await fillTwoLines(/Cash on hand/, /Vehicle sales/);
    expect(amountInput(0).disabled).toBe(false);
    cashBecomesUsd();
    rerender(<ManualJournalTab />);
    expect(driftNote()).not.toBeNull();
    expect(amountInput(0).disabled).toBe(true);
    expect(amountInput(1).disabled).toBe(true);
    expect((screen.getByTestId("add-line-btn") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("journal-line-account-0") as HTMLButtonElement).disabled).toBe(false);
  });

  test("switching back to the recorded currency without confirming keeps the original amounts and sends them as JOD", async () => {
    const { rerender } = render(<ManualJournalTab />);
    await fillTwoLines(/Cash on hand/, /Vehicle sales/);
    cashBecomesUsd();
    rerender(<ManualJournalTab />);
    expect(amountInput(0).disabled).toBe(true);
    unrestrictCash();
    rerender(<ManualJournalTab />);
    expect(driftNote()).toBeNull();
    expect(amountInput(0).disabled).toBe(false);
    expect(amountInput(0).value).toBe("12.50");
    await waitFor(() => expect(submitBtn().disabled).toBe(false));
    await submitCreate();
    await waitFor(() => expect(calls(CREATE)).toHaveLength(1));
    expect(sent().expectedCurrency).toBe("JOD");
    expect(sent().lines[0]).toMatchObject({ debitMinor: 12500 });
    expect(sent().lines[1]).toMatchObject({ creditMinor: 12500 });
  });

  test("clearing the amounts from the notice resets, unlocks and allows re-entry in the new currency", async () => {
    const { rerender } = render(<ManualJournalTab />);
    await fillTwoLines(/Cash on hand/, /Vehicle sales/);
    cashBecomesUsd();
    rerender(<ManualJournalTab />);
    fireEvent.click(screen.getByTestId("manual-journal-currency-drift-clear"));
    await waitFor(() => expect(driftNote()).toBeNull());
    expect(amountInput(0).value).toBe("");
    expect(amountInput(1).value).toBe("");
    expect(amountInput(0).disabled).toBe(false);
    expect(amountInput(1).disabled).toBe(false);
    setAmount(0, "5");
    setAmount(1, "5");
    await waitFor(() => expect(submitBtn().disabled).toBe(false));
    await submitCreate();
    await waitFor(() => expect(calls(CREATE)).toHaveLength(1));
    expect(sent().expectedCurrency).toBe("USD");
    expect(sent().lines[0]).toMatchObject({ debitMinor: 500 });
  });

  test("after confirming the new currency the inputs unlock", async () => {
    const { rerender } = render(<ManualJournalTab />);
    await fillTwoLines(/Cash on hand/, /Vehicle sales/);
    cashBecomesUsd();
    rerender(<ManualJournalTab />);
    expect(amountInput(0).disabled).toBe(true);
    fireEvent.click(screen.getByTestId("manual-journal-currency-drift-confirm"));
    await waitFor(() => expect(amountInput(0).disabled).toBe(false));
    expect(amountInput(1).disabled).toBe(false);
    expect(driftNote()).toBeNull();
  });

  test("the Arabic notice labels both actions in Arabic", async () => {
    state.locale = "ar";
    const { rerender } = render(<ManualJournalTab />);
    await fillTwoLines(/الصندوق/, /مبيعات المركبات/);
    cashBecomesUsd();
    rerender(<ManualJournalTab />);
    expect(screen.getByTestId("manual-journal-currency-drift-confirm").textContent).toMatch(/[\u0600-\u06FF]/);
    expect(screen.getByTestId("manual-journal-currency-drift-clear").textContent).toMatch(/[\u0600-\u06FF]/);
  });
  // Recorded currency + nothing displayed (a mix, an unsupported currency) is a closed state too.
  const undetermined = () => screen.queryByTestId("manual-journal-currency-undetermined");
  const setRestrictions = (map: Record<string, string | undefined>) =>
    (state.accounts = ACCOUNTS.map((a) => (a._id in map ? { ...a, currencyRestriction: map[a._id as string] } : a)) as Array<Record<string, unknown>>);
  const mixedNow = () => setRestrictions({ acc_cash: "USD", acc_sales: "JOD" });

  test("a mix of currencies under recorded JOD amounts keeps the inputs locked, and the original amounts are sent only after the display returns to JOD", async () => {
    const { rerender } = render(<ManualJournalTab />);
    await fillTwoLines(/Cash on hand/, /Vehicle sales/);
    mixedNow();
    rerender(<ManualJournalTab />);
    expect(label()).not.toMatch(/JOD|USD/);
    expect(amountInput(0).disabled).toBe(true);
    expect(amountInput(1).disabled).toBe(true);
    expect(undetermined()).not.toBeNull();
    expect(submitBtn().disabled).toBe(true);
    setRestrictions({ acc_cash: undefined, acc_sales: undefined });
    rerender(<ManualJournalTab />);
    expect(undetermined()).toBeNull();
    expect(driftNote()).toBeNull();
    expect(amountInput(0).disabled).toBe(false);
    expect(amountInput(0).value).toBe("12.50");
    expect(amountInput(1).disabled).toBe(false);
    expect(amountInput(1).value).toBe("12.50");
    await waitFor(() => expect(submitBtn().disabled).toBe(false));
    await submitCreate();
    await waitFor(() => expect(calls(CREATE)).toHaveLength(1));
    expect(sent().expectedCurrency).toBe("JOD");
    expect(sent().lines[0]).toMatchObject({ debitMinor: 12500 });
  });

  test("the notice for a currency that cannot be determined offers only Clear, in English", async () => {
    const { rerender } = render(<ManualJournalTab />);
    await fillTwoLines(/Cash on hand/, /Vehicle sales/);
    mixedNow();
    rerender(<ManualJournalTab />);
    expect(undetermined()?.textContent).toContain("JOD");
    expect(screen.getByTestId("manual-journal-currency-drift-clear")).toBeTruthy();
    expect(screen.queryByTestId("manual-journal-currency-drift-confirm")).toBeNull();
  });

  test("the notice for a currency that cannot be determined is in Arabic and offers only Clear", async () => {
    state.locale = "ar";
    const { rerender } = render(<ManualJournalTab />);
    await fillTwoLines(/الصندوق/, /مبيعات المركبات/);
    mixedNow();
    rerender(<ManualJournalTab />);
    expect(undetermined()?.textContent).toMatch(/[\u0600-\u06FF]/);
    expect(undetermined()?.textContent).toContain("JOD");
    expect(screen.getByTestId("manual-journal-currency-drift-clear").textContent).toMatch(/[\u0600-\u06FF]/);
    expect(screen.queryByTestId("manual-journal-currency-drift-confirm")).toBeNull();
  });

  test("from no displayed currency to a different one the normal notice appears with Confirm and Clear", async () => {
    const { rerender } = render(<ManualJournalTab />);
    await fillTwoLines(/Cash on hand/, /Vehicle sales/);
    mixedNow();
    rerender(<ManualJournalTab />);
    setRestrictions({ acc_cash: "USD", acc_sales: "USD" });
    rerender(<ManualJournalTab />);
    expect(undetermined()).toBeNull();
    expect(driftNote()?.textContent).toMatch(/JOD/);
    expect(driftNote()?.textContent).toMatch(/USD/);
    expect(screen.getByTestId("manual-journal-currency-drift-confirm")).toBeTruthy();
    expect(screen.getByTestId("manual-journal-currency-drift-clear")).toBeTruthy();
    expect(amountInput(0).disabled).toBe(true);
  });

  test("clearing the amounts from the undetermined notice unlocks the inputs", async () => {
    const { rerender } = render(<ManualJournalTab />);
    await fillTwoLines(/Cash on hand/, /Vehicle sales/);
    mixedNow();
    rerender(<ManualJournalTab />);
    fireEvent.click(screen.getByTestId("manual-journal-currency-drift-clear"));
    await waitFor(() => expect(undetermined()).toBeNull());
    expect(amountInput(0).disabled).toBe(false);
    expect(amountInput(1).disabled).toBe(false);
    expect(amountInput(0).value).toBe("");
    expect(amountInput(1).value).toBe("");
  });

  test("with three lines every remove-line button is disabled while drifted", async () => {
    const { rerender } = render(<ManualJournalTab />);
    await fillTwoLines(/Cash on hand/, /Vehicle sales/);
    fireEvent.click(screen.getByTestId("add-line-btn"));
    const removes = () => screen.getAllByLabelText(en.ManualJournalRemoveLine) as HTMLButtonElement[];
    await waitFor(() => expect(removes()).toHaveLength(3));
    expect(removes().every((b) => !b.disabled)).toBe(true);
    cashBecomesUsd();
    rerender(<ManualJournalTab />);
    expect(removes().every((b) => b.disabled)).toBe(true);
  });
  test("with no drift Submit is enabled, no note is shown and the journal is sent in the entered currency", async () => {
    render(<ManualJournalTab />);
    await fillTwoLines(/Cash on hand/, /Vehicle sales/);
    expect(driftNote()).toBeNull();
    expect(submitBtn().disabled).toBe(false);
    await submitCreate();
    await waitFor(() => expect(calls(CREATE)).toHaveLength(1));
    expect(sent().expectedCurrency).toBe("JOD");
  });
});
describe("approval refusals show the translated message", () => {
  async function approvalRefusalIsShown(locale: "en" | "ar", code: string, extra: Record<string, string>, expected: string) {
    state.locale = locale;
    state.drafts = [pendingDraft({ currency: "USD" })];
    state.mutations.set(
      APPROVE,
      vi.fn(async () => {
        throw new ConvexError({ code, message: "raw english", ...extra });
      }),
    );
    render(<ManualJournalTab />);
    fireEvent.click(screen.getByTestId("approve-draft-btn"));
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(String(toastError.mock.calls[0][0])).toContain(expected);
    expect(String(toastError.mock.calls[0][0])).not.toContain("raw english");
  }
  const changed = { savedCurrency: "USD", currentCurrency: "JOD" };
  test("an approval refused because the currency changed is shown in English with both currencies", () =>
    approvalRefusalIsShown("en", "MANUAL_JOURNAL_CURRENCY_CHANGED", changed, "This journal was saved in USD, but it would now post in JOD"));
  test("an approval refused because the currency changed is shown in Arabic with both currencies", () =>
    approvalRefusalIsShown("ar", "MANUAL_JOURNAL_CURRENCY_CHANGED", changed, "حُفظ هذا القيد بعملة USD، لكنه سيُرحَّل الآن بعملة JOD"));
  test("an approval refused because no currency was recorded is shown in English", () =>
    approvalRefusalIsShown("en", "MANUAL_JOURNAL_CURRENCY_UNRECORDED", {}, "prepared before its currency was recorded"));
  test("an approval refused because no currency was recorded is shown in Arabic", () =>
    approvalRefusalIsShown("ar", "MANUAL_JOURNAL_CURRENCY_UNRECORDED", {}, "أُعدّ هذا القيد اليدوي قبل تسجيل عملته"));
});
