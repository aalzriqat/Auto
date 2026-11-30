/**
 * SCRUM-1054: the "move an opening expense to prepaid" card beneath the opening entry. The backend status decides what is
 * shown (nothing yet, pending, approved with its schedule); readers without view finance + view cost price ask nothing;
 * readers without finance management see the status only; one pending request blocks a new one; a failed read degrades
 * to one line.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import { PERMISSIONS } from "@/convex/utils/permissions";
import { dictionaries as appDictionaries } from "@/lib/i18n/dictionaries";
import { OpeningExpensePrepaidSection } from "./OpeningExpensePrepaidSection";

const dictionaries = appDictionaries as unknown as Record<"en" | "ar", Record<string, string>>;

const mocks = vi.hoisted(() => ({
  status: vi.fn(),
  opening: vi.fn(),
  queryArgs: [] as unknown[],
  permissions: [] as string[],
  locale: "en" as "en" | "ar",
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">, args: unknown) => {
    mocks.queryArgs.push(args);
    if (args === "skip") return undefined;
    const name = getFunctionName(ref);
    if (name === "openingExpenseToPrepaid:correctionStatus") return mocks.status();
    if (name === "accountingCutover:openingBalanceStatus") return mocks.opening();
    if (name === "openingExpenseToPrepaid:previewCorrection") return undefined;
    throw new Error(`Unexpected query ${name}`);
  },
  useMutation: () => vi.fn(),
}));
vi.mock("@/components/ui/sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({
    isOwner: false, isLoading: false,
    hasPermission: (permission: string) => mocks.permissions.includes(permission),
  }),
}));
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
const READER = [PERMISSIONS.VIEW_FINANCE, PERMISSIONS.VIEW_COST_PRICE];
const MANAGER = [...READER, PERMISSIONS.MANAGE_FINANCE];
const view = {
  correctionId: "corr-1" as Id<"openingExpensePrepaidCorrections">, status: "PENDING" as "PENDING" | "APPROVED" | "DISMISSED", title: "Cameras",
  amountMinor: 218_200, expenseSystemKey: "GENERAL_EXPENSE", termMonths: 6, startYearMonth: "2026-11", requestedByMe: false,
  journalEntryId: null as Id<"journalEntries"> | null, scheduleId: null as Id<"prepaidExpenseSchedules"> | null,
};
const approvedView = { ...view, correctionId: "corr-0" as Id<"openingExpensePrepaidCorrections">, status: "APPROVED" as const,
  journalEntryId: "journal-9" as Id<"journalEntries">, scheduleId: "schedule-9" as Id<"prepaidExpenseSchedules"> };

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  mocks.locale = "en";
  mocks.permissions = MANAGER;
  mocks.queryArgs = [];
  mocks.status.mockReturnValue({ pending: null, approved: [] });
  mocks.opening.mockReturnValue({ posted: true, currency: "JOD" });
});
afterEach(() => cleanup());

const words = () => dictionaries[mocks.locale];
const renderCard = () => render(<OpeningExpensePrepaidSection orgId={orgId} />);
const requestButton = () => screen.queryByRole("button", { name: words().ExpPrepaidRequestAction });

test("without view finance and view cost price it asks nothing and shows nothing", () => {
  mocks.permissions = [PERMISSIONS.VIEW_FINANCE, PERMISSIONS.MANAGE_FINANCE];
  const { container } = renderCard();
  expect(container.textContent).toBe("");
  expect(mocks.queryArgs.every((args) => args === "skip")).toBe(true);
});

test("while loading it says so", () => {
  mocks.status.mockReturnValue(undefined);
  renderCard();
  expect(screen.getByText(words().ExpPrepaidLoading)).toBeTruthy();
  expect(requestButton()).toBeNull();
});

test("with nothing yet a manager can open the request", () => {
  renderCard();
  expect(screen.getByText(words().ExpPrepaidNone)).toBeTruthy();
  fireEvent.click(requestButton() as HTMLElement);
  expect(screen.getByRole("dialog")).toBeTruthy();
  expect(screen.getByText(words().ExpPrepaidPreviewEmpty)).toBeTruthy();
});

test("a reader without finance management sees the status read-only", () => {
  mocks.permissions = READER;
  mocks.status.mockReturnValue({ pending: view, approved: [] });
  renderCard();
  expect(screen.getByText("Cameras")).toBeTruthy();
  expect(screen.getByText(words().ExpPrepaidManageNeeded)).toBeTruthy();
  expect(requestButton()).toBeNull();
  expect(screen.queryByRole("button", { name: words().ExpPrepaidReview })).toBeNull();
});

test("a pending request blocks a new one; the manager can review it", () => {
  mocks.status.mockReturnValue({ pending: { ...view, requestedByMe: true }, approved: [] });
  renderCard();
  expect(screen.getByText(words().ExpPrepaidStatus_PENDING)).toBeTruthy();
  expect(screen.getByText(words().ExpPrepaidWaitingSecondPerson)).toBeTruthy();
  expect(screen.getByText(words().ExpPrepaidOneAtATime)).toBeTruthy();
  expect(requestButton()).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: words().ExpPrepaidReview }));
  expect(within(screen.getByRole("dialog")).getByText(words().ExpPrepaidReviewTitle)).toBeTruthy();
});

test("without a posted opening entry it says so and offers no request", () => {
  mocks.opening.mockReturnValue({ posted: false, currency: "JOD" });
  renderCard();
  expect(screen.getByText(words().ExpPrepaidNoOpening)).toBeTruthy();
  expect(requestButton()).toBeNull();
});

test.each(["en", "ar"] as const)("an approved correction shows in %s with its journal and monthly schedule", (locale) => {
  mocks.locale = locale;
  mocks.status.mockReturnValue({ pending: null, approved: [approvedView] });
  renderCard();
  expect(screen.getByText(words().ExpPrepaidTitle)).toBeTruthy();
  expect(screen.getByText(words().ExpPrepaidStatus_APPROVED)).toBeTruthy();
  expect(screen.getByText(locale === "ar" ? "218.200 د.أ" : "218.200 JOD")).toBeTruthy();
  expect(screen.getByText("journal-9")).toBeTruthy();
  const rows = within(screen.getByRole("table")).getAllByRole("row").slice(1);
  expect(rows).toHaveLength(6);
  const first = new Date(Date.UTC(2026, 10, 1)).toLocaleDateString(locale === "ar" ? "ar-JO" : "en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  expect(rows[0].textContent).toContain(first);
  // A new item can still be requested after an approval.
  expect(requestButton()).toBeTruthy();
});

test("a failed read degrades to one line instead of taking the page down", () => {
  mocks.status.mockImplementation(() => { throw new Error("Server Error: function not found"); });
  renderCard();
  expect(screen.getByText(words().ExpPrepaidUnavailable)).toBeTruthy();
  expect(document.body.textContent).not.toContain("function not found");
});
