/**
 * SCRUM-1054: the second person's decision on a pending request. Approve sends exactly the stored title, amount, account
 * and term shown; the requester is told a different person must approve and is offered only Dismiss; the approver is
 * told plainly there is no undo; a blocker other than the pending request itself stops approval; refusals are translated.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { getFunctionName, type FunctionReference } from "convex/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import { dictionaries as appDictionaries } from "@/lib/i18n/dictionaries";
import { ExpensePrepaidReviewDialog } from "./ExpensePrepaidReviewDialog";
import { useExactMinorFormatter } from "./expensePrepaidShared";

const dictionaries = appDictionaries as unknown as Record<"en" | "ar", Record<string, string>>;

const mocks = vi.hoisted(() => ({
  preview: vi.fn(),
  approve: vi.fn(),
  dismiss: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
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
    if (name === "openingExpenseToPrepaid:approveCorrection") return mocks.approve;
    if (name === "openingExpenseToPrepaid:dismissCorrection") return mocks.dismiss;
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
const pending = {
  correctionId: "corr-1" as Id<"openingExpensePrepaidCorrections">, status: "PENDING" as const, title: "Heater and gas", amountMinor: 182_500,
  expenseSystemKey: "GENERAL_EXPENSE", termMonths: 6, startYearMonth: "2026-11", requestedByMe: false,
  journalEntryId: null as Id<"journalEntries"> | null, scheduleId: null as Id<"prepaidExpenseSchedules"> | null,
};
/** The preview for a request that is already waiting answers "pending" and lists no lines: the request itself blocks it. */
const pendingPreview = {
  available: false, blockedReason: "EXP_PREPAID_PENDING" as string | null, openingDate, startYearMonth: "2026-11", expenseAccountCode: "6900",
  openingDebitMinor: 2_500_000, approvedMinor: 218_200, remainingCeilingMinor: 2_281_800, journalLines: [], monthlyAmountsMinor: [],
};
const format = (minor: number | null | undefined) => `JOD ${((minor ?? 0) / 1000).toFixed(3)}`;
const reviewed = {
  orgId, correctionId: pending.correctionId, expectedTitle: "Heater and gas", expectedAmountMinor: 182_500,
  expectedExpenseSystemKey: "GENERAL_EXPENSE", expectedTermMonths: 6,
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.locale = "en";
  mocks.preview.mockReturnValue(pendingPreview);
});
afterEach(() => cleanup());

const words = () => dictionaries[mocks.locale];
const renderDialog = (overrides: Partial<typeof pending> = {}, onClose = vi.fn()) =>
  render(<ExpensePrepaidReviewDialog orgId={orgId} pending={{ ...pending, ...overrides }} format={format} onClose={onClose} />);
const figure = (label: string) => within(screen.getByRole("dialog")).getByText(label).closest("dt")?.nextElementSibling?.textContent;
const approveButton = () => screen.queryByRole("button", { name: words().ExpPrepaidApprove }) as HTMLButtonElement | null;

test.each(["en", "ar"] as const)("shows in %s the stored request, the journal, the months and that there is no undo", (locale) => {
  mocks.locale = locale;
  renderDialog();
  expect(figure(words().ExpPrepaidAmount)).toBe("JOD 182.500");
  expect(figure(words().ExpPrepaidExpenseAccount)).toBe(words().OpeningPrepaidCategoryGeneral);
  expect(figure(words().ExpPrepaidRemaining)).toBe("JOD 2281.800");
  const [journal, months] = screen.getAllByRole("table");
  expect(within(journal).getAllByText("JOD 182.500")).toHaveLength(2);
  expect(within(journal).getByText(`${words().OpeningPrepaidCategoryGeneral} (6900)`)).toBeTruthy();
  expect(within(months).getAllByRole("row").slice(1).map((row) => row.lastElementChild?.textContent))
    .toEqual(["JOD 30.416", "JOD 30.416", "JOD 30.417", "JOD 30.417", "JOD 30.417", "JOD 30.417"]);
  expect(screen.getByText(words().ExpPrepaidNoUndo)).toBeTruthy();
  expect(screen.getByRole("dialog").getAttribute("dir")).toBe(locale === "ar" ? "rtl" : "ltr");
  // The pending request's own "pending" answer is not shown as a reason to refuse it.
  expect(screen.queryByText((text) => text.includes(words().ServerError_EXP_PREPAID_PENDING))).toBeNull();
});

/** The dialog as the card mounts it: with the screen's exact minor-unit formatter, not the stub above. */
function WithExactFormatter({ amountMinor }: Readonly<{ amountMinor: number }>) {
  const format = useExactMinorFormatter("JOD");
  return <ExpensePrepaidReviewDialog orgId={orgId} pending={{ ...pending, amountMinor }} format={format} onClose={vi.fn()} />;
}

test.each(["en", "ar"] as const)("with the real formatter in %s the approver sees 218.200 exactly, in the figures and the journal", (locale) => {
  mocks.locale = locale;
  render(<WithExactFormatter amountMinor={218_200} />);
  const shown = locale === "ar" ? "218.200 د.أ" : "218.200 JOD";
  expect(figure(words().ExpPrepaidAmount)).toBe(shown);
  expect(within(screen.getAllByRole("table")[0]).getAllByText(shown)).toHaveLength(2);
});

test("approve sends exactly the stored title, amount, account and term shown, once", async () => {
  let finish: (value: unknown) => void = () => undefined;
  mocks.approve.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  const onClose = vi.fn();
  renderDialog({}, onClose);
  fireEvent.click(approveButton() as HTMLButtonElement);
  expect(approveButton()?.disabled).toBe(true);
  expect((screen.getByRole("button", { name: words().ExpPrepaidDismiss }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(approveButton() as HTMLButtonElement);
  expect(mocks.approve).toHaveBeenCalledTimes(1);
  expect(mocks.approve).toHaveBeenCalledWith(reviewed);
  finish({ eventId: "e", journalEntryId: "j", scheduleId: "s" });
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(mocks.toast.success).toHaveBeenCalledWith(words().ExpPrepaidApproved);
});

test("the requester is told a different person must approve and is offered only dismiss", async () => {
  mocks.dismiss.mockResolvedValue(null);
  const onClose = vi.fn();
  renderDialog({ requestedByMe: true }, onClose);
  expect(screen.getByText(words().ExpPrepaidWaitingSecondPerson)).toBeTruthy();
  expect(approveButton()).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: words().ExpPrepaidDismiss }));
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(mocks.dismiss).toHaveBeenCalledWith({ orgId, correctionId: pending.correctionId });
  expect(mocks.approve).not.toHaveBeenCalled();
  expect(mocks.toast.success).toHaveBeenCalledWith(words().ExpPrepaidDismissed);
});

test("a blocker other than the request itself is shown translated and approval is unavailable", () => {
  mocks.preview.mockReturnValue({ ...pendingPreview, blockedReason: "EXP_PREPAID_PERIOD" });
  renderDialog();
  expect(screen.getByText((text) => text.includes(words().ServerError_EXP_PREPAID_PERIOD))).toBeTruthy();
  expect(approveButton()?.disabled).toBe(true);
  expect((screen.getByRole("button", { name: words().ExpPrepaidDismiss }) as HTMLButtonElement).disabled).toBe(false);
});

test("while the preview loads it says so and approval waits", () => {
  mocks.preview.mockReturnValue(undefined);
  renderDialog();
  expect(screen.getByText(words().ExpPrepaidPreviewLoading)).toBeTruthy();
  expect(approveButton()?.disabled).toBe(true);
});

test.each([
  ["en", "EXP_PREPAID_FIGURES_CHANGED"],
  ["ar", "EXP_PREPAID_SECOND_PERSON"],
  ["ar", "EXP_PREPAID_CEILING"],
] as const)("a %s refusal (%s) is shown translated, never raw, and keeps the dialog open", async (locale, code) => {
  mocks.locale = locale;
  mocks.approve.mockRejectedValue(new ConvexError({ code, message: "raw server text" }));
  const onClose = vi.fn();
  renderDialog({}, onClose);
  fireEvent.click(approveButton() as HTMLButtonElement);
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(dictionaries[locale][`ServerError_${code}`]));
  expect(screen.queryByText("raw server text")).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
});

test("a dismiss refusal is shown too, never swallowed", async () => {
  mocks.dismiss.mockRejectedValue(new ConvexError({ code: "EXP_PREPAID_STATE", message: "raw" }));
  renderDialog();
  fireEvent.click(screen.getByRole("button", { name: words().ExpPrepaidDismiss }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(words().ServerError_EXP_PREPAID_STATE));
});
