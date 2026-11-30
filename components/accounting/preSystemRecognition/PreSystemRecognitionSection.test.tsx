/**
 * SCRUM-997 part C: the "sales before the system started" card beneath the opening entry. The backend status decides
 * what is shown (nothing yet, pending, posted, undo pending, undone), the preview gives the ceiling and any blocker, and
 * the card says plainly that operational reports will not show the recognition. Readers without finance + cost
 * permission ask nothing; readers without finance management see the status only; a failed read degrades to one line.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import { PERMISSIONS } from "@/convex/utils/permissions";
import { dictionaries as appDictionaries } from "@/lib/i18n/dictionaries";
import { PreSystemRecognitionSection } from "./PreSystemRecognitionSection";

const dictionaries = appDictionaries as unknown as Record<"en" | "ar", Record<string, string>>;

const mocks = vi.hoisted(() => ({
  status: vi.fn(),
  preview: vi.fn(),
  mutate: vi.fn(),
  queryArgs: [] as unknown[],
  permissions: [] as string[],
  locale: "en" as "en" | "ar",
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">, args: unknown) => {
    mocks.queryArgs.push(args);
    if (args === "skip") return undefined;
    const name = getFunctionName(ref);
    if (name === "openingPreSystemRecognition:recognitionStatus") return mocks.status();
    if (name === "openingPreSystemRecognition:previewRecognition") return mocks.preview();
    if (name === "accountingCutover:openingBalanceStatus") return { currency: "JOD" };
    throw new Error(`Unexpected query ${name}`);
  },
  useMutation: () => mocks.mutate,
}));
vi.mock("@/components/ui/sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({
    isOwner: false, isLoading: false, membership: { userId: "viewer" },
    hasPermission: (permission: string) => mocks.permissions.includes(permission),
  }),
}));
vi.mock("@/hooks/useCurrencyFormatter", () => ({
  useCurrencyFormatterInCurrency: () => (amount: number, currency: string, digits = 0) => `${currency} ${amount.toFixed(digits)}`,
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
const windowStart = Date.UTC(2026, 10, 1);
const openingDate = Date.UTC(2026, 10, 16);
const preview = {
  available: true, blockedReason: null as string | null, openingDate, windowStart, windowEnd: openingDate,
  openingNetRetainedMinor: 9_000_000, openingExpenseMinor: 0, recognisedMarginMinor: 0, remainingCeilingMinor: 9_000_000, codeClash: false,
  netResultCodeClash: false,
};
const view = {
  recognitionId: "rec-1" as Id<"openingPreSystemRecognitions">, status: "PENDING" as const, salesMinor: 12_500_000 as number | null, costMinor: 10_000_000 as number | null,
  netResultMinor: null as number | null, windowStart, windowEnd: openingDate, reason: "November sales before go-live", requestedByMe: false,
  journalEntryId: null as Id<"journalEntries"> | null, undoRequestedByMe: false, undoReason: null as string | null,
  undoJournalEntryId: null as Id<"journalEntries"> | null,
};
type View = Omit<typeof view, "status"> & { status: "PENDING" | "APPROVED" | "UNDO_PENDING" | "UNDONE" | "DISMISSED" };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.locale = "en";
  mocks.permissions = MANAGER;
  mocks.queryArgs = [];
  mocks.preview.mockReturnValue(preview);
  mocks.status.mockReturnValue({ pending: null, recognised: [] });
});
afterEach(() => cleanup());

const words = () => dictionaries[mocks.locale];
const renderCard = () => render(<PreSystemRecognitionSection orgId={orgId} />);
const figure = (scope: HTMLElement, label: string) => within(scope).getByText(label).closest("dt")?.nextElementSibling?.textContent;
const date = (ms: number) => new Date(ms).toLocaleDateString(mocks.locale === "ar" ? "ar-JO" : "en-US", { timeZone: "UTC" });

test("without view finance and view cost price nothing is asked and nothing is shown", () => {
  mocks.permissions = [PERMISSIONS.VIEW_FINANCE, PERMISSIONS.MANAGE_FINANCE];
  const { container } = renderCard();
  expect(container.textContent).toBe("");
  expect(mocks.queryArgs.every((args) => args === "skip")).toBe(true);
});

test("while the backend answers, a loading line is shown", () => {
  mocks.status.mockReturnValue(undefined);
  renderCard();
  expect(screen.getByRole("status").textContent).toContain(words().PreSystemLoading);
});

test.each(["en", "ar"] as const)("with nothing requested (%s): the report statement, the ceiling and the request action", (locale) => {
  mocks.locale = locale;
  renderCard();
  const card = screen.getByRole("region", { name: words().PreSystemTitle });
  expect(card.textContent).toContain(words().PreSystemReportsNote);
  expect(card.textContent).toContain(words().PreSystemNoRequest);
  expect(figure(card, words().PreSystemOpeningDate)).toBe(date(openingDate));
  expect(figure(card, words().PreSystemOpeningProfit)).toBe("JOD 9000.000");
  expect(figure(card, words().PreSystemCeilingRemaining)).toBe("JOD 9000.000");
  expect(within(card).getByRole("button", { name: words().PreSystemRequestAction })).toBeTruthy();
});

test.each(["en", "ar"] as const)("a pending request by someone else (%s) shows the stored figures, margin and window", (locale) => {
  mocks.locale = locale;
  mocks.status.mockReturnValue({ pending: view, recognised: [] });
  mocks.preview.mockReturnValue({ ...preview, available: false, blockedReason: "PRE_SYSTEM_PENDING" });
  renderCard();
  const card = screen.getByRole("region", { name: words().PreSystemTitle });
  expect(within(card).getByText(words().PreSystemStatus_PENDING)).toBeTruthy();
  expect(figure(card, words().PreSystemRequestedBy)).toBe(words().PreSystemByOther);
  expect(figure(card, words().PreSystemSales)).toBe("JOD 12500.000");
  expect(figure(card, words().PreSystemCost)).toBe("JOD 10000.000");
  expect(figure(card, words().PreSystemMargin)).toBe("JOD 2500.000");
  expect(figure(card, words().PreSystemWindow)).toBe(
    words().PreSystemWindowValue.replace("{start}", date(windowStart)).replace("{end}", date(openingDate)),
  );
  // The pending request is the blocker; its refusal text is not repeated, and no second request is offered.
  expect(card.textContent).not.toContain(words().ServerError_PRE_SYSTEM_PENDING);
  expect(within(card).queryByRole("button", { name: words().PreSystemRequestAction })).toBeNull();
  expect(within(card).getByRole("button", { name: words().PreSystemReview })).toBeTruthy();
});

test("the requester is told it waits for a second person, and the review opens without an approve button", () => {
  mocks.status.mockReturnValue({ pending: { ...view, requestedByMe: true }, recognised: [] });
  renderCard();
  expect(screen.getByText(words().PreSystemWaitingSecondPerson)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: words().PreSystemReview }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.queryByRole("button", { name: words().PreSystemApprove })).toBeNull();
  expect(dialog.getByRole("button", { name: words().PreSystemDismiss })).toBeTruthy();
});

// React keeps a component's state while it renders at the same position, unless its key changes
// (https://react.dev/learn/preserving-and-resetting-state). The open review belongs to one request.
test("an open review never rebinds to a newer request: it closes, and nothing is sent for the newer one", () => {
  mocks.status.mockReturnValue({ pending: view, recognised: [] });
  const { rerender } = renderCard();
  fireEvent.click(screen.getByRole("button", { name: words().PreSystemReview }));
  expect(screen.getByRole("dialog")).toBeTruthy();
  // R1 is dismissed elsewhere and R2 filed with other figures while the review of R1 is still open.
  const second = { ...view, recognitionId: "rec-2" as Id<"openingPreSystemRecognitions">, salesMinor: 99_000_000, costMinor: 1_000_000 };
  mocks.status.mockReturnValue({ pending: second, recognised: [] });
  rerender(<PreSystemRecognitionSection orgId={orgId} />);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(mocks.mutate).not.toHaveBeenCalled();
  // Reviewing R2 takes a fresh, deliberate open, which shows R2's own figures.
  fireEvent.click(screen.getByRole("button", { name: words().PreSystemReview }));
  expect(figure(screen.getByRole("dialog"), words().PreSystemSales)).toBe("JOD 99000.000");
});

test("an open undo review closes when the recognition's state changes under it", () => {
  const undoing: View = { ...view, status: "UNDO_PENDING", journalEntryId: "journal-77" as Id<"journalEntries">, undoReason: "Figures were wrong" };
  mocks.status.mockReturnValue({ pending: null, recognised: [undoing] });
  const { rerender } = renderCard();
  fireEvent.click(screen.getByRole("button", { name: words().PreSystemReviewUndo }));
  expect(screen.getByRole("dialog")).toBeTruthy();
  mocks.status.mockReturnValue({ pending: null, recognised: [{ ...undoing, status: "APPROVED", undoReason: null }] });
  rerender(<PreSystemRecognitionSection orgId={orgId} />);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(mocks.mutate).not.toHaveBeenCalled();
});

test("a posted recognition shows its journal, journal date and the undo action", () => {
  const posted: View = { ...view, status: "APPROVED", journalEntryId: "journal-77" as Id<"journalEntries"> };
  mocks.status.mockReturnValue({ pending: null, recognised: [posted] });
  mocks.preview.mockReturnValue({ ...preview, recognisedMarginMinor: 2_500_000, remainingCeilingMinor: 6_500_000 });
  renderCard();
  const item = screen.getByRole("listitem");
  expect(within(item).getByText(words().PreSystemStatus_APPROVED)).toBeTruthy();
  expect(figure(item, words().PreSystemJournal)).toBe("journal-77");
  expect(figure(item, words().PreSystemJournalDate)).toBe(date(openingDate));
  expect(within(item).getByRole("button", { name: words().PreSystemUndoAction })).toBeTruthy();
  expect(figure(screen.getByRole("region"), words().PreSystemCeilingRemaining)).toBe("JOD 6500.000");
});

test("an undo requested by the viewer shows its reason and that a second person must approve", () => {
  const undoing: View = { ...view, status: "UNDO_PENDING", journalEntryId: "journal-77" as Id<"journalEntries">, undoRequestedByMe: true, undoReason: "Figures were wrong" };
  mocks.status.mockReturnValue({ pending: null, recognised: [undoing] });
  renderCard();
  const item = screen.getByRole("listitem");
  expect(within(item).getByText(words().PreSystemStatus_UNDO_PENDING)).toBeTruthy();
  expect(within(item).getByText("Figures were wrong")).toBeTruthy();
  expect(within(item).getByText(words().PreSystemUndoWaitingSecondPerson)).toBeTruthy();
  expect(within(item).getByRole("button", { name: words().PreSystemReviewUndo })).toBeTruthy();
  expect(within(item).queryByRole("button", { name: words().PreSystemUndoAction })).toBeNull();
});

test("an undone recognition shows both journals and offers no action", () => {
  const undone: View = {
    ...view, status: "UNDONE", journalEntryId: "journal-77" as Id<"journalEntries">, undoJournalEntryId: "journal-78" as Id<"journalEntries">,
  };
  mocks.status.mockReturnValue({ pending: null, recognised: [undone] });
  renderCard();
  const item = screen.getByRole("listitem");
  expect(within(item).getByText(words().PreSystemStatus_UNDONE)).toBeTruthy();
  expect(figure(item, words().PreSystemUndoJournal)).toBe("journal-78");
  expect(within(item).queryAllByRole("button")).toHaveLength(0);
});

test.each([
  ["en", "PRE_SYSTEM_WINDOW"],
  ["ar", "PRE_SYSTEM_CODE_CLASH"],
] as const)("a blocked preview is explained in %s with the translated refusal and no request action", (locale, code) => {
  mocks.locale = locale;
  mocks.preview.mockReturnValue({ ...preview, available: false, blockedReason: code });
  renderCard();
  expect(screen.getByRole("region").textContent).toContain(dictionaries[locale][`ServerError_${code}`]);
  expect(screen.queryByRole("button", { name: words().PreSystemRequestAction })).toBeNull();
});

test("an unknown blocker code shows only the generic refusal", () => {
  mocks.preview.mockReturnValue({ ...preview, available: false, blockedReason: "SOMETHING_NEW" });
  renderCard();
  const text = screen.getByRole("region").textContent ?? "";
  expect(text).toContain(words().ServerError_PRE_SYSTEM_UNAVAILABLE);
  expect(text).not.toContain("SOMETHING_NEW");
});

test("a reader without finance management sees the status only", () => {
  mocks.permissions = READER;
  const posted: View = { ...view, status: "APPROVED", journalEntryId: "journal-77" as Id<"journalEntries"> };
  mocks.status.mockReturnValue({ pending: { ...view }, recognised: [posted] });
  renderCard();
  expect(screen.queryAllByRole("button")).toHaveLength(0);
  expect(screen.getByText(words().PreSystemManageNeeded)).toBeTruthy();
});

test("a failed read degrades to one translated line, never the raw error", () => {
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
  mocks.locale = "ar";
  mocks.status.mockImplementation(() => { throw new Error("raw backend failure"); });
  const { container } = renderCard();
  expect(container.textContent).toBe(dictionaries.ar.PreSystemUnavailable);
  consoleError.mockRestore();
});
