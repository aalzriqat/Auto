/**
 * SCRUM-997 part C: the request dialog. The person chooses what they have: only the net result (the default) or the
 * sales and cost totals, and gives a reason; the window, ceiling and opening date are the backend's. Before submitting it
 * shows the posting rule's journal: net only, Dr 3100 / Cr 4191 "Net Result of Deals Before System Start"; sales and
 * cost, Dr 3100 margin, Dr 5190 cost, Cr 4190 sales, at the opening date. Exactly one shape is sent, as integer minor
 * units, once; each shape is held back only by its own account-code clash. It cannot submit without amounts or a
 * reason, and shows a coded refusal in the user's language and anything else as the generic refusal.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { getFunctionName, type FunctionReference } from "convex/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import { dictionaries as appDictionaries } from "@/lib/i18n/dictionaries";
import { PreSystemRequestDialog } from "./PreSystemRequestDialog";

const dictionaries = appDictionaries as unknown as Record<"en" | "ar", Record<string, string>>;

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
  locale: "en" as "en" | "ar",
}));

vi.mock("convex/react", () => ({
  useQuery: () => { throw new Error("No query expected"); },
  useMutation: (ref: FunctionReference<"mutation">) => {
    const name = getFunctionName(ref);
    if (name === "openingPreSystemRecognition:requestRecognition") return mocks.request;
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
const preview = {
  available: true, blockedReason: null, openingDate, windowStart: Date.UTC(2026, 10, 1), windowEnd: openingDate,
  openingNetRetainedMinor: 9_000_000, openingExpenseMinor: 0, recognisedMarginMinor: 0, remainingCeilingMinor: 9_000_000, codeClash: false,
  netResultCodeClash: false,
};
const format = (minor: number) => `JOD ${(minor / 1000).toFixed(3)}`;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.locale = "en";
});
afterEach(() => cleanup());

const words = () => dictionaries[mocks.locale];
const renderDialog = (onClose = vi.fn(), shown = preview) =>
  render(<PreSystemRequestDialog orgId={orgId} currency="JOD" preview={shown} format={format} onClose={onClose} />);
const label = (key: string) => words()[key].replace("{currency}", "JOD");
const chooseGross = () => fireEvent.click(screen.getByRole("radio", { name: words().PreSystemModeGross }));
function fill(sales: string, cost: string, reason: string) {
  chooseGross();
  fireEvent.change(screen.getByLabelText(label("PreSystemSalesInput")), { target: { value: sales } });
  fireEvent.change(screen.getByLabelText(label("PreSystemCostInput")), { target: { value: cost } });
  fireEvent.change(screen.getByLabelText(words().PreSystemReason), { target: { value: reason } });
}
function fillNet(netResult: string, reason: string) {
  fireEvent.change(screen.getByLabelText(label("PreSystemNetInput")), { target: { value: netResult } });
  fireEvent.change(screen.getByLabelText(words().PreSystemReason), { target: { value: reason } });
}
const submitButton = () => screen.getByRole("button", { name: words().PreSystemSubmit }) as HTMLButtonElement;
const submit = () => fireEvent.click(submitButton());
const previewRows = () =>
  within(screen.getByRole("region", { name: words().PreSystemPreviewTitle })).getAllByRole("row").slice(1).map((row) => row.textContent);

test.each(["en", "ar"] as const)("in %s the net result only is the default, with its two-line journal and the no-gross statement", (locale) => {
  mocks.locale = locale;
  renderDialog();
  expect(screen.getByRole("group", { name: words().PreSystemEntryMode })).toBeTruthy();
  expect((screen.getByRole("radio", { name: words().PreSystemModeNet }) as HTMLInputElement).checked).toBe(true);
  expect((screen.getByRole("radio", { name: words().PreSystemModeGross }) as HTMLInputElement).checked).toBe(false);
  expect(screen.queryByLabelText(label("PreSystemSalesInput"))).toBeNull();
  expect(screen.getByText(words().PreSystemNetNoGross)).toBeTruthy();
  expect(screen.getByRole("region", { name: words().PreSystemPreviewTitle }).textContent).toContain(words().PreSystemPreviewEmptyNet);
  fillNet("2500", "Owner's net result before go-live");
  expect(previewRows()).toEqual([
    `${words().PreSystemLineRetainedNet.replace("{code}", "3100")}JOD 2500.000`,
    `${words().PreSystemLineNetResult.replace("{code}", "4191")}JOD 2500.000`,
  ]);
});

test("the owner's net result is sent alone, as integer minor units with the trimmed reason, once, then closes", async () => {
  let finish: (value: unknown) => void = () => undefined;
  mocks.request.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  const onClose = vi.fn();
  renderDialog(onClose);
  fillNet("4393.700", "  Net result of 1 to 9 November  ");
  expect(submitButton().disabled).toBe(false);
  submit();
  expect(submitButton().disabled).toBe(true);
  submit();
  expect(mocks.request).toHaveBeenCalledTimes(1);
  expect(mocks.request).toHaveBeenCalledWith({ orgId, netResultMinor: 4_393_700, reason: "Net result of 1 to 9 November" });
  finish({ recognitionId: "rec-1" });
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(mocks.toast.success).toHaveBeenCalledWith(words().PreSystemRequested);
});

test.each(["en", "ar"] as const)("in %s a taken 4191 holds back only the net result, and says so", (locale) => {
  mocks.locale = locale;
  renderDialog(vi.fn(), { ...preview, netResultCodeClash: true });
  fillNet("2500", "Owner's net result before go-live");
  expect(screen.getByText(words().PreSystemNetCodeClash)).toBeTruthy();
  expect(submitButton().disabled).toBe(true);
  submit();
  expect(mocks.request).not.toHaveBeenCalled();
  chooseGross();
  expect(screen.queryByText(words().PreSystemNetCodeClash)).toBeNull();
  expect(submitButton().disabled).toBe(false);
});

test("a taken 4190 or 5190 holds back only sales and cost; the net result still goes", () => {
  renderDialog(vi.fn(), { ...preview, codeClash: true });
  expect(screen.queryByText(words().PreSystemGrossCodeClash)).toBeNull();
  expect(submitButton().disabled).toBe(false);
  chooseGross();
  expect(screen.getByText(words().PreSystemGrossCodeClash)).toBeTruthy();
  expect(submitButton().disabled).toBe(true);
  submit();
  expect(mocks.request).not.toHaveBeenCalled();
});

test("after typing sales and cost and switching back, only the net result is sent", async () => {
  mocks.request.mockResolvedValue({ recognitionId: "rec-1" });
  const onClose = vi.fn();
  renderDialog(onClose);
  fill("12500", "10000", "Owner's net result before go-live");
  expect(screen.queryByLabelText(label("PreSystemNetInput"))).toBeNull();
  expect(screen.queryByText(words().PreSystemNetNoGross)).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: words().PreSystemModeNet }));
  expect(screen.queryByLabelText(label("PreSystemSalesInput"))).toBeNull();
  fireEvent.change(screen.getByLabelText(label("PreSystemNetInput")), { target: { value: "4393.700" } });
  submit();
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(mocks.request).toHaveBeenCalledTimes(1);
  expect(mocks.request).toHaveBeenCalledWith({ orgId, netResultMinor: 4_393_700, reason: "Owner's net result before go-live" });
});

test.each(["en", "ar"] as const)("in %s an unavailable ceiling is shown as a dash, never as zero", (locale) => {
  mocks.locale = locale;
  renderDialog(vi.fn(), { ...preview, remainingCeilingMinor: null as unknown as number });
  const ceiling = within(screen.getByRole("dialog")).getByText(words().PreSystemCeilingRemaining).closest("dt")?.nextElementSibling?.textContent;
  expect(ceiling).toBe("—");
});

test("cannot submit without amounts or a reason: says why on each field and sends nothing", () => {
  renderDialog();
  chooseGross();
  submit();
  expect(screen.getByText(words().PreSystemAmountsRequired)).toBeTruthy();
  expect(screen.getByText(words().PreSystemReasonRequired)).toBeTruthy();
  expect(screen.getByLabelText(label("PreSystemSalesInput")).getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByLabelText(words().PreSystemReason).getAttribute("aria-invalid")).toBe("true");
  expect(mocks.request).not.toHaveBeenCalled();
});

test("more decimals than the currency allows is not sent", () => {
  renderDialog();
  fill("12500.0001", "10000", "Before go-live");
  submit();
  expect(screen.getByText(words().PreSystemAmountsRequired)).toBeTruthy();
  expect(mocks.request).not.toHaveBeenCalled();
});

test.each(["en", "ar"] as const)("shows the journal that will be posted in %s before submitting", (locale) => {
  mocks.locale = locale;
  renderDialog();
  chooseGross();
  const section = screen.getByRole("region", { name: words().PreSystemPreviewTitle });
  expect(section.textContent).toContain(words().PreSystemPreviewEmpty);
  fill("12500", "10000", "Before go-live");
  expect(previewRows()).toEqual([
    `${words().PreSystemLineRetained.replace("{code}", "3100")}JOD 2500.000`,
    `${words().PreSystemLineCost.replace("{code}", "5190")}JOD 10000.000`,
    `${words().PreSystemLineSales.replace("{code}", "4190")}JOD 12500.000`,
  ]);
  const opening = new Date(openingDate).toLocaleDateString(locale === "ar" ? "ar-JO" : "en-US", { timeZone: "UTC" });
  expect(section.textContent).toContain(words().PreSystemJournalDated.replace("{date}", opening));
});

test("sales not above cost shows no journal; the backend's refusal decides", async () => {
  mocks.request.mockRejectedValue(new ConvexError({ code: "PRE_SYSTEM_FIGURES", message: "raw" }));
  renderDialog();
  fill("100", "100", "Before go-live");
  expect(screen.getByRole("region", { name: words().PreSystemPreviewTitle }).textContent).toContain(words().PreSystemPreviewEmpty);
  submit();
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(words().ServerError_PRE_SYSTEM_FIGURES));
});

test("sends integer minor units and the trimmed reason, once, then closes", async () => {
  let finish: (value: unknown) => void = () => undefined;
  mocks.request.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  const onClose = vi.fn();
  renderDialog(onClose);
  // Arabic-Indic digits are accepted, as in the opening entry form.
  fill("12500", "١٠٠٠٠", "  Before go-live  ");
  submit();
  const button = screen.getByRole("button", { name: words().PreSystemSubmit }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  submit();
  expect(mocks.request).toHaveBeenCalledTimes(1);
  expect(mocks.request).toHaveBeenCalledWith({ orgId, salesMinor: 12_500_000, costMinor: 10_000_000, reason: "Before go-live" });
  finish({ recognitionId: "rec-1" });
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(mocks.toast.success).toHaveBeenCalledWith(words().PreSystemRequested);
});

test.each(["en", "ar"] as const)("a ceiling refusal is shown in %s and keeps the dialog open", async (locale) => {
  mocks.locale = locale;
  mocks.request.mockRejectedValue(new ConvexError({ code: "PRE_SYSTEM_CEILING", message: "raw server text" }));
  const onClose = vi.fn();
  renderDialog(onClose);
  expect(screen.getByRole("dialog").getAttribute("dir")).toBe(locale === "ar" ? "rtl" : "ltr");
  fill("12500", "10000", "Before go-live");
  submit();
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(dictionaries[locale].ServerError_PRE_SYSTEM_CEILING));
  expect(screen.queryByText("raw server text")).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
});

test("an uncoded failure shows only the generic refusal", async () => {
  mocks.request.mockRejectedValue(new Error("Server Error Uncaught TypeError at handler"));
  renderDialog();
  fill("12500", "10000", "Before go-live");
  submit();
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(words().ServerError_PRE_SYSTEM_UNAVAILABLE));
  expect(document.body.textContent).not.toContain("TypeError");
});
