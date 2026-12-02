import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConvexError } from "convex/values";
import type { Id } from "@/convex/_generated/dataModel";
import { dictionaries } from "@/lib/i18n/dictionaries";
import { VoidSaleInvoiceReceiptAction } from "./VoidSaleInvoiceReceiptAction";
import type { SaleInvoiceReceiptView } from "./cashBalanceApprovalView";

const state = vi.hoisted(() => ({ locale: "en" as "en" | "ar", voidReceipt: vi.fn() }));
vi.mock("@/components/providers/LanguageProvider", () => ({
  useLanguage: () => ({
    locale: state.locale,
    t: (key: string) => (dictionaries[state.locale] as Record<string, string>)[key] ?? key,
  }),
}));
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: () => { throw new Error("the void action reads nothing itself"); },
    useMutation: (reference: never) => {
      const name = getFunctionName(reference);
      if (name === "collections:voidSaleInvoiceReceipt") return state.voidReceipt;
      throw new Error(`unexpected mutation ${name}`);
    },
  };
});
afterEach(() => {
  cleanup();
  state.locale = "en";
  state.voidReceipt.mockReset();
});

const en = dictionaries.en;
const orgId = "org1" as Id<"organizations">;
const saleId = "sale1" as Id<"sales">;
const collectionPaymentId = "pay1" as Id<"collectionPayments">;
const receipt = (over: Partial<SaleInvoiceReceiptView> = {}): SaleInvoiceReceiptView => ({
  collectionPaymentId, amountMinor: 1_500_250, currency: "JOD", receivedAt: Date.UTC(2026, 11, 2, 9),
  status: "POSTED", voidMode: "MAY_VOID", voidedAsOwnerSelf: false, recordedByName: "Rami Haddad", ...over,
});
const renderAction = (over: Partial<SaleInvoiceReceiptView> = {}, doors = true) =>
  render(<VoidSaleInvoiceReceiptAction orgId={orgId} saleId={saleId} receipt={receipt(over)} saleInvoiceDoorsAvailable={doors} />);

test("switch off: the void action is disabled and points at the doors' reason", () => {
  renderAction({}, false);
  const action = screen.getByRole("button", { name: en.SaleReceiptVoidAction }) as HTMLButtonElement;
  expect(action.disabled).toBe(true);
  const note = screen.getByRole("note");
  expect(note.textContent).toBe(en.SaleInvoiceDoorsUnavailable);
  expect(action.getAttribute("aria-describedby")).toBe(note.id);
});

test("confirmation is an alert dialog that says it cannot be undone and needs a reason", () => {
  renderAction();
  fireEvent.click(screen.getByRole("button", { name: en.SaleReceiptVoidAction }));
  const dialog = screen.getByRole("alertdialog");
  expect(within(dialog).getByText(en.SaleReceiptVoidTitle)).toBeTruthy();
  expect(within(dialog).getByText(en.SaleReceiptVoidWarning)).toBeTruthy();
  expect(within(dialog).getByText("1,500.250 JOD")).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: en.SaleReceiptVoidConfirm }));
  expect(within(dialog).getByRole("alert").textContent).toBe(en.CashBalanceReasonRequired);
  expect(state.voidReceipt).not.toHaveBeenCalled();
});

test("confirming sends the sale, receipt and trimmed reason with a retained key", async () => {
  state.voidReceipt.mockResolvedValue(null);
  renderAction();
  fireEvent.click(screen.getByRole("button", { name: en.SaleReceiptVoidAction }));
  const dialog = screen.getByRole("alertdialog");
  fireEvent.change(within(dialog).getByLabelText(en.SaleReceiptVoidReason), { target: { value: " typed twice " } });
  fireEvent.click(within(dialog).getByRole("button", { name: en.SaleReceiptVoidConfirm }));
  await waitFor(() => expect(state.voidReceipt).toHaveBeenCalledTimes(1));
  const args = state.voidReceipt.mock.calls[0]![0] as Record<string, unknown>;
  expect(args).toMatchObject({ orgId, saleId, collectionPaymentId, reason: "typed twice" });
  expect(String(args.idempotencyKey)).toMatch(/^sale-receipt-void:sale1:pay1:/);
  expect((await screen.findByRole("status")).textContent).toBe(en.SaleReceiptVoided);
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

test("the owner voiding his own receipt is told it will be recorded as such", () => {
  renderAction({ voidMode: "OWNER_SELF" });
  fireEvent.click(screen.getByRole("button", { name: en.SaleReceiptVoidAction }));
  expect(within(screen.getByRole("alertdialog")).getByText(en.SaleReceiptVoidOwnerSelf)).toBeTruthy();
});

test("a cashier's own receipt offers no void and says another finance manager must do it", () => {
  renderAction({ voidMode: "OWN_RECEIPT" });
  expect(screen.queryByRole("button", { name: en.SaleReceiptVoidAction })).toBeNull();
  expect(screen.getByText(en.SaleReceiptVoidOwnRefused)).toBeTruthy();
});

test("a receipt the server says is not voidable offers nothing", () => {
  const { container } = renderAction({ voidMode: "NOT_VOIDABLE" });
  expect(container.textContent).toBe("");
});

test("a voided receipt is labelled when the owner voided his own", () => {
  renderAction({ status: "VOIDED", voidMode: "NOT_VOIDABLE", voidedAsOwnerSelf: true });
  expect(screen.getByText(en.SaleReceiptVoidedByOwner)).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
});

test("a coded refusal shows its translated text inside the dialog", async () => {
  state.voidReceipt.mockRejectedValue(new ConvexError({ code: "RECEIPT_VOID_PERIOD_CLOSED" }));
  renderAction();
  fireEvent.click(screen.getByRole("button", { name: en.SaleReceiptVoidAction }));
  const dialog = screen.getByRole("alertdialog");
  fireEvent.change(within(dialog).getByLabelText(en.SaleReceiptVoidReason), { target: { value: "typed twice" } });
  fireEvent.click(within(dialog).getByRole("button", { name: en.SaleReceiptVoidConfirm }));
  expect((await within(dialog).findByRole("alert")).textContent).toBe(en.ServerError_RECEIPT_VOID_PERIOD_CLOSED);
});

test("Arabic: the warning is Arabic and the amount keeps Western digits", () => {
  state.locale = "ar";
  renderAction();
  fireEvent.click(screen.getByRole("button", { name: dictionaries.ar.SaleReceiptVoidAction }));
  const dialog = screen.getByRole("alertdialog");
  expect(within(dialog).getByText(dictionaries.ar.SaleReceiptVoidWarning)).toBeTruthy();
  expect(within(dialog).getByText("1,500.250 د.أ")).toBeTruthy();
});
