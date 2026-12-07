/**
 * SCRUM-1106 — an UNPAID handover payment row says so in words. The badge is the
 * only text that tells the operator the line still blocks the deal.
 */
import { afterEach, describe, expect, test } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { salesEn } from "@/lib/i18n/domains/sales";
import { commonEn } from "@/lib/i18n/domains/common";
import { HandoverPaymentRow } from "./HandoverPaymentRow";
import type { HandoverCostLine } from "./types";

const dictionary = {
  ...(commonEn as Record<string, string>),
  ...(salesEn as Record<string, string>),
};
const t = (key: string) => dictionary[key] ?? key;

const unpaidLine: HandoverCostLine = {
  _id: "fee1",
  feeType: "LICENSING",
  currency: "JOD",
  actualAmountMinor: 90_000,
  paidBy: "DEALER",
  paidTo: "GOVERNMENT",
  status: "ACTUAL_RECORDED",
  handoverPayment: "UNPAID",
  directPaymentEligible: true,
};

afterEach(cleanup);

describe("HandoverPaymentRow", () => {
  test("an unpaid line shows the unpaid badge text", () => {
    render(
      <HandoverPaymentRow
        limits={{
          description: 100,
          receiptReference: 100,
          reconciliationNotes: 100,
          voidReason: 100,
          directPaymentReference: 100,
        }}
        line={unpaidLine}
        money={(minor) => `${minor / 1000} JOD`}
        denominationCode="JOD"
        dealClosed={false}
        dealStopped={null}
        canRecord={false}
        postingHold={false}
        proofConfirmed={false}
        custodyConfirmed={false}
        paying={false}
        busy={false}
        bankOptions={undefined}
        t={t}
        onOpen={() => {}}
        onClose={() => {}}
        onPendingChange={() => {}}
        onSubmit={async () => {}}
      />,
    );
    const row = screen.getByTestId("deal-handover-payment-fee1");
    expect(row.getAttribute("data-state")).toBe("UNPAID");
    expect(within(row).getByText(t("HandoverPaymentUnpaid"))).toBeTruthy();
    expect(t("HandoverPaymentUnpaid")).not.toBe("HandoverPaymentUnpaid");
  });
});
