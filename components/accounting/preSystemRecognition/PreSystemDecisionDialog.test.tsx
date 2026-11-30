/**
 * SCRUM-997 part C: the second person's decision on a pending recognition or a pending undo. Approve sends exactly the
 * stored figures the row holds (its net result, or its sales and cost) and the window that are shown; the requester (of
 * the recognition, or of the undo) is told a different person must approve and is offered only Dismiss; refusals are
 * shown in the user's language, never raw.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { getFunctionName, type FunctionReference } from "convex/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import { dictionaries as appDictionaries } from "@/lib/i18n/dictionaries";
import { PreSystemDecisionDialog, type DecisionKind } from "./PreSystemDecisionDialog";

const dictionaries = appDictionaries as unknown as Record<"en" | "ar", Record<string, string>>;

const mocks = vi.hoisted(() => ({
  approveRecognition: vi.fn(),
  dismissRecognition: vi.fn(),
  approveUndo: vi.fn(),
  dismissUndo: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
  locale: "en" as "en" | "ar",
}));

vi.mock("convex/react", () => ({
  useQuery: () => { throw new Error("No query expected"); },
  useMutation: (ref: FunctionReference<"mutation">) => {
    const name = getFunctionName(ref);
    if (name === "openingPreSystemRecognition:approveRecognition") return mocks.approveRecognition;
    if (name === "openingPreSystemRecognition:dismissRecognition") return mocks.dismissRecognition;
    if (name === "openingPreSystemUndo:approveUndo") return mocks.approveUndo;
    if (name === "openingPreSystemUndo:dismissUndo") return mocks.dismissUndo;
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
const windowStart = Date.UTC(2026, 10, 1);
const windowEnd = Date.UTC(2026, 10, 16);
const view = {
  recognitionId: "rec-1" as Id<"openingPreSystemRecognitions">, status: "PENDING" as "PENDING" | "UNDO_PENDING",
  salesMinor: 12_500_000 as number | null, costMinor: 10_000_000 as number | null, netResultMinor: null as number | null,
  windowStart, windowEnd, reason: "November sales before go-live",
  requestedByMe: false, journalEntryId: null as Id<"journalEntries"> | null, undoRequestedByMe: false,
  undoReason: null as string | null, undoJournalEntryId: null as Id<"journalEntries"> | null,
};
const undoView = { ...view, status: "UNDO_PENDING" as const, journalEntryId: "journal-77" as Id<"journalEntries">, undoReason: "Figures were wrong" };
const format = (minor: number) => `JOD ${(minor / 1000).toFixed(3)}`;
const reviewed = { orgId, recognitionId: view.recognitionId, expectedSalesMinor: 12_500_000, expectedCostMinor: 10_000_000, expectedWindowStart: windowStart, expectedWindowEnd: windowEnd };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.locale = "en";
});
afterEach(() => cleanup());

const words = () => dictionaries[mocks.locale];
const renderDialog = (kind: DecisionKind, overrides: Partial<typeof view> = {}, onClose = vi.fn()) =>
  render(<PreSystemDecisionDialog orgId={orgId} kind={kind} view={{ ...(kind === "undo" ? undoView : view), ...overrides }} format={format} onClose={onClose} />);
const figure = (label: string) => within(screen.getByRole("dialog")).getByText(label).closest("dt")?.nextElementSibling?.textContent;

test.each(["en", "ar"] as const)("shows in %s the stored figures, margin, window and reason", (locale) => {
  mocks.locale = locale;
  renderDialog("recognition");
  expect(figure(words().PreSystemSales)).toBe("JOD 12500.000");
  expect(figure(words().PreSystemCost)).toBe("JOD 10000.000");
  expect(figure(words().PreSystemMargin)).toBe("JOD 2500.000");
  expect(figure(words().PreSystemRequestedBy)).toBe(words().PreSystemByOther);
  expect(screen.getByText("November sales before go-live")).toBeTruthy();
  expect(screen.getByRole("dialog").getAttribute("dir")).toBe(locale === "ar" ? "rtl" : "ltr");
});

test("approve sends exactly the figures and window shown, once", async () => {
  let finish: (value: unknown) => void = () => undefined;
  mocks.approveRecognition.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  const onClose = vi.fn();
  renderDialog("recognition", {}, onClose);
  const approve = screen.getByRole("button", { name: words().PreSystemApprove }) as HTMLButtonElement;
  fireEvent.click(approve);
  expect(approve.disabled).toBe(true);
  expect((screen.getByRole("button", { name: words().PreSystemDismiss }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(approve);
  expect(mocks.approveRecognition).toHaveBeenCalledTimes(1);
  expect(mocks.approveRecognition).toHaveBeenCalledWith(reviewed);
  finish({ eventId: "e", journalEntryId: "j" });
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(mocks.toast.success).toHaveBeenCalledWith(words().PreSystemApproved);
});

test("the requester is told a different person must approve and is offered only dismiss", () => {
  renderDialog("recognition", { requestedByMe: true });
  expect(screen.getByText(words().PreSystemWaitingSecondPerson)).toBeTruthy();
  expect(screen.queryByRole("button", { name: words().PreSystemApprove })).toBeNull();
  expect((screen.getByRole("button", { name: words().PreSystemDismiss }) as HTMLButtonElement).disabled).toBe(false);
});

test("dismiss withdraws the request and posts nothing", async () => {
  mocks.dismissRecognition.mockResolvedValue(null);
  const onClose = vi.fn();
  renderDialog("recognition", { requestedByMe: true }, onClose);
  fireEvent.click(screen.getByRole("button", { name: words().PreSystemDismiss }));
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(mocks.dismissRecognition).toHaveBeenCalledWith({ orgId, recognitionId: view.recognitionId });
  expect(mocks.approveRecognition).not.toHaveBeenCalled();
});

test("an undo is approved with the stored figures and window, by someone other than its requester", async () => {
  mocks.approveUndo.mockResolvedValue({ eventId: "e2", journalEntryId: "j2" });
  const onClose = vi.fn();
  renderDialog("undo", { requestedByMe: true }, onClose);
  // The recognition's requester may approve its undo; only the undo's requester may not.
  expect(screen.getByText("Figures were wrong")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: words().PreSystemUndoApprove }));
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(mocks.approveUndo).toHaveBeenCalledWith(reviewed);
  expect(mocks.toast.success).toHaveBeenCalledWith(words().PreSystemUndone);
});

test("the undo's requester sees the waiting notice and may only dismiss the undo", async () => {
  mocks.dismissUndo.mockResolvedValue(null);
  renderDialog("undo", { undoRequestedByMe: true });
  expect(screen.getByText(words().PreSystemUndoWaitingSecondPerson)).toBeTruthy();
  expect(screen.queryByRole("button", { name: words().PreSystemUndoApprove })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: words().PreSystemUndoDismiss }));
  await waitFor(() => expect(mocks.dismissUndo).toHaveBeenCalledWith({ orgId, recognitionId: view.recognitionId }));
});

test.each([
  ["en", "PRE_SYSTEM_FIGURES_CHANGED"],
  ["ar", "PRE_SYSTEM_SECOND_PERSON"],
  ["ar", "PRE_SYSTEM_PERIOD"],
] as const)("a %s refusal (%s) is shown translated, never raw, and keeps the dialog open", async (locale, code) => {
  mocks.locale = locale;
  mocks.approveRecognition.mockRejectedValue(new ConvexError({ code, message: "raw server text" }));
  const onClose = vi.fn();
  renderDialog("recognition", {}, onClose);
  fireEvent.click(screen.getByRole("button", { name: words().PreSystemApprove }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(dictionaries[locale][`ServerError_${code}`]));
  expect(screen.queryByText("raw server text")).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
});

// A net-only row as the backend stores and returns it: sales and cost null, the net result alone.
const netRow = { salesMinor: null, costMinor: null, netResultMinor: 4_393_700 };
const reviewedNet = { orgId, recognitionId: view.recognitionId, expectedNetResultMinor: 4_393_700, expectedWindowStart: windowStart, expectedWindowEnd: windowEnd };

test.each(["en", "ar"] as const)("a net-only row shows in %s its net result only, says gross figures are not shown, and is approved with the net result alone", async (locale) => {
  mocks.locale = locale;
  mocks.approveRecognition.mockResolvedValue({ eventId: "e", journalEntryId: "j" });
  const onClose = vi.fn();
  renderDialog("recognition", netRow, onClose);
  expect(figure(words().PreSystemNetResult)).toBe("JOD 4393.700");
  expect(within(screen.getByRole("dialog")).queryByText(words().PreSystemSales)).toBeNull();
  expect(within(screen.getByRole("dialog")).queryByText(words().PreSystemCost)).toBeNull();
  expect(screen.getByText(words().PreSystemNetNoGross)).toBeTruthy();
  expect(screen.queryByText(words().PreSystemApproveNotReady)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: words().PreSystemApprove }));
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(mocks.approveRecognition).toHaveBeenCalledTimes(1);
  expect(mocks.approveRecognition).toHaveBeenCalledWith(reviewedNet);
});

test("a net-only undo is approved with the net result alone, never with sales or cost", async () => {
  mocks.approveUndo.mockResolvedValue({ eventId: "e2", journalEntryId: "j2" });
  const onClose = vi.fn();
  renderDialog("undo", netRow, onClose);
  expect(figure(words().PreSystemNetResult)).toBe("JOD 4393.700");
  fireEvent.click(screen.getByRole("button", { name: words().PreSystemUndoApprove }));
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(mocks.approveUndo).toHaveBeenCalledWith(reviewedNet);
  expect(mocks.approveUndo.mock.calls[0][0]).not.toHaveProperty("expectedSalesMinor");
});

test("a net-only row's requester is offered only dismiss", () => {
  renderDialog("recognition", { ...netRow, requestedByMe: true });
  expect(screen.getByText(words().PreSystemWaitingSecondPerson)).toBeTruthy();
  expect(screen.queryByRole("button", { name: words().PreSystemApprove })).toBeNull();
});

test("a row with neither figures shows dashes, never zero, and offers no approval", () => {
  renderDialog("recognition", { salesMinor: null, costMinor: null });
  expect(figure(words().PreSystemNetResult)).toBe("—");
  expect(screen.getByText(words().PreSystemApproveNotReady)).toBeTruthy();
  expect(document.body.textContent).not.toContain("JOD 0.000");
  expect(screen.queryByRole("button", { name: words().PreSystemApprove })).toBeNull();
});

test.each(["en", "ar"] as const)("in %s a refusal that arrives after the dialog closed is still shown, as a toast", async (locale) => {
  mocks.locale = locale;
  let refuse: (error: unknown) => void = () => undefined;
  mocks.approveRecognition.mockReturnValue(new Promise((_resolve, reject) => { refuse = reject; }));
  const { unmount } = renderDialog("recognition");
  fireEvent.click(screen.getByRole("button", { name: words().PreSystemApprove }));
  // The request disappears while the call is in flight: the item remounts and this dialog is gone.
  unmount();
  refuse(new ConvexError({ code: "PRE_SYSTEM_STATE", message: "raw server text" }));
  await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith(dictionaries[locale].ServerError_PRE_SYSTEM_STATE));
  expect(mocks.toast.success).not.toHaveBeenCalled();
});

test("while the dialog is open a refusal is shown inline, not as a toast", async () => {
  mocks.approveRecognition.mockRejectedValue(new ConvexError({ code: "PRE_SYSTEM_STATE", message: "raw" }));
  renderDialog("recognition");
  fireEvent.click(screen.getByRole("button", { name: words().PreSystemApprove }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(words().ServerError_PRE_SYSTEM_STATE));
  expect(mocks.toast.error).not.toHaveBeenCalled();
});

test("an uncoded failure shows only the generic refusal", async () => {
  mocks.approveUndo.mockRejectedValue(new Error("Uncaught ReferenceError in handler"));
  renderDialog("undo");
  fireEvent.click(screen.getByRole("button", { name: words().PreSystemUndoApprove }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(words().ServerError_PRE_SYSTEM_UNAVAILABLE));
  expect(document.body.textContent).not.toContain("ReferenceError");
});
