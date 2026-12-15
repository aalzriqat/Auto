/**
 * SCRUM-1057 part 4, seat round 2 (finding 1, HIGH): the journal currency is the SERVER's choice, resolved from the
 * accounts' currencyRestriction and the bank lines' currency (convex/utils/manualJournalValidation.ts), falling back to
 * the organization currency. The screen must scale every amount with THAT currency, show it, and refuse a mix the
 * server would refuse. Also: Approve is disabled while the current user is unknown, and amounts are bidi-isolated.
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
  reversals: Array<Record<string, unknown>>;
  mutations: Map<string, ReturnType<typeof vi.fn>>;
  locale: "en" | "ar";
  meLoaded: boolean;
  banksLoaded: boolean;
  /** undefined = still loading; the org currency the (mocked) finance query returns. */
  orgCurrency: string | undefined;
  canViewFinance: boolean;
  queried: string[];
} = { drafts: [], reversals: [], mutations: new Map(), locale: "en", meLoaded: true, banksLoaded: true, orgCurrency: "JOD", canViewFinance: true, queried: [] };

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
  usePermissions: () => ({ isOwner: false, isLoading: false, canManageFinance: true, hasPermission: () => state.canViewFinance, hasAllPermissions: () => true }),
}));
vi.mock("@/components/ui/sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (reference: never, args: unknown) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(reference);
      if (name === "users:getMe") return state.meLoaded ? { _id: "user_me" } : undefined;
      state.queried.push(name);
      if (name === "manualJournalCurrency:getManualJournalOrgCurrency") return state.orgCurrency;
      if (name === "chartOfAccounts:list") return ACCOUNTS;
      if (name === "bankAccounts:list") return state.banksLoaded ? BANKS : undefined;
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

const calls = (name: string) => state.mutations.get(name)?.mock.calls ?? [];
const CREATE = "financialAudit:createManualJournal";

beforeEach(() => {
  installPointerStubs();
  Object.assign(state, { drafts: [], reversals: [], mutations: new Map(), locale: "en", meLoaded: true, banksLoaded: true, orgCurrency: "JOD", canViewFinance: true, queried: [] });
});
afterEach(() => cleanup());

async function fillTwoLines(first: RegExp, second: RegExp, amount = "12.50") {
  openCreateDialog();
  setMemo("Currency check");
  setDate("2026-12-01");
  await pickOption("journal-line-account-0", first);
  await pickOption("journal-line-account-1", second);
  await setSideCredit(1, state.locale === "ar" ? ar.Credit : "Credit");
  setAmount(0, amount);
  setAmount(1, amount);
}

describe("journal currency follows the server's rule, not the organization's", () => {
  test("a JOD organization with a USD-restricted account: 12.50 is sent as 1250 minor units and shown in USD", async () => {
    render(<ManualJournalTab />);
    await fillTwoLines(/Dollar clearing/, /Vehicle sales/);
    expect(screen.getByTestId("manual-journal-currency").textContent).toContain("USD");
    expect(screen.getByTestId("manual-journal-total-debits").textContent).toMatch(/12\.50/);
    await submitCreate();
    await waitFor(() => expect(calls(CREATE)).toHaveLength(1));
    const sent = calls(CREATE)[0][0] as { lines: Array<Record<string, unknown>> };
    expect(sent.lines).toEqual([
      { accountId: "acc_usd", debitMinor: 1250, creditMinor: 0 },
      { accountId: "acc_sales", debitMinor: 0, creditMinor: 1250 },
    ]);
  });

  test("with no restriction the organization currency and its 3-decimal scale are used", async () => {
    render(<ManualJournalTab />);
    await fillTwoLines(/Cash on hand/, /Vehicle sales/);
    expect(screen.getByTestId("manual-journal-currency").textContent).toContain("JOD");
    await submitCreate();
    await waitFor(() => expect(calls(CREATE)).toHaveLength(1));
    const sent = calls(CREATE)[0][0] as { lines: Array<Record<string, unknown>> };
    expect(sent.lines[0]).toMatchObject({ debitMinor: 12500 });
  });

  test("a USD bank is offered, sets the journal currency, and amounts are scaled in USD", async () => {
    render(<ManualJournalTab />);
    await fillTwoLines(/Bank control/, /Vehicle sales/, "7");
    fireEvent.click(screen.getByTestId("journal-line-bank-0"));
    expect(await screen.findByRole("option", { name: /Main JOD bank/ })).toBeTruthy();
    expect(screen.getByRole("option", { name: /Dollar bank/ })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /Closed bank/ })).toBeNull();
    fireEvent.click(screen.getByRole("option", { name: /Dollar bank/ }));
    expect(screen.getByTestId("manual-journal-currency").textContent).toContain("USD");
    await submitCreate();
    await waitFor(() => expect(calls(CREATE)).toHaveLength(1));
    const sent = calls(CREATE)[0][0] as { lines: Array<Record<string, unknown>> };
    expect(sent.lines).toEqual([
      { accountId: "acc_bank", bankAccountId: "bank_usd", debitMinor: 700, creditMinor: 0 },
      { accountId: "acc_sales", debitMinor: 0, creditMinor: 700 },
    ]);
  });

  test("a mix of currencies the server refuses is refused in the form, with a translated message", async () => {
    render(<ManualJournalTab />);
    await fillTwoLines(/Dollar clearing/, /Dinar clearing/);
    expect(screen.getByTestId("manual-journal-currency-error").textContent).toContain(en.ManualJournalMixedCurrency);
    expect((screen.getByTestId("submit-manual-journal-btn") as HTMLButtonElement).disabled).toBe(true);
    expect(calls(CREATE)).toHaveLength(0);
  });

  test("a USD bank on a JOD-restricted account line set is also a mix", async () => {
    render(<ManualJournalTab />);
    await fillTwoLines(/Bank control/, /Dinar clearing/);
    await pickOption("journal-line-bank-0", /Dollar bank/);
    expect(screen.getByTestId("manual-journal-currency-error")).toBeTruthy();
  });

  test("an amount with more decimals than the journal currency has is refused, not rounded", async () => {
    render(<ManualJournalTab />);
    await fillTwoLines(/Dollar clearing/, /Vehicle sales/, "12.505");
    expect(await screen.findAllByText(en.ManualJournalAmountPrecision)).not.toHaveLength(0);
    expect((screen.getByTestId("submit-manual-journal-btn") as HTMLButtonElement).disabled).toBe(true);
    expect(calls(CREATE)).toHaveLength(0);
  });

  test("the Arabic mix message is Arabic, and the totals amount is bidi-isolated", async () => {
    state.locale = "ar";
    render(<ManualJournalTab />);
    await fillTwoLines(/تسوية الدولار/, /مبيعات المركبات/);
    const total = screen.getByTestId("manual-journal-total-debits");
    expect(total.querySelector("bdi")).toBeTruthy();
    await pickOption("journal-line-account-1", /تسوية الدينار/);
    expect(screen.getByTestId("manual-journal-currency-error").textContent).toContain(ar.ManualJournalMixedCurrency);
  });
});

describe("draft cards show the draft's own currency", () => {
  test("a USD draft reads USD 12.50, a JOD draft JOD 5.000, and a draft that cannot be resolved shows no amount", () => {
    state.drafts = [
      pendingDraft({ _id: "d_usd", memo: "usd", lines: [{ accountId: "acc_usd", debitMinor: 1250, creditMinor: 0 }, { accountId: "acc_sales", debitMinor: 0, creditMinor: 1250 }] }),
      pendingDraft({ _id: "d_jod", memo: "jod" }),
      pendingDraft({ _id: "d_mix", memo: "mix", lines: [{ accountId: "acc_usd", debitMinor: 100, creditMinor: 0 }, { accountId: "acc_jod", debitMinor: 0, creditMinor: 100 }] }),
    ];
    render(<ManualJournalTab />);
    const card = (memo: string) => screen.getAllByTestId("manual-journal-draft-card").find((c) => c.getAttribute("data-memo") === memo)!;
    expect(within(card("usd")).getAllByText(/\$12\.50/)).toHaveLength(2);
    expect(card("usd").querySelector('bdi[dir="ltr"]')).toBeTruthy();
    expect(within(card("jod")).getAllByText(/JOD\s5\.000/).length).toBeGreaterThan(0);
    expect(within(card("mix")).getByText(en.ManualJournalDraftCurrencyUnresolved)).toBeTruthy();
    expect(card("mix").textContent).not.toContain("USD 1.00");
  });

  test("a draft on a since-retired USD account still reads in USD", () => {
    state.drafts = [pendingDraft({ _id: "d_old", memo: "old", lines: [{ accountId: "acc_old", debitMinor: 1250, creditMinor: 0 }, { accountId: "acc_sales", debitMinor: 0, creditMinor: 1250 }] })];
    render(<ManualJournalTab />);
    expect(within(screen.getByTestId("manual-journal-draft-card")).getAllByText(/\$12\.50/)).toHaveLength(2);
  });
});

describe("Approve waits for the current user", () => {
  test("while users.getMe is loading, Approve is disabled on drafts and on reversal requests", () => {
    state.meLoaded = false;
    state.drafts = [pendingDraft({})];
    state.reversals = [pendingReversal()];
    render(<ManualJournalTab />);
    expect((screen.getByTestId("approve-draft-btn") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("approve-reversal-btn") as HTMLButtonElement).disabled).toBe(true);
  });

  test("once the user is known another person's draft and request can be approved", () => {
    state.drafts = [pendingDraft({})];
    state.reversals = [pendingReversal()];
    render(<ManualJournalTab />);
    expect((screen.getByTestId("approve-draft-btn") as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByTestId("approve-reversal-btn") as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("amounts are parsed exactly, never through floating point (seat round 3)", () => {
  const sentLines = () => (calls(CREATE)[0][0] as { lines: Array<Record<string, unknown>> }).lines;

  test("USD 90071992547409.90 is sent as 9007199254740990 minor units", async () => {
    render(<ManualJournalTab />);
    await fillTwoLines(/Dollar clearing/, /Vehicle sales/, "90071992547409.90");
    await submitCreate();
    await waitFor(() => expect(calls(CREATE)).toHaveLength(1));
    expect(sentLines()).toEqual([
      { accountId: "acc_usd", debitMinor: 9007199254740990, creditMinor: 0 },
      { accountId: "acc_sales", debitMinor: 0, creditMinor: 9007199254740990 },
    ]);
  });

  test("USD 10000000000.03 is accepted and sent exactly", async () => {
    render(<ManualJournalTab />);
    await fillTwoLines(/Dollar clearing/, /Vehicle sales/, "10000000000.03");
    await submitCreate();
    await waitFor(() => expect(calls(CREATE)).toHaveLength(1));
    expect(sentLines()[0]).toMatchObject({ debitMinor: 1000000000003 });
  });

  test("USD 12.500000005 is refused with the precision message and nothing is sent", async () => {
    render(<ManualJournalTab />);
    await fillTwoLines(/Dollar clearing/, /Vehicle sales/, "12.500000005");
    expect((await screen.findAllByText(en.ManualJournalAmountPrecision)).length).toBeGreaterThan(0);
    expect((screen.getByTestId("submit-manual-journal-btn") as HTMLButtonElement).disabled).toBe(true);
    expect(calls(CREATE)).toHaveLength(0);
  });

  test("a JOD amount above 16 million is valid and exact", async () => {
    render(<ManualJournalTab />);
    await fillTwoLines(/Cash on hand/, /Vehicle sales/, "20000000.001");
    await submitCreate();
    await waitFor(() => expect(calls(CREATE)).toHaveLength(1));
    expect(sentLines()[0]).toMatchObject({ debitMinor: 20000000001 });
  });

  test("an amount above the safe-integer limit is refused with a translated message", async () => {
    render(<ManualJournalTab />);
    await fillTwoLines(/Dollar clearing/, /Vehicle sales/, "90071992547409.92");
    expect((await screen.findAllByText(en.ManualJournalAmountTooLarge)).length).toBeGreaterThan(0);
    expect((screen.getByTestId("submit-manual-journal-btn") as HTMLButtonElement).disabled).toBe(true);
    expect(calls(CREATE)).toHaveLength(0);
  });

  test("a comma or a leading dot is refused with the invalid-amount message", async () => {
    render(<ManualJournalTab />);
    await fillTwoLines(/Dollar clearing/, /Vehicle sales/, "1,000.50");
    expect((await screen.findAllByText(en.ManualJournalAmountInvalid)).length).toBeGreaterThan(0);
    expect((screen.getByTestId("submit-manual-journal-btn") as HTMLButtonElement).disabled).toBe(true);
    expect(calls(CREATE)).toHaveLength(0);
  });

  test("Arabic-Indic digits are read as the same number", async () => {
    state.locale = "ar";
    render(<ManualJournalTab />);
    await fillTwoLines(/تسوية الدولار/, /مبيعات المركبات/, "١٢٫٥٠");
    await submitCreate();
    await waitFor(() => expect(calls(CREATE)).toHaveLength(1));
    expect(sentLines()[0]).toMatchObject({ debitMinor: 1250 });
  });

  test("debits larger than credits are out of balance and cannot be submitted", async () => {
    render(<ManualJournalTab />);
    await fillTwoLines(/Dollar clearing/, /Vehicle sales/, "12.50");
    setAmount(1, "12.49");
    expect((screen.getByTestId("submit-manual-journal-btn") as HTMLButtonElement).disabled).toBe(true);
    setAmount(1, "12.51");
    expect((screen.getByTestId("submit-manual-journal-btn") as HTMLButtonElement).disabled).toBe(true);
    setAmount(1, "12.50");
    await waitFor(() => expect((screen.getByTestId("submit-manual-journal-btn") as HTMLButtonElement).disabled).toBe(false));
  });

  test("the totals keep the amount in a left-to-right bdi", async () => {
    state.locale = "ar";
    render(<ManualJournalTab />);
    await fillTwoLines(/تسوية الدولار/, /مبيعات المركبات/);
    expect(screen.getByTestId("manual-journal-total-debits").querySelector('bdi[dir="ltr"]')).toBeTruthy();
    expect(screen.getByTestId("manual-journal-total-credits").querySelector('bdi[dir="ltr"]')).toBeTruthy();
  });
});

describe("Approve needs amounts the card can show (seat round 3)", () => {
  const usdBankDraft = () =>
    pendingDraft({
      _id: "d_bank",
      memo: "bank",
      lines: [
        { accountId: "acc_bank", bankAccountId: "bank_usd", debitMinor: 1250, creditMinor: 0 },
        { accountId: "acc_sales", debitMinor: 0, creditMinor: 1250 },
      ],
    });

  test("with the bank lookup still loading Approve is disabled with a reason; once loaded it is enabled", () => {
    state.banksLoaded = false;
    state.drafts = [usdBankDraft()];
    const { rerender } = render(<ManualJournalTab />);
    expect((screen.getByTestId("approve-draft-btn") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("manual-journal-draft-approve-blocked").textContent).toContain(en.ManualJournalDraftLookupLoading);
    state.banksLoaded = true;
    rerender(<ManualJournalTab />);
    expect((screen.getByTestId("approve-draft-btn") as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByTestId("manual-journal-draft-approve-blocked")).toBeNull();
    expect(within(screen.getByTestId("manual-journal-draft-card")).getAllByText(/\$12\.50/).length).toBeGreaterThan(0);
  });

  test("a draft whose lines mix currencies cannot be approved from the screen", () => {
    state.drafts = [pendingDraft({ _id: "d_mix", memo: "mix", lines: [{ accountId: "acc_usd", debitMinor: 100, creditMinor: 0 }, { accountId: "acc_jod", debitMinor: 0, creditMinor: 100 }] })];
    render(<ManualJournalTab />);
    expect((screen.getByTestId("approve-draft-btn") as HTMLButtonElement).disabled).toBe(true);
  });

  test("a draft naming an account the screen does not know cannot be approved from the screen", () => {
    state.drafts = [pendingDraft({ _id: "d_unk", memo: "unk", lines: [{ accountId: "acc_ghost", debitMinor: 100, creditMinor: 0 }, { accountId: "acc_sales", debitMinor: 0, creditMinor: 100 }] })];
    render(<ManualJournalTab />);
    expect((screen.getByTestId("approve-draft-btn") as HTMLButtonElement).disabled).toBe(true);
  });
});

/** Arabic-Indic digits and separators to ASCII, so an Arabic rendering can be compared with the exact figure. */
const ascii = (s: string) =>
  s.replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/\u066c/g, ",").replace(/\u066b/g, ".");

describe("the organization currency is known or the screen fails closed (seat round 4)", () => {
  const submit = () => screen.getByTestId("submit-manual-journal-btn") as HTMLButtonElement;

  test("a USD organization with a known currency: 12.50 on unrestricted accounts is sent as 1250 in USD", async () => {
    state.orgCurrency = "USD";
    render(<ManualJournalTab />);
    await fillTwoLines(/Cash on hand/, /Vehicle sales/);
    expect(screen.getByTestId("manual-journal-currency").textContent).toContain("USD");
    await submitCreate();
    await waitFor(() => expect(calls(CREATE)).toHaveLength(1));
    expect((calls(CREATE)[0][0] as { lines: Array<Record<string, unknown>> }).lines[0]).toMatchObject({ debitMinor: 1250 });
  });

  test("a finance user who cannot read the organization currency, with no restricted line: submit is disabled with the message and nothing is sent", async () => {
    state.canViewFinance = false;
    render(<ManualJournalTab />);
    await fillTwoLines(/Cash on hand/, /Vehicle sales/);
    expect(submit().disabled).toBe(true);
    expect(screen.getByTestId("manual-journal-currency-error").textContent).toContain(en.ManualJournalOrgCurrencyUnknown);
    expect(calls(CREATE)).toHaveLength(0);
  });

  test("the same user can still journal on a currency-restricted account, which names the currency", async () => {
    state.canViewFinance = false;
    render(<ManualJournalTab />);
    await fillTwoLines(/Dollar clearing/, /Vehicle sales/);
    expect(screen.queryByTestId("manual-journal-currency-error")).toBeNull();
    await submitCreate();
    await waitFor(() => expect(calls(CREATE)).toHaveLength(1));
    expect((calls(CREATE)[0][0] as { lines: Array<Record<string, unknown>> }).lines[0]).toMatchObject({ debitMinor: 1250 });
  });

  test("while the organization currency is loading, submit is disabled and the loading text is shown; once known it is enabled", async () => {
    state.orgCurrency = undefined;
    const { rerender } = render(<ManualJournalTab />);
    await fillTwoLines(/Cash on hand/, /Vehicle sales/);
    expect(submit().disabled).toBe(true);
    expect(screen.getByTestId("manual-journal-currency-error").textContent).toContain(en.ManualJournalOrgCurrencyLoading);
    state.orgCurrency = "USD";
    rerender(<ManualJournalTab />);
    await waitFor(() => expect(submit().disabled).toBe(false));
  });

  test("a draft with no restricted line: Approve is disabled while the organization currency loads or is unreadable, enabled once known", () => {
    state.drafts = [pendingDraft({})];
    state.orgCurrency = undefined;
    const { rerender } = render(<ManualJournalTab />);
    expect((screen.getByTestId("approve-draft-btn") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("manual-journal-draft-approve-blocked").textContent).toContain(en.ManualJournalDraftLookupLoading);
    state.orgCurrency = "USD";
    rerender(<ManualJournalTab />);
    expect((screen.getByTestId("approve-draft-btn") as HTMLButtonElement).disabled).toBe(false);
    state.canViewFinance = false;
    state.orgCurrency = undefined;
    rerender(<ManualJournalTab />);
    expect((screen.getByTestId("approve-draft-btn") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("manual-journal-draft-approve-blocked").textContent).toContain(en.ManualJournalDraftCurrencyUnresolved);
  });

  test("a USD organization's unrestricted draft of 1250 minor units reads USD 12.50, never JOD 1.250", () => {
    state.orgCurrency = "USD";
    state.drafts = [pendingDraft({ lines: [{ accountId: "acc_cash", debitMinor: 1250, creditMinor: 0 }, { accountId: "acc_sales", debitMinor: 0, creditMinor: 1250 }] })];
    render(<ManualJournalTab />);
    const card = screen.getByTestId("manual-journal-draft-card");
    expect(within(card).getAllByText(/\$12\.50/)).toHaveLength(2);
    expect(card.textContent).not.toContain("JOD");
  });
});

describe("shown amounts are exact: built from the integer minor units, never divided as floats (seat round 4)", () => {
  const draftOf = (minor: number, restricted: "acc_usd" | "acc_jod") =>
    pendingDraft({ lines: [{ accountId: restricted, debitMinor: minor, creditMinor: 0 }, { accountId: "acc_sales", debitMinor: 0, creditMinor: minor }] });

  const showsUsdCents = (locale: "en" | "ar") => {
    state.locale = locale;
    state.drafts = [draftOf(9007199254740991, "acc_usd")];
    render(<ManualJournalTab />);
    expect(ascii(screen.getByTestId("manual-journal-draft-card").textContent ?? "")).toContain("90,071,992,547,409.91");
  };
  const showsJodThousandths = (locale: "en" | "ar") => {
    state.locale = locale;
    state.drafts = [draftOf(20000000003, "acc_jod")];
    render(<ManualJournalTab />);
    const text = ascii(screen.getByTestId("manual-journal-draft-card").textContent ?? "");
    expect(text).toContain("20,000,000.003");
    expect(text).not.toContain("20,000,000.004");
  };

  test("USD 90,071,992,547,409.91 is shown with its cents in en", () => showsUsdCents("en"));
  test("USD 90,071,992,547,409.91 is shown with its cents in ar", () => showsUsdCents("ar"));
  test("a JOD amount of 20,000,000.003 is shown with .003 in en", () => showsJodThousandths("en"));
  test("a JOD amount of 20,000,000.003 is shown with .003 in ar", () => showsJodThousandths("ar"));
  test("the form totals show the exact typed figure", async () => {
    render(<ManualJournalTab />);
    await fillTwoLines(/Dollar clearing/, /Vehicle sales/, "90071992547409.91");
    expect(ascii(screen.getByTestId("manual-journal-total-debits").textContent ?? "")).toContain("90,071,992,547,409.91");
    expect(ascii(screen.getByTestId("manual-journal-total-credits").textContent ?? "")).toContain("90,071,992,547,409.91");
  });
});

describe("one invalid line blocks the whole journal (seat round 4)", () => {
  test("a balanced pair plus a third line with an invalid amount: submit is disabled and nothing is sent", async () => {
    render(<ManualJournalTab />);
    await fillTwoLines(/Dollar clearing/, /Vehicle sales/);
    fireEvent.click(screen.getByTestId("add-line-btn"));
    await pickOption("journal-line-account-2", /Cash on hand/);
    setAmount(2, "1,5");
    expect((screen.getByTestId("submit-manual-journal-btn") as HTMLButtonElement).disabled).toBe(true);
    expect((await screen.findAllByText(en.ManualJournalAmountInvalid)).length).toBeGreaterThan(0);
    expect(calls(CREATE)).toHaveLength(0);
  });
});

describe("the org currency comes from its own narrow query (SCRUM-1143)", () => {
  test("the journal screen reads getManualJournalOrgCurrency and never calls dashboard.todayForRole", () => {
    state.drafts = [pendingDraft({})];
    render(<ManualJournalTab />);
    expect(state.queried).toContain("manualJournalCurrency:getManualJournalOrgCurrency");
    expect(state.queried).not.toContain("dashboard:todayForRole");
  });

  test("without view:finance the currency query is skipped, so it cannot throw a forbidden error", () => {
    state.canViewFinance = false;
    render(<ManualJournalTab />);
    expect(state.queried).not.toContain("manualJournalCurrency:getManualJournalOrgCurrency");
  });
});