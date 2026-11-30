/**
 * SCRUM-1054: the request dialog for moving one opening expense item to prepaid. The dialog asks the backend for its
 * preview of exactly the typed figures, shows that journal and those monthly amounts, and sends the same values. It sends
 * nothing without a title or valid figures, or while the preview refuses; refusals are shown in the user's language.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { getFunctionName, type FunctionReference } from "convex/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import { dictionaries as appDictionaries } from "@/lib/i18n/dictionaries";
import { ExpensePrepaidRequestDialog } from "./ExpensePrepaidRequestDialog";

const dictionaries = appDictionaries as unknown as Record<"en" | "ar", Record<string, string>>;

const mocks = vi.hoisted(() => ({
  preview: vi.fn(),
  request: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
  locale: "en" as "en" | "ar",
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">, args: unknown) => {
    if (args === "skip") return undefined;
    const name = getFunctionName(ref);
    if (name === "openingExpenseToPrepaid:previewCorrection") return mocks.preview(args);
    throw new Error(`Unexpected query ${name}`);
  },
  useMutation: (ref: FunctionReference<"mutation">) => {
    const name = getFunctionName(ref);
    if (name === "openingExpenseToPrepaid:requestCorrection") return mocks.request;
    throw new Error(`Unexpected mutation ${name}`);
  },
}));
vi.mock("@/components/ui/sonner", () => ({ toast: mocks.toast }));
vi.mock("@/components/providers/LanguageProvider", async () => {
  const { dictionaries } = await import("@/lib/i18n/dictionaries");
  return {
    useLanguage: () => ({
      locale: mocks.locale,
      isRtl: mocks.locale === "ar",
      t: (key: string) => (dictionaries as Record<string, Record<string, string>>)[mocks.locale][key] ?? key,
    }),
  };
});

const orgId = "dealer" as Id<"organizations">;
const openingDate = Date.UTC(2026, 10, 16);
/** The backend's answer for cameras, 218.200 JOD over six months, in general expense (6900). */
const camerasPreview = {
  available: true, blockedReason: null as string | null, openingDate, startYearMonth: "2026-11", expenseAccountCode: "6900",
  openingDebitMinor: 2_500_000, approvedMinor: 0, remainingCeilingMinor: 2_500_000,
  journalLines: [{ accountCode: "1450", debitMinor: 218_200, creditMinor: 0 }, { accountCode: "6900", debitMinor: 0, creditMinor: 218_200 }],
  monthlyAmountsMinor: [36_366, 36_366, 36_367, 36_367, 36_367, 36_367],
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.locale = "en";
  mocks.preview.mockReturnValue(camerasPreview);
});
afterEach(() => cleanup());

const words = () => dictionaries[mocks.locale];
const label = (key: string, values: Record<string, string | number> = {}) =>
  Object.entries(values).reduce((text, [name, value]) => text.replace(`{${name}}`, String(value)), words()[key]);
const renderDialog = (onClose = vi.fn()) => render(<ExpensePrepaidRequestDialog orgId={orgId} currency="JOD" onClose={onClose} />);
const submitButton = () => screen.getByRole("button", { name: words().ExpPrepaidSubmit }) as HTMLButtonElement;

function fill(title: string, amount: string, term: string) {
  fireEvent.change(screen.getByLabelText(words().ExpPrepaidItemTitle), { target: { value: title } });
  fireEvent.change(screen.getByLabelText(label("ExpPrepaidAmountInput", { currency: "JOD" })), { target: { value: amount } });
  fireEvent.change(screen.getByLabelText(label("ExpPrepaidTermInput", { max: 60 })), { target: { value: term } });
}

test("asks the preview for exactly the typed figures and sends exactly those, once", async () => {
  let finish: (value: unknown) => void = () => undefined;
  mocks.request.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  const onClose = vi.fn();
  renderDialog(onClose);
  fill("Cameras", "218.200", "6");
  expect(mocks.preview).toHaveBeenLastCalledWith({ orgId, amountMinor: 218_200, expenseSystemKey: "GENERAL_EXPENSE", termMonths: 6 });
  fireEvent.click(submitButton());
  expect(submitButton().disabled).toBe(true);
  fireEvent.click(submitButton());
  expect(mocks.request).toHaveBeenCalledTimes(1);
  expect(mocks.request).toHaveBeenCalledWith({ orgId, title: "Cameras", amountMinor: 218_200, expenseSystemKey: "GENERAL_EXPENSE", termMonths: 6 });
  finish({ correctionId: "c-1" });
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(mocks.toast.success).toHaveBeenCalledWith(words().ExpPrepaidRequested);
});

test("shows the backend's journal, its date, the ceiling and the monthly amounts before sending", () => {
  renderDialog();
  fill("Cameras", "218.200", "6");
  const tables = screen.getAllByRole("table");
  const journal = within(tables[0]);
  expect(journal.getByText("Prepaid expenses (1450)")).toBeTruthy();
  expect(journal.getByText("General expense (6900)")).toBeTruthy();
  expect(journal.getAllByText("218.200 JOD")).toHaveLength(2);
  expect(screen.getByText(label("ExpPrepaidJournalDated", { date: new Date(openingDate).toLocaleDateString("en-US", { timeZone: "UTC" }) }))).toBeTruthy();
  const months = within(tables[1]).getAllByRole("row").slice(1);
  expect(months).toHaveLength(6);
  expect(months[0].textContent).toContain("November 2026");
  expect(months[0].textContent).toContain("36.366 JOD");
  expect(months[5].textContent).toContain("April 2027");
  // The opening debit to the account and what is left of it to move.
  expect(screen.getAllByText("2,500 JOD")).toHaveLength(2);
});

test("a preview refusal is shown translated and nothing can be sent", () => {
  mocks.preview.mockReturnValue({ ...camerasPreview, available: false, blockedReason: "EXP_PREPAID_CEILING", journalLines: [], monthlyAmountsMinor: [] });
  renderDialog();
  fill("Cameras", "9999", "6");
  expect(screen.getByRole("alert").textContent).toBe(words().ServerError_EXP_PREPAID_CEILING);
  expect(submitButton().disabled).toBe(true);
  fireEvent.click(submitButton());
  expect(mocks.request).not.toHaveBeenCalled();
});

test("a preview that is not for the typed amount blocks the request", () => {
  mocks.preview.mockReturnValue({ ...camerasPreview, journalLines: [{ accountCode: "1450", debitMinor: 1, creditMinor: 0 }, { accountCode: "6900", debitMinor: 0, creditMinor: 1 }] });
  renderDialog();
  fill("Cameras", "218.200", "6");
  expect(screen.getByText(words().ExpPrepaidPreviewMismatch)).toBeTruthy();
  expect(submitButton().disabled).toBe(true);
});

test("while the preview loads it says so and nothing can be sent", () => {
  mocks.preview.mockReturnValue(undefined);
  renderDialog();
  fill("Cameras", "218.200", "6");
  expect(screen.getByText(words().ExpPrepaidPreviewLoading)).toBeTruthy();
  expect(submitButton().disabled).toBe(true);
});

test("without a title it says why and sends nothing", () => {
  renderDialog();
  fill("  ", "218.200", "6");
  fireEvent.click(submitButton());
  expect(screen.getByText(words().ExpPrepaidTitleRequired)).toBeTruthy();
  expect(screen.getByLabelText(words().ExpPrepaidItemTitle).getAttribute("aria-invalid")).toBe("true");
  expect(mocks.request).not.toHaveBeenCalled();
});

test("a term over 60 months asks no preview, says why and sends nothing", () => {
  renderDialog();
  fill("Cameras", "218.200", "61");
  expect(mocks.preview).not.toHaveBeenCalled();
  expect(screen.getByText(words().ExpPrepaidPreviewEmpty)).toBeTruthy();
  fireEvent.click(submitButton());
  expect(screen.getByText(label("ExpPrepaidFiguresRequired", { max: 60 }))).toBeTruthy();
  expect(mocks.request).not.toHaveBeenCalled();
});

test.each([
  ["en", "EXP_PREPAID_PENDING"],
  ["ar", "EXP_PREPAID_PERIOD"],
  ["ar", "EXP_PREPAID_AUTHORITY"],
] as const)("a %s refusal (%s) from the request is shown translated, never raw, and keeps the dialog open", async (locale, code) => {
  mocks.locale = locale;
  mocks.request.mockRejectedValue(new ConvexError({ code, message: "raw server text" }));
  const onClose = vi.fn();
  renderDialog(onClose);
  fill("Cameras", "218.200", "6");
  fireEvent.click(submitButton());
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(dictionaries[locale][`ServerError_${code}`]));
  expect(screen.queryByText("raw server text")).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
});

test("an uncoded failure shows only the generic refusal", async () => {
  mocks.request.mockRejectedValue(new Error("Uncaught TypeError in handler"));
  renderDialog();
  fill("Cameras", "218.200", "6");
  fireEvent.click(submitButton());
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(words().ServerError_EXP_PREPAID_UNAVAILABLE));
  expect(document.body.textContent).not.toContain("TypeError");
});

test("renders in Arabic, right to left, and parses Arabic digits into the same figures", async () => {
  mocks.locale = "ar";
  mocks.request.mockResolvedValue({ correctionId: "c-2" });
  mocks.preview.mockReturnValue({
    ...camerasPreview, monthlyAmountsMinor: [30_416, 30_416, 30_417, 30_417, 30_417, 30_417],
    journalLines: [{ accountCode: "1450", debitMinor: 182_500, creditMinor: 0 }, { accountCode: "6900", debitMinor: 0, creditMinor: 182_500 }],
  });
  renderDialog();
  expect(screen.getByRole("dialog").getAttribute("dir")).toBe("rtl");
  expect(screen.getByText(words().ExpPrepaidRequestTitle)).toBeTruthy();
  fill("مدفأة وغاز", "١٨٢٫٥٠٠", "٦");
  expect(mocks.preview).toHaveBeenLastCalledWith({ orgId, amountMinor: 182_500, expenseSystemKey: "GENERAL_EXPENSE", termMonths: 6 });
  expect(screen.getByText(`${words().ExpPrepaidPrepaidAccount} (1450)`)).toBeTruthy();
  expect(screen.getAllByText("182.500 د.أ")).toHaveLength(2);
  fireEvent.click(submitButton());
  await waitFor(() => expect(mocks.request).toHaveBeenCalledWith({ orgId, title: "مدفأة وغاز", amountMinor: 182_500, expenseSystemKey: "GENERAL_EXPENSE", termMonths: 6 }));
});