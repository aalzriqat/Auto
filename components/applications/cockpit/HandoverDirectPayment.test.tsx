/**
 * SCRUM-443 — a dealer-borne handover cost is either charged to the employee
 * custody that paid it, or paid directly by the dealership and recorded here.
 *
 * The screen never derives "paid": it renders the server's verdict
 * (`handoverPayment`), offers the direct-payment action only to a caller who
 * may confirm a finance disbursement, and tells everyone else who can.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { salesAr, salesEn } from "@/lib/i18n/domains/sales";
import { commonAr, commonEn } from "@/lib/i18n/domains/common";
import { HandoverCostAttemptError } from "./handoverCosts/HandoverCostAttemptError";
import { HandoverCostsPanel } from "./HandoverCostsPanel";
import type { DirectHandoverPayment, DirectPaymentBankOptions, HandoverCostLine, HandoverCostsData, DealStopped } from "./handoverCosts/types";
import { closingReasonText } from "./DealClosingReadinessList";
import type { Id } from "@/convex/_generated/dataModel";

const dictionary = { ...(commonEn as Record<string, string>), ...(salesEn as Record<string, string>) };
const t = (key: string) => dictionary[key] ?? key;

function line(over: Partial<HandoverCostLine> = {}): HandoverCostLine {
  return {
    _id: "fee1",
    feeType: "LICENSING",
    currency: "JOD",
    actualAmountMinor: 90_000,
    paidBy: "DEALER",
    paidTo: "GOVERNMENT",
    status: "ACTUAL_RECORDED",
    handoverPayment: "UNPAID",
    directPaymentEligible: true,
    ...over,
  };
}

function data(lines: HandoverCostLine[], expected: HandoverCostsData["expected"] = null): HandoverCostsData {
  return {
    lines,
    summary: { lineCount: lines.length, estimatedTotalMinor: 0, actualTotalMinor: 0, linesAwaitingActual: 0, linesAwaitingReconciliation: 0 },
    summaryUnavailable: null,
    expected,
  };
}

/**
 * The policy checklist with one configured fee whose actual is `feeId`. The
 * actual is always 90_000; `expectedAmountMinor` is the configured amount and
 * may differ from it, so a test can tell the two figures apart.
 */
function checklistFor(feeId: string, expectedAmountMinor = 90_000): HandoverCostsData["expected"] {
  return {
    source: "COMPANY_RULE_SNAPSHOT",
    currency: "JOD",
    rows: [{
      templateIndex: 0,
      feeType: "LICENSING",
      description: "Plates",
      expectedAmountMinor,
      expectedAmountReason: null,
      duplicateIdentity: false,
      actual: { feeId, actualAmountMinor: 90_000, currency: "JOD", status: "ACTUAL_RECORDED" },
    }],
    expectedTotalMinor: expectedAmountMinor,
    expectedTotalReason: null,
    actualTotalMinor: 90_000,
    differenceMinor: expectedAmountMinor - 90_000,
    unplannedLineIds: [],
  };
}

const BANK_A = "bankA" as Id<"bankAccounts">;
const BANK_B = "bankB" as Id<"bankAccounts">;
const BANKS: NonNullable<DirectPaymentBankOptions> = {
  banks: [
    { _id: BANK_A, name: "Bank A", currency: "JOD" },
    { _id: BANK_B, name: "Bank B", currency: "JOD" },
  ],
  truncated: false,
};

function renderPanel(lines: HandoverCostLine[], props: PanelProps = {}) {
  const view = render(panelElement(lines, props));
  return {
    ...view,
    update: (nextLines: HandoverCostLine[], nextExpected?: HandoverCostsData["expected"]) =>
      view.rerender(panelElement(nextLines, { ...props, expected: nextExpected ?? props.expected })),
  };
}

type PanelProps = {
  canRecordDirectPayment?: boolean;
  directPaymentBankOptions?: DirectPaymentBankOptions;
  canManage?: boolean;
  expected?: HandoverCostsData["expected"];
  canReconcile?: boolean;
  onReconcile?: (feeId: string, notes: string, expectedActualAmountMinor: number, expectedActualEvidenceRevision: number) => Promise<void>;
  onRecordDirectPayment?: (feeId: string, values: DirectHandoverPayment) => Promise<void>;
  onAbandonDirectPayment?: (feeId: string, intentId: string) => void;
  dealClosed?: boolean;
  dealStopped?: DealStopped;
  postingHoldFeeIds?: ReadonlyArray<string>;
  handoverCostsCheck?: "READY" | "BLOCKED" | "UNAVAILABLE" | "NOT_APPLICABLE";
  custodyLedgerCheck?: "READY" | "BLOCKED" | "UNAVAILABLE" | "NOT_APPLICABLE";
};

function panelElement(lines: HandoverCostLine[], props: PanelProps) {
  return (
    <HandoverCostsPanel
      costs={data(lines, props.expected ?? null)}
      loading={false}
      denomination={{ code: "JOD" }}
      scaleOf={() => 3}
      money={(minor) => `${minor / 1000} JOD`}
      canManage={props.canManage ?? true}
      dealClosed={props.dealClosed ?? false}
      dealStopped={props.dealStopped}
      costSource={{ kind: "PENDING" }}
      t={t}
      onAdd={async () => {}}
      onAbandonAdd={() => {}}
      onRecordActual={async () => {}}
      onVoid={async () => {}}
      canRecordDirectPayment={props.canRecordDirectPayment}
      directPaymentBankOptions={props.directPaymentBankOptions ?? BANKS}
      canReconcile={props.canReconcile}
      onReconcile={props.onReconcile}
      onRecordDirectPayment={props.onRecordDirectPayment}
      onAbandonDirectPayment={props.onAbandonDirectPayment}
      postingHoldFeeIds={props.postingHoldFeeIds}
      handoverCostsCheck={props.handoverCostsCheck}
      custodyLedgerCheck={props.custodyLedgerCheck}
    />
  );
}

function panelWith(
  lines: HandoverCostLine[],
  onRecord: (feeId: string, values: DirectHandoverPayment) => Promise<void>
) {
  return (
    <HandoverCostsPanel
      costs={data(lines)}
      loading={false}
      denomination={{ code: "JOD" }}
      scaleOf={() => 3}
      money={(minor) => `${minor / 1000} JOD`}
      canManage={true}
      dealClosed={false}
      costSource={{ kind: "PENDING" }}
      t={t}
      onAdd={async () => {}}
      onAbandonAdd={() => {}}
      onRecordActual={async () => {}}
      onVoid={async () => {}}
      canRecordDirectPayment={true}
      directPaymentBankOptions={BANKS}
      onRecordDirectPayment={onRecord}
    />
  );
}

afterEach(cleanup);

describe("the direct-payment action", () => {
  test("a caller who may confirm disbursements records the payment with a required method", async () => {
    const onRecord = vi.fn(async () => {});
    renderPanel([line()], { canRecordDirectPayment: true, onRecordDirectPayment: onRecord });

    expect(screen.getByTestId("deal-handover-payment-fee1").getAttribute("data-state")).toBe("UNPAID");
    fireEvent.click(screen.getByRole("button", { name: salesEn.RecordDirectPayment }));

    // No default method: it decides which account the money left.
    const save = screen.getByRole("button", { name: salesEn.SaveDirectPayment });
    expect(save).toHaveProperty("disabled", true);

    fireEvent.change(screen.getByLabelText(salesEn.DirectPaymentMethodLabel), { target: { value: "BANK_TRANSFER" } });
    fireEvent.change(screen.getByLabelText(salesEn.ReceiptReferenceLabel), { target: { value: "TRX-9" } });
    fireEvent.change(screen.getByLabelText(commonEn.DirectPaymentBankLabel), { target: { value: BANK_A } });
    expect(save).toHaveProperty("disabled", false);
    fireEvent.click(save);

    await waitFor(() => expect(onRecord).toHaveBeenCalledTimes(1));
    const [feeId, values] = onRecord.mock.calls[0] as unknown as [string, DirectHandoverPayment];
    expect(feeId).toBe("fee1");
    expect(values.method).toBe("BANK_TRANSFER");
    expect(values.bankAccountId).toBe(BANK_A);
    expect(values.reference).toBe("TRX-9");
    // The amount SENT is the amount on the screen: the line's rendered actual.
    expect(values.expectedAmountMinor).toBe(90_000);
    expect(values.intentId).toEqual(expect.any(String));
    expect(Number.isFinite(values.paidAt)).toBe(true);
    // Closed on success.
    await waitFor(() => expect(screen.queryByTestId("direct-payment-fee1-form")).toBeNull());
  });

  // Opus L3: an open direct-payment form is an active money command. The
  // panel says so with data-active-task, and only while the form is open, so a
  // live-stage change cannot fold it behind a closed record.
  test("an open direct-payment form marks the panel as an active task, and only while it is open", () => {
    renderPanel([line()], { canRecordDirectPayment: true, onRecordDirectPayment: async () => {} });
    const panel = () => screen.getByTestId("deal-handover-costs");
    expect(panel().hasAttribute("data-active-task")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: salesEn.RecordDirectPayment }));
    expect(screen.getByTestId("direct-payment-fee1-form")).toBeTruthy();
    expect(panel().hasAttribute("data-active-task")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /^Cancel$/ }));
    expect(screen.queryByTestId("direct-payment-fee1-form")).toBeNull();
    expect(panel().hasAttribute("data-active-task")).toBe(false);
  });

  test("every method offered is one the server accepts, each labelled", () => {
    renderPanel([line()], { canRecordDirectPayment: true, onRecordDirectPayment: async () => {} });
    fireEvent.click(screen.getByRole("button", { name: salesEn.RecordDirectPayment }));
    const select = screen.getByLabelText(salesEn.DirectPaymentMethodLabel) as HTMLSelectElement;
    const offered = Array.from(select.options).map((option) => option.value).filter(Boolean).sort();
    expect(offered).toEqual(["BANK_TRANSFER", "CARD", "CASH", "CHEQUE"]);
    expect(Array.from(select.options).map((o) => o.textContent)).toContain(commonEn.PaymentMethod_BANK_TRANSFER);
  });

  test("a lost response freezes the fields and the retry replays the SAME identity", async () => {
    const onRecord = vi
      .fn<(feeId: string, values: DirectHandoverPayment) => Promise<void>>()
      .mockRejectedValueOnce(new HandoverCostAttemptError("network dropped", "UNKNOWN"))
      .mockResolvedValueOnce(undefined);
    const onAbandon = vi.fn();
    renderPanel([line()], { canRecordDirectPayment: true, onRecordDirectPayment: onRecord, onAbandonDirectPayment: onAbandon });
    fireEvent.click(screen.getByRole("button", { name: salesEn.RecordDirectPayment }));
    fireEvent.change(screen.getByLabelText(salesEn.DirectPaymentMethodLabel), { target: { value: "CASH" } });
    fireEvent.click(screen.getByRole("button", { name: salesEn.SaveDirectPayment }));

    await screen.findByText("network dropped");
    expect(screen.getByLabelText(salesEn.DirectPaymentMethodLabel)).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByRole("button", { name: salesEn.RetryHandoverCost }));

    await waitFor(() => expect(onRecord).toHaveBeenCalledTimes(2));
    expect(onRecord.mock.calls[1][1]).toEqual(onRecord.mock.calls[0][1]);
    expect(onAbandon).not.toHaveBeenCalled();
  });

  test("a refusal is the server's answer: nothing committed, the next attempt is a new identity", async () => {
    const onRecord = vi
      .fn<(feeId: string, values: DirectHandoverPayment) => Promise<void>>()
      .mockRejectedValueOnce(new HandoverCostAttemptError("Choose another period.", "REFUSED"))
      .mockResolvedValueOnce(undefined);
    renderPanel([line()], { canRecordDirectPayment: true, onRecordDirectPayment: onRecord });
    fireEvent.click(screen.getByRole("button", { name: salesEn.RecordDirectPayment }));
    fireEvent.change(screen.getByLabelText(salesEn.DirectPaymentMethodLabel), { target: { value: "CARD" } });
    fireEvent.change(screen.getByLabelText(commonEn.DirectPaymentBankLabel), { target: { value: BANK_A } });
    fireEvent.click(screen.getByRole("button", { name: salesEn.SaveDirectPayment }));
    await screen.findByText("Choose another period.");
    // Still editable.
    expect(screen.getByLabelText(salesEn.DirectPaymentMethodLabel)).toHaveProperty("disabled", false);
    fireEvent.click(screen.getByRole("button", { name: salesEn.SaveDirectPayment }));
    await waitFor(() => expect(onRecord).toHaveBeenCalledTimes(2));
    expect(onRecord.mock.calls[1][1].intentId).not.toBe(onRecord.mock.calls[0][1].intentId);
  });
});

describe("SCRUM-54: a bank-method direct payment names the physical bank it left", () => {
  const open = () => fireEvent.click(screen.getByRole("button", { name: salesEn.RecordDirectPayment }));
  const pick = (method: string) =>
    fireEvent.change(screen.getByLabelText(salesEn.DirectPaymentMethodLabel), { target: { value: method } });
  const bankPicker = () => screen.queryByLabelText(commonEn.DirectPaymentBankLabel);

  test.each(["BANK_TRANSFER", "CARD", "CHEQUE"])("%s: Save without a bank is refused and nothing is sent", async (method) => {
    const onRecord = vi.fn(async () => {});
    renderPanel([line()], { canRecordDirectPayment: true, onRecordDirectPayment: onRecord });
    open();
    pick(method);
    fireEvent.click(screen.getByRole("button", { name: salesEn.SaveDirectPayment }));
    await screen.findByText(commonEn.DirectPaymentBankRequired);
    expect(onRecord).not.toHaveBeenCalled();
  });

  test("the picker offers exactly the banks it was given, and the chosen one is what is sent", async () => {
    const onRecord = vi.fn(async () => {});
    renderPanel([line()], { canRecordDirectPayment: true, onRecordDirectPayment: onRecord });
    open();
    pick("CHEQUE");
    const select = bankPicker() as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.value).filter(Boolean)).toEqual([BANK_A, BANK_B]);
    fireEvent.change(select, { target: { value: BANK_B } });
    fireEvent.click(screen.getByRole("button", { name: salesEn.SaveDirectPayment }));
    await waitFor(() => expect(onRecord).toHaveBeenCalledTimes(1));
    expect((onRecord.mock.calls[0] as unknown as [string, DirectHandoverPayment])[1].bankAccountId).toBe(BANK_B);
  });

  test("switching bank methods requires a fresh bank choice and choosing one clears the error", async () => {
    const onRecord = vi.fn(async () => {});
    renderPanel([line()], { canRecordDirectPayment: true, onRecordDirectPayment: onRecord });
    open();
    pick("BANK_TRANSFER");
    fireEvent.click(screen.getByRole("button", { name: salesEn.SaveDirectPayment }));
    await screen.findByText(commonEn.DirectPaymentBankRequired);
    fireEvent.change(bankPicker() as HTMLSelectElement, { target: { value: BANK_A } });
    expect(screen.queryByText(commonEn.DirectPaymentBankRequired)).toBeNull();
    pick("CARD");
    expect(bankPicker()).toHaveProperty("value", "");
    fireEvent.click(screen.getByRole("button", { name: salesEn.SaveDirectPayment }));
    await screen.findByText(commonEn.DirectPaymentBankRequired);
    expect(onRecord).not.toHaveBeenCalled();
  });

  test("cash shows no picker and sends no bank, even after a bank was picked for another method", async () => {
    const onRecord = vi.fn(async () => {});
    renderPanel([line()], { canRecordDirectPayment: true, onRecordDirectPayment: onRecord });
    open();
    pick("BANK_TRANSFER");
    fireEvent.change(bankPicker() as HTMLSelectElement, { target: { value: BANK_A } });
    pick("CASH");
    expect(bankPicker()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: salesEn.SaveDirectPayment }));
    await waitFor(() => expect(onRecord).toHaveBeenCalledTimes(1));
    expect((onRecord.mock.calls[0] as unknown as [string, DirectHandoverPayment])[1]).not.toHaveProperty("bankAccountId");
  });

  test("an organisation with no eligible bank is told so and cannot save a bank method", async () => {
    const onRecord = vi.fn(async () => {});
    renderPanel([line()], {
      canRecordDirectPayment: true,
      onRecordDirectPayment: onRecord,
      directPaymentBankOptions: { banks: [], truncated: false },
    });
    open();
    pick("BANK_TRANSFER");
    expect(screen.getByText(commonEn.DirectPaymentNoBank)).toBeTruthy();
    expect(bankPicker()).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByRole("button", { name: salesEn.SaveDirectPayment }));
    // The refusal is visible before the absence of a call means anything.
    await screen.findByText(commonEn.DirectPaymentBankRequired);
    expect(onRecord).not.toHaveBeenCalled();
  });

  test("a lost response freezes the bank and the retry replays the SAME bank and identity", async () => {
    const onRecord = vi
      .fn<(feeId: string, values: DirectHandoverPayment) => Promise<void>>()
      .mockRejectedValueOnce(new HandoverCostAttemptError("network dropped", "UNKNOWN"))
      .mockResolvedValueOnce(undefined);
    renderPanel([line()], { canRecordDirectPayment: true, onRecordDirectPayment: onRecord });
    open();
    pick("BANK_TRANSFER");
    fireEvent.change(bankPicker() as HTMLSelectElement, { target: { value: BANK_A } });
    fireEvent.click(screen.getByRole("button", { name: salesEn.SaveDirectPayment }));
    await screen.findByText("network dropped");
    // Frozen: the operator cannot swap the bank under an attempt that may have committed.
    expect(bankPicker()).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByRole("button", { name: salesEn.RetryHandoverCost }));
    await waitFor(() => expect(onRecord).toHaveBeenCalledTimes(2));
    expect(onRecord.mock.calls[1][1].bankAccountId).toBe(BANK_A);
    expect(onRecord.mock.calls[1][1]).toEqual(onRecord.mock.calls[0][1]);
  });

  test("the bank copy exists in both languages", () => {
    for (const key of ["DirectPaymentBankLabel", "DirectPaymentBankChoose", "DirectPaymentBankRequired", "DirectPaymentNoBank", "DirectPaymentTooManyBanks"] as const) {
      expect(commonEn[key]).toBeTruthy();
      expect(commonAr[key]).toMatch(/[؀-ۿ]/);
    }
  });
});

describe("the amount sent is the amount the approver saw", () => {
  test("a line rendered at another figure sends THAT figure, in minor units", async () => {
    const onRecord = vi.fn(async () => {});
    renderPanel([line({ actualAmountMinor: 123_456 })], { canRecordDirectPayment: true, onRecordDirectPayment: onRecord });
    fireEvent.click(screen.getByRole("button", { name: salesEn.RecordDirectPayment }));
    expect(screen.getByTestId("direct-payment-fee1-form").textContent).toContain("123.456");
    fireEvent.change(screen.getByLabelText(salesEn.DirectPaymentMethodLabel), { target: { value: "CASH" } });
    fireEvent.click(screen.getByRole("button", { name: salesEn.SaveDirectPayment }));
    await waitFor(() => expect(onRecord).toHaveBeenCalledTimes(1));
    const [, values] = onRecord.mock.calls[0] as unknown as [string, DirectHandoverPayment];
    expect(values.expectedAmountMinor).toBe(123_456);
  });

  test("an edit while the form is open is NOT adopted: Save still sends the pinned figure, and a notice offers an explicit re-pin", async () => {
    const onRecord = vi.fn(async () => {});
    const view = renderPanel([line({ actualAmountMinor: 50_000 })], { canRecordDirectPayment: true, onRecordDirectPayment: onRecord });
    fireEvent.click(screen.getByRole("button", { name: salesEn.RecordDirectPayment }));
    expect(screen.getByTestId("direct-payment-fee1-pinned").textContent).toContain("50");
    // Somebody else edits the cost while this form is open (no server refusal yet).
    view.rerender(panelWith([line({ actualAmountMinor: 65_000 })], onRecord));
    expect(screen.getByTestId("direct-payment-fee1-changed").textContent).toContain("65");
    // The header still shows what is being approved.
    expect(screen.getByTestId("direct-payment-fee1-pinned").textContent).toContain("50");
    fireEvent.change(screen.getByLabelText(salesEn.DirectPaymentMethodLabel), { target: { value: "CASH" } });
    fireEvent.click(screen.getByRole("button", { name: salesEn.SaveDirectPayment }));
    await waitFor(() => expect(onRecord).toHaveBeenCalledTimes(1));
    expect((onRecord.mock.calls[0] as unknown as [string, DirectHandoverPayment])[1].expectedAmountMinor).toBe(50_000);
  });

  test("after a refusal the next attempt still sends the pinned figure until the operator re-pins explicitly", async () => {
    const onRecord = vi
      .fn<(feeId: string, values: DirectHandoverPayment) => Promise<void>>()
      .mockRejectedValueOnce(new HandoverCostAttemptError("The amount of this cost changed to 65 JOD.", "REFUSED"))
      .mockRejectedValueOnce(new HandoverCostAttemptError("The amount of this cost changed to 65 JOD.", "REFUSED"))
      .mockResolvedValueOnce(undefined);
    const view = renderPanel([line({ actualAmountMinor: 50_000 })], { canRecordDirectPayment: true, onRecordDirectPayment: onRecord });
    fireEvent.click(screen.getByRole("button", { name: salesEn.RecordDirectPayment }));
    fireEvent.change(screen.getByLabelText(salesEn.DirectPaymentMethodLabel), { target: { value: "CARD" } });
    fireEvent.change(screen.getByLabelText(commonEn.DirectPaymentBankLabel), { target: { value: BANK_A } });
    fireEvent.click(screen.getByRole("button", { name: salesEn.SaveDirectPayment }));
    await screen.findByText("The amount of this cost changed to 65 JOD.");
    // The live query delivers the edited line; the form shows it and pays THAT.
    view.rerender(panelWith([line({ actualAmountMinor: 65_000 })], onRecord));
    fireEvent.click(screen.getByRole("button", { name: salesEn.SaveDirectPayment }));
    await waitFor(() => expect(onRecord).toHaveBeenCalledTimes(2));
    expect(onRecord.mock.calls[1][1].expectedAmountMinor).toBe(50_000);
    // Explicit re-approval: the operator reviews the new figure and pins it.
    fireEvent.click(screen.getByTestId("direct-payment-fee1-repin"));
    expect(screen.getByTestId("direct-payment-fee1-pinned").textContent).toContain("65");
    expect(screen.queryByTestId("direct-payment-fee1-changed")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: salesEn.SaveDirectPayment }));
    await waitFor(() => expect(onRecord).toHaveBeenCalledTimes(3));
    expect(onRecord.mock.calls[2][1].expectedAmountMinor).toBe(65_000);
  });
});

describe("a queued payment is never shown as paid", () => {
  const paid = (over: Partial<HandoverCostLine> = {}) =>
    line({
      handoverPayment: "PAID_DIRECT",
      directPaymentEligible: false,
      directPayment: { method: "CHEQUE", amountMinor: 90_000, paidAt: Date.UTC(2026, 8, 20), reference: "CHQ-1" },
      ...over,
    });

  test("a payment the closing check names as waiting on the ledger shows the neutral queued state, not the green paid badge", () => {
    renderPanel([paid()], { postingHoldFeeIds: ["fee1"] });
    const row = screen.getByTestId("deal-handover-payment-fee1");
    expect(row.getAttribute("data-state")).toBe("PAID_DIRECT_QUEUED");
    expect(row.textContent).toContain(salesEn.HandoverPaymentQueued);
    expect(row.textContent).toContain(salesEn.HandoverPaymentQueuedNote);
    expect(row.textContent).not.toContain(salesEn.HandoverPaymentPaidDirect);
    // The details of what was recorded stay visible.
    expect(row.textContent).toContain("CHQ-1");
  });

  test("the same payment, on the books, is the paid badge", () => {
    renderPanel([paid()], { postingHoldFeeIds: [], handoverCostsCheck: "READY" });
    const row = screen.getByTestId("deal-handover-payment-fee1");
    expect(row.getAttribute("data-state")).toBe("PAID_DIRECT");
    expect(row.textContent).toContain(salesEn.HandoverPaymentPaidDirect);
    expect(row.textContent).not.toContain(salesEn.HandoverPaymentQueued);
  });

  test("only the named line is held: another paid line stays paid", () => {
    renderPanel([paid({ _id: "held" }), paid({ _id: "clear" })], { postingHoldFeeIds: ["held"], handoverCostsCheck: "BLOCKED" });
    expect(screen.getByTestId("deal-handover-payment-held").getAttribute("data-state")).toBe("PAID_DIRECT_QUEUED");
    // Not named by the blocked check and the check is not READY: recorded, not confirmed.
    expect(screen.getByTestId("deal-handover-payment-clear").getAttribute("data-state")).toBe("PAID_DIRECT_UNCONFIRMED");
  });

  test("mixed: A queued on the ledger while B is unpaid — A is neutral, never green; B keeps its unpaid row", () => {
    // Row refusals short-circuit the ledger proof, so the check names only B.
    renderPanel([paid({ _id: "a" }), line({ _id: "b" })], {
      canRecordDirectPayment: true, onRecordDirectPayment: async () => {}, handoverCostsCheck: "BLOCKED", postingHoldFeeIds: ["b"],
    });
    const a = screen.getByTestId("deal-handover-payment-a");
    expect(a.getAttribute("data-state")).toBe("PAID_DIRECT_UNCONFIRMED");
    expect(a.textContent).toContain(salesEn.HandoverPaymentRecordedUnconfirmed);
    expect(a.textContent).not.toContain(salesEn.HandoverPaymentPaidDirect);
    expect(screen.getByTestId("deal-handover-payment-b").getAttribute("data-state")).toBe("UNPAID");
  });

  test("B voided: the proof now runs and names A, so A is amber; once A posts and nothing blocks, A is green", () => {
    const view = renderPanel([paid({ _id: "a" })], { handoverCostsCheck: "BLOCKED", postingHoldFeeIds: ["a"] });
    expect(screen.getByTestId("deal-handover-payment-a").getAttribute("data-state")).toBe("PAID_DIRECT_QUEUED");
    view.rerender(
      <HandoverCostsPanel
        costs={data([paid({ _id: "a" })])}
        loading={false}
        denomination={{ code: "JOD" }}
        scaleOf={() => 3}
        money={(minor) => `${minor / 1000} JOD`}
        canManage={true}
        dealClosed={false}
        costSource={{ kind: "PENDING" }}
        t={t}
        onAdd={async () => {}}
        onAbandonAdd={() => {}}
        onRecordActual={async () => {}}
        onVoid={async () => {}}
        handoverCostsCheck="READY"
        postingHoldFeeIds={[]}
      />
    );
    expect(screen.getByTestId("deal-handover-payment-a").getAttribute("data-state")).toBe("PAID_DIRECT");
  });

  test.each([["UNAVAILABLE" as const], [undefined]])("readiness %s (unavailable / still loading): neutral, never green", (check) => {
    renderPanel([paid()], { handoverCostsCheck: check });
    const row = screen.getByTestId("deal-handover-payment-fee1");
    expect(row.getAttribute("data-state")).toBe("PAID_DIRECT_UNCONFIRMED");
    expect(row.textContent).toContain(salesEn.HandoverPaymentRecordedUnconfirmed);
  });

  test("a zero line whose earlier payment is still on the books says its reversal is waiting; a plain zero line shows nothing", () => {
    renderPanel(
      [
        line({ _id: "zp", actualAmountMinor: 0, handoverPayment: "ZERO_ACTUAL", directPaymentEligible: false }),
        line({ _id: "z", actualAmountMinor: 0, handoverPayment: "ZERO_ACTUAL", directPaymentEligible: false }),
      ],
      { postingHoldFeeIds: ["zp"] }
    );
    expect(screen.getByTestId("deal-handover-payment-zp").textContent).toBe(salesEn.HandoverPaymentReversalPending);
    expect(screen.queryByTestId("deal-handover-payment-z")).toBeNull();
  });

  test("a line the check names for having NO payment keeps its own unpaid row", () => {
    renderPanel([line()], { canRecordDirectPayment: true, onRecordDirectPayment: async () => {}, postingHoldFeeIds: ["fee1"] });
    expect(screen.getByTestId("deal-handover-payment-fee1").getAttribute("data-state")).toBe("UNPAID");
  });

  test("the record-a-payment note never claims the payment posts now, in either language", () => {
    for (const note of [salesEn.DirectPaymentNote, salesAr.DirectPaymentNote]) {
      expect(note).not.toMatch(/posts to the books now|الآن/);
    }
    renderPanel([line()], { canRecordDirectPayment: true, onRecordDirectPayment: async () => {} });
    fireEvent.click(screen.getByRole("button", { name: salesEn.RecordDirectPayment }));
    expect(screen.getByTestId("direct-payment-fee1-form").textContent).toContain(salesEn.DirectPaymentNote);
    expect(salesEn.DirectPaymentNote).toMatch(/no accounting period is open/i);
  });

  test("the queued and reversal copy exists in both languages", () => {
    for (const key of [
      "HandoverPaymentQueued",
      "HandoverPaymentQueuedNote",
      "HandoverPaymentReversalPending",
      "HandoverPaymentRecordedUnconfirmed",
      "DirectPaymentAmountChanged",
      "DirectPaymentUseNewAmount",
    ] as const) {
      expect(salesEn[key]).toBeTruthy();
      expect(salesAr[key]).toMatch(/[؀-ۿ]/);
    }
  });
});

describe("a CLOSED or CANCELLED deal shows a settled or an honestly-recorded payment (SCRUM-443 v5)", () => {
  const paid = () =>
    line({
      handoverPayment: "PAID_DIRECT",
      directPaymentEligible: false,
      directPayment: { method: "CHEQUE", amountMinor: 90_000, paidAt: Date.UTC(2026, 8, 20), reference: "CHQ-1" },
    });

  test("CLOSED: the settled 'Paid by the dealership' state, whatever a later read of readiness says", () => {
    for (const check of [undefined, "READY", "BLOCKED", "UNAVAILABLE", "NOT_APPLICABLE"] as const) {
      const view = renderPanel([paid()], { dealClosed: true, handoverCostsCheck: check });
      const row = screen.getByTestId("deal-handover-payment-fee1");
      expect(row.getAttribute("data-state")).toBe("PAID_DIRECT");
      expect(row.textContent).toContain(salesEn.HandoverPaymentPaidDirect);
      expect(row.textContent).not.toContain(salesEn.HandoverPaymentRecordedUnconfirmed);
      view.unmount();
    }
  });

  test("CLOSED: even a line the check names is settled (a closed deal was proven on the books to close), with no queued note", () => {
    renderPanel([paid()], { dealClosed: true, postingHoldFeeIds: ["fee1"], handoverCostsCheck: "BLOCKED" });
    const row = screen.getByTestId("deal-handover-payment-fee1");
    expect(row.getAttribute("data-state")).toBe("PAID_DIRECT");
    expect(row.textContent).not.toContain(salesEn.HandoverPaymentQueuedNote);
  });

  test("CANCELLED: an honest 'Recorded - deal cancelled' state, no green, never 'Paid', in either language", () => {
    for (const check of [undefined, "READY", "BLOCKED"] as const) {
      const view = renderPanel([paid()], { dealClosed: true, dealStopped: "CANCELLED", handoverCostsCheck: check, postingHoldFeeIds: check === "BLOCKED" ? ["fee1"] : [] });
      const row = screen.getByTestId("deal-handover-payment-fee1");
      expect(row.getAttribute("data-state")).toBe("PAID_DIRECT_CANCELLED");
      expect(row.textContent).toContain(salesEn.HandoverPaymentRecordedCancelled);
      expect(row.textContent).not.toContain(salesEn.HandoverPaymentPaidDirect);
      expect(row.textContent).not.toContain(salesEn.HandoverPaymentQueuedNote);
      expect(row.querySelector("[class*='emerald']")).toBeNull();
      // What was recorded stays visible.
      expect(row.textContent).toContain("CHQ-1");
      view.unmount();
    }
    expect(salesEn.HandoverPaymentRecordedCancelled).toMatch(/cancelled/i);
    expect(salesAr.HandoverPaymentRecordedCancelled.length).toBeGreaterThan(0);
  });

  test("an OPEN deal keeps the ledger-proof rules: green only when the check is READY", () => {
    renderPanel([paid()], { dealClosed: false, handoverCostsCheck: "READY" });
    expect(screen.getByTestId("deal-handover-payment-fee1").getAttribute("data-state")).toBe("PAID_DIRECT");
    cleanup();
    renderPanel([paid()], { dealClosed: false, handoverCostsCheck: "BLOCKED" });
    expect(screen.getByTestId("deal-handover-payment-fee1").getAttribute("data-state")).toBe("PAID_DIRECT_UNCONFIRMED");
  });
});

describe("the reconcile action follows the permission the server checks (SCRUM-446)", () => {
  const reconcileName = salesEn.ReconcileDealFee;

  test("without confirm:finance_disbursement there is no Reconcile button, and the hint says who can", () => {
    renderPanel([line()], { canReconcile: false, onReconcile: async () => {} });
    expect(screen.queryByRole("button", { name: reconcileName })).toBeNull();
    expect(screen.getByTestId("deal-handover-reconcile-fee1-waiting").textContent).toBe(salesEn.ReconcileNeedsAccountant);
    expect(salesAr.ReconcileNeedsAccountant.length).toBeGreaterThan(0);
  });

  test("with the permission the Reconcile button is offered and no hint shows", () => {
    renderPanel([line()], { canReconcile: true, onReconcile: async () => {} });
    expect(screen.getByRole("button", { name: reconcileName })).toBeTruthy();
    expect(screen.queryByTestId("deal-handover-reconcile-fee1-waiting")).toBeNull();
  });

  // The accountant tier holds confirm:finance_disbursement but not
  // create:finance_application, so `canManage` is false for it. The hint above
  // sends the dealer to exactly that tier, so it must be able to act here.
  describe.each([
    ["an additional line", undefined],
    // Configured amount 80_000 differs from the recorded actual 90_000: the
    // pin must be the actual the accountant checked, never the policy figure.
    ["a configured checklist row", checklistFor("fee1", 80_000)],
  ])("on %s", (_where, expected) => {
    test("a reconciler who may not edit costs is still offered Reconcile, and it submits", async () => {
      const onReconcile = vi.fn<NonNullable<PanelProps["onReconcile"]>>(async () => {});
      renderPanel([line({ actualEvidenceRevision: 2 })], { canManage: false, canReconcile: true, onReconcile, expected });
      expect(screen.queryByTestId("deal-handover-reconcile-fee1-waiting")).toBeNull();
      expect(screen.queryByRole("button", { name: salesEn.RecordActualCost })).toBeNull();
      expect(screen.queryByRole("button", { name: salesEn.RemoveHandoverCost })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: reconcileName }));
      fireEvent.change(screen.getByRole("textbox"), { target: { value: "Receipt checked" } });
      fireEvent.submit(screen.getByRole("textbox").closest("form") as HTMLFormElement);
      // The pin is the amount AND the evidence revision the checker was looking at.
      await waitFor(() => expect(onReconcile).toHaveBeenCalledWith("fee1", "Receipt checked", 90_000, 2));
    });

    test("a same-amount re-record while the form is open blocks the stale check, and a freshly opened form pins the new evidence", async () => {
      const onReconcile = vi.fn<NonNullable<PanelProps["onReconcile"]>>(async () => {});
      const view = renderPanel([line({ actualEvidenceRevision: 1 })], { canManage: false, canReconcile: true, onReconcile, expected });
      fireEvent.click(screen.getByRole("button", { name: reconcileName }));
      fireEvent.change(screen.getByRole("textbox"), { target: { value: "Receipt 12 checked" } });

      // Same amount (90_000), replaced receipt/attachments: only the revision moves.
      view.update([line({ actualEvidenceRevision: 2, receiptReference: "REC-2" })]);

      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain(salesEn.ReconcileEvidenceChanged);
      const confirm = screen.getByRole("button", { name: salesEn.ConfirmReconcile }) as HTMLButtonElement;
      expect(confirm.disabled).toBe(true);
      fireEvent.submit(screen.getByRole("textbox").closest("form") as HTMLFormElement);
      expect(onReconcile).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole("button", { name: t("Cancel") }));
      fireEvent.click(screen.getByRole("button", { name: reconcileName }));
      fireEvent.change(screen.getByRole("textbox"), { target: { value: "Receipt REC-2 checked" } });
      fireEvent.submit(screen.getByRole("textbox").closest("form") as HTMLFormElement);
      await waitFor(() => expect(onReconcile).toHaveBeenCalledWith("fee1", "Receipt REC-2 checked", 90_000, 2));
    });

    test("once the deal is closed nobody is offered Reconcile", () => {
      renderPanel([line()], { canManage: false, canReconcile: true, onReconcile: async () => {}, expected, dealClosed: true });
      expect(screen.queryByRole("button", { name: reconcileName })).toBeNull();
    });

    test("a viewer with neither permission sees no action and no hand-off hint", () => {
      renderPanel([line()], { canManage: false, canReconcile: false, onReconcile: async () => {}, expected });
      expect(screen.queryByRole("button", { name: reconcileName })).toBeNull();
      expect(screen.queryByTestId("deal-handover-reconcile-fee1-waiting")).toBeNull();
    });
  });
});

describe("who is offered the action, and what everyone else is told", () => {
  test("a caller without disbursement authority is told who can, and sees no button", () => {
    renderPanel([line()], { canRecordDirectPayment: false, onRecordDirectPayment: async () => {} });
    expect(screen.queryByRole("button", { name: salesEn.RecordDirectPayment })).toBeNull();
    expect(screen.getByTestId("deal-handover-payment-fee1-waiting").textContent).toBe(salesEn.DirectPaymentWaiting);
  });

  test("an employee-paid line points at custody, never at a direct payment", () => {
    renderPanel([line({ paidBy: "EMPLOYEE", directPaymentEligible: false })], {
      canRecordDirectPayment: true,
      onRecordDirectPayment: async () => {},
    });
    expect(screen.queryByRole("button", { name: salesEn.RecordDirectPayment })).toBeNull();
    expect(screen.getByTestId("deal-handover-payment-fee1-custody").textContent).toBe(salesEn.HandoverPaymentNeedsCustody);
  });

  test("a line in another currency than the deal is not offered a payment", () => {
    renderPanel([line({ currency: "USD" })], { canRecordDirectPayment: true, onRecordDirectPayment: async () => {} });
    expect(screen.queryByRole("button", { name: salesEn.RecordDirectPayment })).toBeNull();
  });

  test("a stopped deal offers nothing to record, even for a line the payload still calls eligible (T6)", () => {
    renderPanel([line()], { canRecordDirectPayment: true, onRecordDirectPayment: async () => {}, dealStopped: "CANCELLED" });
    expect(screen.queryByRole("button", { name: salesEn.RecordDirectPayment })).toBeNull();
  });

  test("a REJECTED deal with a stale directPaymentEligible=true offers no pay button (Sol MEDIUM)", () => {
    renderPanel([line({ directPaymentEligible: true })], { canRecordDirectPayment: true, onRecordDirectPayment: async () => {}, dealStopped: "REJECTED" });
    expect(screen.queryByRole("button", { name: salesEn.RecordDirectPayment })).toBeNull();
    expect(screen.queryByTestId("deal-handover-payment-fee1-waiting")).toBeNull();
  });

  test("a rejected deal is served directPaymentEligible=false and offers nothing to record (T6)", () => {
    renderPanel([line({ directPaymentEligible: false })], { canRecordDirectPayment: true, onRecordDirectPayment: async () => {} });
    expect(screen.queryByRole("button", { name: salesEn.RecordDirectPayment })).toBeNull();
  });

  test("a form left open on a line that became paid is closed, and does not reappear when the payment is reversed", () => {
    const onRecord = async () => {};
    const { rerender } = render(panelWith([line()], onRecord));
    fireEvent.click(screen.getByRole("button", { name: salesEn.RecordDirectPayment }));
    expect(screen.getByTestId("direct-payment-fee1-form")).toBeTruthy();
    // The attempt actually committed: the line is now paid, not payable.
    rerender(panelWith([line({ handoverPayment: "PAID_DIRECT", directPaymentEligible: false })], onRecord));
    expect(screen.queryByTestId("direct-payment-fee1-form")).toBeNull();
    // Later reversed: payable again, but the stale open form must not come back.
    rerender(panelWith([line()], onRecord));
    expect(screen.queryByTestId("direct-payment-fee1-form")).toBeNull();
    expect(screen.getByRole("button", { name: salesEn.RecordDirectPayment })).toBeTruthy();
  });

  test("a closed deal offers nothing to record", () => {
    renderPanel([line()], { canRecordDirectPayment: true, onRecordDirectPayment: async () => {}, dealClosed: true });
    expect(screen.queryByRole("button", { name: salesEn.RecordDirectPayment })).toBeNull();
  });
});

describe("each state of the server's verdict is shown as it is", () => {
  test("paid from custody and paid directly are marked, with no action", () => {
    renderPanel(
      [
        line({ _id: "a", handoverPayment: "PAID_CUSTODY" }),
        line({
          _id: "b",
          handoverPayment: "PAID_DIRECT",
          directPayment: { method: "CHEQUE", amountMinor: 90_000, paidAt: Date.UTC(2026, 8, 20), reference: "CHQ-1" },
        }),
      ],
      { canRecordDirectPayment: true, onRecordDirectPayment: async () => {}, handoverCostsCheck: "READY", custodyLedgerCheck: "READY" }
    );
    expect(screen.getByTestId("deal-handover-payment-a").textContent).toBe(salesEn.HandoverPaymentPaidCustody);
    const direct = screen.getByTestId("deal-handover-payment-b").textContent ?? "";
    expect(direct).toContain(salesEn.HandoverPaymentPaidDirect);
    expect(direct).toContain(commonEn.PaymentMethod_CHEQUE);
    expect(direct).toContain("2026-09-20");
    expect(direct).toContain("CHQ-1");
    expect(screen.queryByRole("button", { name: salesEn.RecordDirectPayment })).toBeNull();
  });

  test("a line with no actual is told to record its amount first; a zero actual shows no payment row", () => {
    renderPanel(
      [
        line({ _id: "n", actualAmountMinor: undefined, handoverPayment: "NO_ACTUAL", directPaymentEligible: false }),
        line({ _id: "z", actualAmountMinor: 0, handoverPayment: "ZERO_ACTUAL", directPaymentEligible: false }),
      ],
      { canRecordDirectPayment: true, onRecordDirectPayment: async () => {} }
    );
    expect(screen.getByTestId("deal-handover-payment-n").textContent).toBe(salesEn.HandoverPaymentNoActual);
    expect(screen.queryByTestId("deal-handover-payment-z")).toBeNull();
  });

  test.each(["UNSUPPORTED_TREATMENT", "DEDUCTION_NOT_RECOGNISED"] as const)(
    "%s: a legacy-template line shows the review copy, never the remove-and-add-again advice; a manual line keeps the old copy (SCRUM-443 v7)",
    (state) => {
      renderPanel(
        [
          line({ _id: "tpl", source: "COMPANY_TEMPLATE", handoverPayment: state, directPaymentEligible: false }),
          line({ _id: "man", source: "MANUAL", handoverPayment: state, directPaymentEligible: false }),
        ],
        { canRecordDirectPayment: true, onRecordDirectPayment: async () => {} }
      );
      const template = screen.getByTestId("deal-handover-payment-tpl").textContent;
      expect(template).toBe(salesEn.HandoverPaymentLegacyTemplateReview);
      expect(template).not.toMatch(/add it again|remove it/i);
      const manual = screen.getByTestId("deal-handover-payment-man").textContent;
      expect(manual).toBe(state === "UNSUPPORTED_TREATMENT" ? salesEn.HandoverPaymentUnsupportedTreatment : salesEn.HandoverPaymentDeductionNotRecognised);
      expect(manual).toMatch(/add it again/i);
    }
  );

  test("the legacy-template review copy exists in both languages and the reason code renders with its count", () => {
    expect(salesAr.HandoverPaymentLegacyTemplateReview).toMatch(/[؀-ۿ]/);
    const enT = (key: string) => (salesEn as Record<string, string>)[key] ?? key;
    const arT = (key: string) => (salesAr as Record<string, string>)[key] ?? key;
    const en = closingReasonText(enT, "HANDOVER_COSTS_LEGACY_TEMPLATE_REVIEW", { count: 2 }, "diagnostic");
    const ar = closingReasonText(arT, "HANDOVER_COSTS_LEGACY_TEMPLATE_REVIEW", { count: 2 }, "diagnostic");
    expect(en.translated).toBe(true);
    expect(en.text).toContain("2");
    expect(en.text).not.toMatch(/add it again|remove each/i);
    expect(ar.translated).toBe(true);
    expect(ar.text).toContain("2");
    expect(ar.text).toMatch(/[؀-ۿ]/);
  });

  test("a payload that predates the payment state renders no payment row at all", () => {
    renderPanel([line({ handoverPayment: undefined, directPaymentEligible: undefined })], { canRecordDirectPayment: true });
    expect(screen.queryByTestId("deal-handover-payment-fee1")).toBeNull();
  });
});

describe("the readiness reasons point at the lines, in both languages", () => {
  const enT = (key: string) => (salesEn as Record<string, string>)[key] ?? key;
  const arT = (key: string) => (salesAr as Record<string, string>)[key] ?? key;

  test.each([
    "HANDOVER_COSTS_UNPAID",
    "HANDOVER_COSTS_NO_ACTUAL",
    "HANDOVER_COSTS_CONFLICT",
    "HANDOVER_COSTS_LEGACY_TEMPLATE_REVIEW",
    "HANDOVER_DIRECT_NOT_ON_LEDGER",
    "HANDOVER_DIRECT_REVERSAL_PENDING",
  ] as const)(
    "%s names the count and the Handover costs section, in EN and AR",
    (code) => {
      const en = closingReasonText(enT, code, { count: 2 }, "diagnostic");
      const ar = closingReasonText(arT, code, { count: 2 }, "diagnostic");
      expect(en.translated).toBe(true);
      expect(en.text).toContain("2");
      expect(en.text).not.toContain("{count}");
      expect(ar.text).toContain("2");
      expect(ar.text).not.toContain("{count}");
      expect(ar.text).toMatch(/[؀-ۿ]/);
    }
  );

  test("the unpaid reason names both ways out: direct payment, or the custody that paid", () => {
    const en = closingReasonText(enT, "HANDOVER_COSTS_UNPAID", { count: 1 }, "").text;
    expect(en).toMatch(/direct payment/i);
    expect(en).toMatch(/custody/i);
    expect(en).toContain("Handover costs");
  });

  test("the reversal-pending reason names the next step: the period of the date it was taken back, not the payment date", () => {
    const en = closingReasonText(enT, "HANDOVER_DIRECT_REVERSAL_PENDING", { count: 1 }, "").text;
    expect(en).toMatch(/open the accounting period that covers that date/i);
    expect(en).toMatch(/taken back/i);
    expect(en).not.toMatch(/for the payment date\./i);
    // The queued-forward reason is about the payment date and keeps saying so.
    expect(closingReasonText(enT, "HANDOVER_DIRECT_NOT_ON_LEDGER", { count: 1 }, "").text).toMatch(/payment date/i);
  });

  test("below the finance tier the reason is the withheld sentence, with no count", () => {
    const withheld = closingReasonText(enT, "WITHHELD_HANDOVER_COSTS_PAID", undefined, "d").text;
    expect(withheld).toBe(salesEn.ClosingReason_WITHHELD_HANDOVER_COSTS_PAID);
    expect(withheld).not.toMatch(/\d/);
  });

  test("the check has a label in both languages", () => {
    expect(salesEn.ClosingCheck_HANDOVER_COSTS_PAID).toBeTruthy();
    expect(salesAr.ClosingCheck_HANDOVER_COSTS_PAID).toMatch(/[؀-ۿ]/);
  });
});

describe("a custody payment is shown as settled only once its ledger posting is confirmed (SCRUM-443 v6, Sol F5)", () => {
  const custody = () => line({ _id: "c1", handoverPayment: "PAID_CUSTODY" });
  const stateOf = () => screen.getByTestId("deal-handover-payment-c1");

  test.each(["BLOCKED", "UNAVAILABLE", undefined] as const)("custody check %s: no confirmed badge, a neutral waiting state", (check) => {
    renderPanel([custody()], { custodyLedgerCheck: check });
    expect(stateOf().getAttribute("data-state")).toBe("PAID_CUSTODY_UNCONFIRMED");
    expect(stateOf().textContent).toContain(salesEn.HandoverPaymentCustodyRecorded);
    expect(stateOf().textContent).not.toContain(salesEn.HandoverPaymentPaidCustody);
  });

  test("custody check READY: the confirmed badge", () => {
    renderPanel([custody()], { custodyLedgerCheck: "READY" });
    expect(stateOf().getAttribute("data-state")).toBe("PAID_CUSTODY");
    expect(stateOf().textContent).toBe(salesEn.HandoverPaymentPaidCustody);
  });

  test("a CLOSED deal shows the confirmed badge whatever the live check says", () => {
    renderPanel([custody()], { dealClosed: true, custodyLedgerCheck: "BLOCKED" });
    expect(stateOf().getAttribute("data-state")).toBe("PAID_CUSTODY");
  });

  test("CANCELLED takes precedence over every check: never confirmed", () => {
    renderPanel([custody()], { dealClosed: true, dealStopped: "CANCELLED", custodyLedgerCheck: "READY" });
    expect(stateOf().getAttribute("data-state")).toBe("PAID_CUSTODY_CANCELLED");
    expect(stateOf().textContent).toContain(salesEn.HandoverPaymentRecordedCancelled);
  });

  test("the waiting copy exists in both languages", () => {
    expect(salesEn.HandoverPaymentCustodyRecorded.length).toBeGreaterThan(0);
    expect(salesAr.HandoverPaymentCustodyRecorded.length).toBeGreaterThan(0);
  });
});

describe("a stopped (CANCELLED or REJECTED) deal never reads as settled or invites a payment it would refuse (SCRUM-443 r2)", () => {
  const paid = (over: Partial<HandoverCostLine> = {}) =>
    line({
      handoverPayment: "PAID_DIRECT",
      directPaymentEligible: false,
      directPayment: { method: "CHEQUE", amountMinor: 90_000, paidAt: Date.UTC(2026, 8, 20), reference: "CHQ-1" },
      ...over,
    });

  test.each(["CANCELLED", "REJECTED"] as const)("%s: a PAID_DIRECT line says the payment can be reversed but not recorded again", (stopped) => {
    renderPanel([paid()], { dealStopped: stopped, handoverCostsCheck: "BLOCKED" });
    const row = screen.getByTestId("deal-handover-payment-fee1");
    expect(row.textContent).toContain(salesEn.DirectPaymentChangeNoteStopped);
    expect(row.textContent).not.toContain(salesEn.DirectPaymentChangeNote);
    expect(row.textContent).not.toMatch(/record it again afterwards/i);
  });

  test("an OPEN deal keeps the original 'record it again' note", () => {
    renderPanel([paid()], { dealStopped: null });
    const row = screen.getByTestId("deal-handover-payment-fee1");
    expect(row.textContent).toContain(salesEn.DirectPaymentChangeNote);
    expect(row.textContent).not.toContain(salesEn.DirectPaymentChangeNoteStopped);
  });

  test("REJECTED: a PAID_DIRECT row is recorded-on-a-rejected-deal, never 'confirmed at closing', never green", () => {
    for (const check of [undefined, "READY", "BLOCKED"] as const) {
      const view = renderPanel([paid()], { dealStopped: "REJECTED", handoverCostsCheck: check, postingHoldFeeIds: check === "BLOCKED" ? ["fee1"] : [] });
      const row = screen.getByTestId("deal-handover-payment-fee1");
      expect(row.getAttribute("data-state")).toBe("PAID_DIRECT_REJECTED");
      expect(row.textContent).toContain(salesEn.HandoverPaymentRecordedRejected);
      expect(row.textContent).not.toContain(salesEn.HandoverPaymentRecordedUnconfirmed);
      expect(row.textContent).not.toContain(salesEn.HandoverPaymentPaidDirect);
      expect(row.textContent).not.toContain(salesEn.HandoverPaymentQueuedNote);
      expect(row.querySelector("[class*='emerald']")).toBeNull();
      view.unmount();
    }
  });

  test("REJECTED: a custody line is recorded on a rejected deal, never 'Paid from custody'", () => {
    renderPanel([line({ handoverPayment: "PAID_CUSTODY", directPaymentEligible: false })], { dealStopped: "REJECTED", custodyLedgerCheck: "READY" });
    const row = screen.getByTestId("deal-handover-payment-fee1");
    expect(row.getAttribute("data-state")).toBe("PAID_CUSTODY_REJECTED");
    expect(row.textContent).toContain(salesEn.HandoverPaymentRecordedRejected);
  });

  describe.each(["CANCELLED", "REJECTED"] as const)("%s: unsupported-treatment guidance follows what the server still allows (SCRUM-443 r3, L-b)", (stopped) => {
    const states = ["UNSUPPORTED_TREATMENT", "DEDUCTION_NOT_RECOGNISED"] as const;

    test("stopped AND closed/finalized: nothing is actionable, so the original wording stands", () => {
      for (const state of states) {
        const view = renderPanel([line({ source: "MANUAL", handoverPayment: state, directPaymentEligible: false })], { dealStopped: stopped, dealClosed: true });
        expect(screen.getByTestId("deal-handover-payment-fee1").textContent).toBe(salesEn.HandoverPaymentUntreatableStopped);
        view.unmount();
      }
    });

    test("stopped, not frozen, employee-paid: remove and re-add as a custody-settled type; never claims nothing can be recorded", () => {
      for (const state of states) {
        const view = renderPanel([line({ source: "MANUAL", paidBy: "EMPLOYEE", handoverPayment: state, directPaymentEligible: false })], { dealStopped: stopped });
        const text = screen.getByTestId("deal-handover-payment-fee1").textContent;
        expect(text).toBe(salesEn.HandoverPaymentUntreatableStoppedEmployee);
        expect(text).toMatch(/custody the employee already holds/i);
        expect(text).not.toMatch(/no payment or settlement/i);
        view.unmount();
      }
    });

    test("stopped, not frozen, not employee-paid: remove it, no claim that everything is blocked", () => {
      for (const state of states) {
        const view = renderPanel([line({ source: "MANUAL", handoverPayment: state, directPaymentEligible: false })], { dealStopped: stopped });
        const text = screen.getByTestId("deal-handover-payment-fee1").textContent;
        expect(text).toBe(salesEn.HandoverPaymentUntreatableStoppedRemove);
        expect(text).toMatch(/remove it/i);
        expect(text).not.toMatch(/no payment or settlement|then pay/i);
        view.unmount();
      }
    });

    test("a legacy-template line keeps its review copy first, whatever the stop state", () => {
      const view = renderPanel([line({ source: "COMPANY_TEMPLATE", handoverPayment: "UNSUPPORTED_TREATMENT", directPaymentEligible: false })], { dealStopped: stopped });
      expect(screen.getByTestId("deal-handover-payment-fee1").textContent).toBe(salesEn.HandoverPaymentLegacyTemplateReview);
      view.unmount();
    });
  });

  test("an OPEN deal keeps the original unsupported-treatment copy (L-b control)", () => {
    renderPanel([line({ source: "MANUAL", handoverPayment: "UNSUPPORTED_TREATMENT", directPaymentEligible: false })], { dealStopped: null });
    expect(screen.getByTestId("deal-handover-payment-fee1").textContent).toBe(salesEn.HandoverPaymentUnsupportedTreatment);
  });

  test.each(["CANCELLED", "REJECTED"] as const)("%s: an UNPAID non-employee line says why no payment is offered, even when the payload calls it eligible (L-d)", (stopped) => {
    renderPanel([line({ directPaymentEligible: true })], { canRecordDirectPayment: true, onRecordDirectPayment: async () => {}, dealStopped: stopped });
    expect(screen.queryByRole("button", { name: salesEn.RecordDirectPayment })).toBeNull();
    expect(screen.getByTestId("deal-handover-payment-fee1-stopped").textContent).toBe(salesEn.HandoverPaymentStoppedNoNewPayment);
  });

  test("a stopped deal's employee-paid UNPAID line keeps the custody note, not the no-new-payment note (L-d)", () => {
    renderPanel([line({ paidBy: "EMPLOYEE", directPaymentEligible: false })], { canRecordDirectPayment: true, onRecordDirectPayment: async () => {}, dealStopped: "REJECTED" });
    expect(screen.getByTestId("deal-handover-payment-fee1-custody").textContent).toBe(salesEn.HandoverPaymentNeedsCustody);
    expect(screen.queryByTestId("deal-handover-payment-fee1-stopped")).toBeNull();
  });

  test("an OPEN deal shows no stopped note (L-d control)", () => {
    renderPanel([line()], { canRecordDirectPayment: true, onRecordDirectPayment: async () => {} });
    expect(screen.queryByTestId("deal-handover-payment-fee1-stopped")).toBeNull();
  });
  test("the stopped-deal copy exists in both languages", () => {
    for (const key of ["HandoverPaymentRecordedRejected", "HandoverPaymentUntreatableStopped", "HandoverPaymentUntreatableStoppedEmployee", "HandoverPaymentUntreatableStoppedRemove", "HandoverPaymentStoppedNoNewPayment", "DirectPaymentChangeNoteStopped"] as const) {
      expect(salesEn[key]).toBeTruthy();
      expect(salesAr[key]).toMatch(/[؀-ۿ]/);
    }
  });
});

describe("an in-flight or UNKNOWN direct payment is never dropped by another opener (SCRUM-443 r2, L2)", () => {
  const unknownOnce = () =>
    vi
      .fn<(feeId: string, values: DirectHandoverPayment) => Promise<void>>()
      .mockRejectedValue(new HandoverCostAttemptError("network dropped", "UNKNOWN"));

  async function openUnknown(onRecord: ReturnType<typeof unknownOnce>, lines: HandoverCostLine[]) {
    const view = render(panelWith(lines, onRecord));
    fireEvent.click(screen.getAllByRole("button", { name: salesEn.RecordDirectPayment })[0]);
    fireEvent.change(screen.getByLabelText(salesEn.DirectPaymentMethodLabel), { target: { value: "CASH" } });
    fireEvent.click(screen.getByRole("button", { name: salesEn.SaveDirectPayment }));
    await screen.findByText("network dropped");
    return view;
  }

  test("while line A is UNKNOWN, the edit and remove openers are disabled and A's notice survives", async () => {
    await openUnknown(unknownOnce(), [line({ _id: "a" }), line({ _id: "b" })]);
    for (const name of [salesEn.RecordActualCost, salesEn.RemoveHandoverCost]) {
      const openers = screen.getAllByRole("button", { name });
      expect(openers.length).toBeGreaterThan(0);
      for (const opener of openers) {
        expect(opener).toHaveProperty("disabled", true);
        fireEvent.click(opener);
      }
    }
    expect(screen.getByTestId("direct-payment-a-form")).toBeTruthy();
    expect(screen.getByText("network dropped")).toBeTruthy();
    expect(screen.getByRole("button", { name: salesEn.RetryHandoverCost })).toBeTruthy();
  });

  test("an idle form (nothing pending) still yields to an edit opener, which stays enabled", () => {
    render(panelWith([line({ _id: "a" }), line({ _id: "b" })], async () => {}));
    fireEvent.click(screen.getAllByRole("button", { name: salesEn.RecordDirectPayment })[0]);
    const edit = screen.getAllByRole("button", { name: salesEn.RecordActualCost })[0];
    expect(edit).toHaveProperty("disabled", false);
  });

  test("UNKNOWN then the payment actually committed: the line is re-served PAID_DIRECT, the form closes, the row shows paid, no second pay button", async () => {
    const onRecord = unknownOnce();
    const view = await openUnknown(onRecord, [line()]);
    view.rerender(
      panelWith(
        [line({ handoverPayment: "PAID_DIRECT", directPaymentEligible: false, directPayment: { method: "CASH", amountMinor: 90_000, paidAt: Date.UTC(2026, 8, 20) } })],
        onRecord
      )
    );
    expect(screen.queryByTestId("direct-payment-fee1-form")).toBeNull();
    expect(screen.getByTestId("deal-handover-payment-fee1").getAttribute("data-state")).toMatch(/^PAID_DIRECT/);
    expect(screen.queryByRole("button", { name: salesEn.RecordDirectPayment })).toBeNull();
    // Pending was released with the form: the other openers work again.
    for (const opener of screen.queryAllByRole("button", { name: salesEn.RecordActualCost })) {
      expect(opener).toHaveProperty("disabled", false);
    }
  });

  describe("another line's direct-payment opener cannot unmount a pending attempt (SCRUM-443 r3, R2-1)", () => {
    const two = () => [line({ _id: "a" }), line({ _id: "b" })];
    const recordButton = (id: string) => screen.getByTestId(`deal-handover-payment-${id}-record`);

    test("(a) A is UNKNOWN: B's record button is disabled and clicking it leaves A's form, notice and Retry", async () => {
      await openUnknown(unknownOnce(), two());
      const b = recordButton("b");
      expect(b).toHaveProperty("disabled", true);
      fireEvent.click(b);
      expect(screen.getByTestId("direct-payment-a-form")).toBeTruthy();
      expect(screen.queryByTestId("direct-payment-b-form")).toBeNull();
      expect(screen.getByText("network dropped")).toBeTruthy();
      expect(screen.getByRole("button", { name: salesEn.RetryHandoverCost })).toBeTruthy();
    });

    test("(b) A is in flight (promise unresolved): B's record button is disabled", async () => {
      let release: () => void = () => {};
      const held = vi.fn<(feeId: string, values: DirectHandoverPayment) => Promise<void>>(
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
          })
      );
      render(panelWith(two(), held));
      fireEvent.click(screen.getAllByRole("button", { name: salesEn.RecordDirectPayment })[0]);
      fireEvent.change(screen.getByLabelText(salesEn.DirectPaymentMethodLabel), { target: { value: "CASH" } });
      fireEvent.click(screen.getByRole("button", { name: salesEn.SaveDirectPayment }));
      await waitFor(() => expect(held).toHaveBeenCalledTimes(1));
      expect(recordButton("b")).toHaveProperty("disabled", true);
      fireEvent.click(recordButton("b"));
      expect(screen.getByTestId("direct-payment-a-form")).toBeTruthy();
      expect(screen.queryByTestId("direct-payment-b-form")).toBeNull();
      release();
      await waitFor(() => expect(screen.queryByTestId("direct-payment-a-form")).toBeNull());
    });

    test("(c1) after Cancel on A's UNKNOWN form, B's record button is enabled and opens B", async () => {
      await openUnknown(unknownOnce(), two());
      fireEvent.click(screen.getByRole("button", { name: salesEn.Cancel }));
      await waitFor(() => expect(screen.queryByTestId("direct-payment-a-form")).toBeNull());
      const b = recordButton("b");
      expect(b).toHaveProperty("disabled", false);
      fireEvent.click(b);
      expect(screen.getByTestId("direct-payment-b-form")).toBeTruthy();
    });

    test("(c2) idle switching A to B, with no attempt made, still works", () => {
      render(panelWith(two(), async () => {}));
      fireEvent.click(recordButton("a"));
      expect(screen.getByTestId("direct-payment-a-form")).toBeTruthy();
      fireEvent.click(recordButton("b"));
      expect(screen.getByTestId("direct-payment-b-form")).toBeTruthy();
      expect(screen.queryByTestId("direct-payment-a-form")).toBeNull();
    });
  });
});
