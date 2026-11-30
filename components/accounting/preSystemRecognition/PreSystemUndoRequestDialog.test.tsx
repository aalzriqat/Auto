/**
 * SCRUM-997 part C: asking for a posted recognition to be undone. A reason is required; the request sends the
 * recognition and the trimmed reason once; a refusal is shown in the user's language.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { getFunctionName, type FunctionReference } from "convex/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import { dictionaries as appDictionaries } from "@/lib/i18n/dictionaries";
import { PreSystemUndoRequestDialog } from "./PreSystemUndoRequestDialog";

const dictionaries = appDictionaries as unknown as Record<"en" | "ar", Record<string, string>>;

const mocks = vi.hoisted(() => ({
  requestUndo: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
  locale: "en" as "en" | "ar",
}));

vi.mock("convex/react", () => ({
  useQuery: () => { throw new Error("No query expected"); },
  useMutation: (ref: FunctionReference<"mutation">) => {
    const name = getFunctionName(ref);
    if (name === "openingPreSystemUndo:requestUndo") return mocks.requestUndo;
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
const view = {
  recognitionId: "rec-1" as Id<"openingPreSystemRecognitions">, status: "APPROVED" as const, salesMinor: 12_500_000, costMinor: 10_000_000,
  netResultMinor: null, windowStart: Date.UTC(2026, 10, 1), windowEnd: Date.UTC(2026, 10, 16), reason: "Before go-live", requestedByMe: false,
  journalEntryId: "journal-77" as Id<"journalEntries">, undoRequestedByMe: false, undoReason: null, undoJournalEntryId: null,
};
const format = (minor: number) => `JOD ${(minor / 1000).toFixed(3)}`;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.locale = "en";
});
afterEach(() => cleanup());

const words = () => dictionaries[mocks.locale];
const renderDialog = (onClose = vi.fn()) => render(<PreSystemUndoRequestDialog orgId={orgId} view={view} format={format} onClose={onClose} />);
const submit = () => fireEvent.click(screen.getByRole("button", { name: words().PreSystemUndoAction }));

test("cannot request an undo without a reason", () => {
  renderDialog();
  submit();
  expect(screen.getByText(words().PreSystemReasonRequired)).toBeTruthy();
  expect(screen.getByLabelText(words().PreSystemUndoReason).getAttribute("aria-invalid")).toBe("true");
  expect(mocks.requestUndo).not.toHaveBeenCalled();
});

test("sends the recognition and the trimmed reason once, then closes", async () => {
  let finish: (value: unknown) => void = () => undefined;
  mocks.requestUndo.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  const onClose = vi.fn();
  renderDialog(onClose);
  fireEvent.change(screen.getByLabelText(words().PreSystemUndoReason), { target: { value: "  Figures were wrong  " } });
  submit();
  submit();
  expect(mocks.requestUndo).toHaveBeenCalledTimes(1);
  expect(mocks.requestUndo).toHaveBeenCalledWith({ orgId, recognitionId: view.recognitionId, reason: "Figures were wrong" });
  finish({ recognitionId: view.recognitionId });
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(mocks.toast.success).toHaveBeenCalledWith(words().PreSystemUndoRequested);
});

test.each(["en", "ar"] as const)("a closed-period refusal is shown in %s and keeps the dialog open", async (locale) => {
  mocks.locale = locale;
  mocks.requestUndo.mockRejectedValue(new ConvexError({ code: "PRE_SYSTEM_PERIOD", message: "raw server text" }));
  const onClose = vi.fn();
  renderDialog(onClose);
  expect(screen.getByRole("dialog").getAttribute("dir")).toBe(locale === "ar" ? "rtl" : "ltr");
  fireEvent.change(screen.getByLabelText(words().PreSystemUndoReason), { target: { value: "Figures were wrong" } });
  submit();
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(dictionaries[locale].ServerError_PRE_SYSTEM_PERIOD));
  expect(screen.queryByText("raw server text")).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
});
