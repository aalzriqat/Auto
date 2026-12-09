/**
 * SCRUM-1068 visual bridge: renders the set-off section, its dialogs, the receipt dialog after a set-off and the
 * void-only header to markup for the real-engine paint (`playwright/visual/forward-set-off.visual.spec.ts`).
 *
 * Real components and real EN/AR dictionaries, no re-implementation; every key painted is checked to exist in the
 * locale, and in Arabic to be Arabic. Gated on `FORWARD_SET_OFF_VISUAL_FIXTURE=1`, writing only into the fresh
 * per-run directory `FORWARD_SET_OFF_VISUAL_FIXTURE_DIR`, the same way the cheque bridge does.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Id } from "@/convex/_generated/dataModel";
import { dictionaries } from "@/lib/i18n/dictionaries";
import { financeSetOffScreenMessages } from "@/lib/i18n/domains/sales/financeSetOffScreen";
import { formatMinorAmount } from "@/lib/moneyDisplay";

const language = vi.hoisted(() => ({ locale: "ar" as "ar" | "en" }));
vi.mock("@/components/providers/LanguageProvider", () => ({
  useLanguage: () => ({
    t: (key: string) => (dictionaries[language.locale] as Record<string, string>)[key] ?? key,
    isRtl: language.locale === "ar",
    locale: language.locale,
  }),
}));

import { DealForwardSetOffPanel, type DealForwardSetOffPanelProps } from "./DealForwardSetOffPanel";
import { DisbursementConfirmationDialog } from "../DisbursementConfirmationDialog";
import { DealCockpitHeader } from "./DealCockpitHeader";
import type { PendingForwardSetOff } from "./forwardSetOffFigures";
import { DealFinancialOverview, type FinancialSummaryData } from "./DealFinancialOverview";
import { StageFocusRow } from "./DealStageFocusRow";

const GENERATE = process.env.FORWARD_SET_OFF_VISUAL_FIXTURE === "1";
const OUT_DIR = process.env.FORWARD_SET_OFF_VISUAL_FIXTURE_DIR;
const ARABIC_LETTERS = /[؀-ۿ]/;
const F = 1_200_000;
const G = 11_900_000;

function tFor(locale: "en" | "ar") {
  const table = dictionaries[locale] as Record<string, string>;
  return (key: string) => table[key] ?? key;
}
/** The cockpit's own spelling: the display policy's amount, then the org currency's marker (JOD, fils factor 1000). */
function moneyFor(locale: "en" | "ar") {
  return (minor: number) => `${formatMinorAmount(minor, 1000)} ${locale === "ar" ? "د.أ" : "JOD"}`;
}
function request(locale: "en" | "ar", over: Partial<PendingForwardSetOff> = {}): PendingForwardSetOff {
  return {
    requestId: "req_1" as Id<"financeCompanyForwardSetOffRequests">,
    amountMinor: F,
    currency: "JOD",
    adviceReference: "ADV-2026-1187",
    reason: locale === "ar" ? "شركة التمويل حوّلت صافي التمويل فقط" : "The finance company remits the net funding only",
    requestedByName: locale === "ar" ? "سامي الخطيب" : "Sami Khatib",
    requestedAt: Date.UTC(2026, 11, 8, 9, 30),
    viewerIsRequester: false,
    viewerMayApprove: true,
    ...over,
  };
}
function props(locale: "en" | "ar", over: Partial<DealForwardSetOffPanelProps>): DealForwardSetOffPanelProps {
  return {
    offer: null,
    pending: null,
    onBooks: null,
    money: moneyFor(locale),
    formatMoment: () => (locale === "ar" ? "٨ ديسمبر ٢٠٢٦، ٠٩:٣٠" : "8 Dec 2026, 09:30"),
    t: tFor(locale),
    onRequest: async () => null,
    onApprove: async () => null,
    onCancel: async () => null,
    ...over,
  };
}
const offer = { forwardDueMinor: F, purchaseMinor: G, receiptAfterMinor: G - F };
/** The overview after the company remitted G - F, part of G having been settled by set-off. */
const overviewSummary: FinancialSummaryData = {
  currency: "JOD",
  customerSalePrice: { amountMinor: 13_100_000, basis: "TARGET_SELLING_AMOUNT" },
  approvedPurchaseAmountMinor: G,
  customerPaidToDealer: { heldDepositMinor: 200_000, totalMinor: 200_000 },
  customerGapCashPlannedMinor: null,
  customerGapToFinanceCompanyPlannedMinor: null,
  customerGapToFinanceCompanyUnconfirmedMinor: null,
  customerFirstPaymentMinor: null,
  financier: { receivedMinor: G - F, fundedPortionMinor: 9_520_000, outstanding: { state: "COLLECTED", amountMinor: 0, basis: "RECEIVABLE" } },
  dealerOutlay: {
    plannedContributionMinor: 1_000_000,
    recordedCostsMinor: 0,
    recordedCostsReason: null,
    awaitingActuals: 0,
    knownCommittedMinor: 1_000_000,
    expectedCostsRemainingMinor: 0,
    expectedCostsReason: null,
    totalExpectedMinor: 1_000_000,
    aggregateReason: null,
  },
  supplier: { consigned: false, direction: "DEALERSHIP_OWES", amountMinor: 0, route: "THROUGH_DEALERSHIP" },
  unreadable: [],
  profit: {
    available: true,
    basis: "MANAGEMENT_ESTIMATE",
    amountMinor: 900_000,
    currency: "JOD",
    classification: "ESTIMATED_AWAITING_SETTLEMENT",
    postable: false,
    lines: [],
  },
};
const hosted = (inner: string, id: string) =>
  `<div class="mx-auto w-full max-w-5xl space-y-4" data-testid="set-off-scenario-${id}">${inner}</div>`;
const write = (locale: string, name: string, html: string) =>
  writeFileSync(resolve(OUT_DIR!, `set-off-${name}-${locale}.html`), html);
const settle = () => new Promise((r) => setTimeout(r, 400));

afterEach(cleanup);

describe.skipIf(!GENERATE)("SCRUM-1068 set-off visual fixture", () => {
  test.each(["en", "ar"] as const)("writes the %s markup", async (locale) => {
    expect(OUT_DIR, "FORWARD_SET_OFF_VISUAL_FIXTURE_DIR must name this run's fresh directory").toBeTruthy();
    mkdirSync(resolve(OUT_DIR!), { recursive: true });
    language.locale = locale;
    const table = dictionaries[locale] as Record<string, string>;
    for (const key of [...Object.keys(financeSetOffScreenMessages.en), "Cancel", "ServerError_FORWARD_SET_OFF_SECOND_PERSON"]) {
      expect(table[key], `${locale} dictionary lacks ${key}`).toBeTruthy();
      if (locale === "ar") expect(table[key], `ar ${key} is not Arabic`).toMatch(ARABIC_LETTERS);
    }
    const t = tFor(locale);

    // 1. The strips, each a server state; and nothing at all when there is nothing to set off (empty state).
    const strips: Record<string, Partial<DealForwardSetOffPanelProps>> = {
      offer: { offer },
      "pending-approver": { pending: { request: request(locale), purchaseMinor: G } },
      "pending-requester": { pending: { request: request(locale, { viewerIsRequester: true, viewerMayApprove: false }), purchaseMinor: G } },
      "on-books": { onBooks: { setOffMinor: F, receiptDueMinor: G - F, receiptConfirmed: false } },
      // B1: after the receipt the same figure is what was received, never "still due".
      "on-books-received": { onBooks: { setOffMinor: F, receiptDueMinor: G - F, receiptConfirmed: true } },
    };
    for (const [id, over] of Object.entries(strips)) {
      const html = renderToStaticMarkup(<DealForwardSetOffPanel {...props(locale, over)} />);
      expect(html, id).toContain("data-testid=\"deal-set-off-");
      write(locale, id, hosted(html, id));
    }
    expect(renderToStaticMarkup(<DealForwardSetOffPanel {...props(locale, {})} />)).toBe("");
    write(locale, "none", hosted("", "none"));

    // 2. The dialogs, opened by their real buttons.
    render(<DealForwardSetOffPanel {...props(locale, { offer })} />);
    fireEvent.click(screen.getByTestId("deal-set-off-request"));
    await screen.findByRole("dialog");
    fireEvent.change(document.querySelector("#set-off-advice")!, { target: { value: "ADV-2026-1187" } });
    fireEvent.change(document.querySelector("#set-off-reason")!, {
      target: { value: locale === "ar" ? "شركة التمويل حوّلت صافي التمويل فقط" : "The finance company remits the net funding only" },
    });
    await settle();
    write(locale, "request-dialog", document.body.innerHTML);
    cleanup();

    const pendingProps = { pending: { request: request(locale), purchaseMinor: G } };
    render(<DealForwardSetOffPanel {...props(locale, pendingProps)} />);
    fireEvent.click(screen.getByTestId("deal-set-off-approve"));
    await screen.findByRole("dialog");
    await settle();
    write(locale, "approve-dialog", document.body.innerHTML);
    cleanup();

    // Loading: the approval is in flight (spinner, every control disabled).
    render(<DealForwardSetOffPanel {...props(locale, { ...pendingProps, onApprove: () => new Promise(() => {}) })} />);
    fireEvent.click(screen.getByTestId("deal-set-off-approve"));
    fireEvent.click(await screen.findByTestId("deal-set-off-approve-confirm"));
    await settle();
    expect((screen.getByTestId("deal-set-off-approve-confirm") as HTMLButtonElement).disabled).toBe(true);
    write(locale, "approve-submitting", document.body.innerHTML);
    cleanup();

    // Error: the server's refusal, translated, inside the still-open dialog.
    render(
      <DealForwardSetOffPanel
        {...props(locale, { ...pendingProps, onApprove: async () => t("ServerError_FORWARD_SET_OFF_SECOND_PERSON") })}
      />,
    );
    fireEvent.click(screen.getByTestId("deal-set-off-approve"));
    fireEvent.click(await screen.findByTestId("deal-set-off-approve-confirm"));
    await screen.findByRole("alert");
    await settle();
    write(locale, "approve-refused", document.body.innerHTML);
    cleanup();

    render(<DealForwardSetOffPanel {...props(locale, { pending: { request: request(locale, { viewerIsRequester: true, viewerMayApprove: false }), purchaseMinor: G } })} />);
    fireEvent.click(screen.getByTestId("deal-set-off-cancel"));
    await screen.findByRole("dialog");
    await settle();
    write(locale, "cancel-dialog", document.body.innerHTML);
    cleanup();

    // 3. D6: the receipt dialog after a set-off.
    const money = moneyFor(locale);
    render(
      <DisbursementConfirmationDialog
        open
        withTrigger={false}
        disabled={false}
        submitting={false}
        amountLabel={money(G - F)}
        setOff={{ grossLabel: money(G), setOffLabel: money(F) }}
        t={t}
        onOpenChange={() => {}}
        onConfirm={() => {}}
      />,
    );
    await screen.findByRole("dialog");
    await settle();
    write(locale, "receipt-dialog", document.body.innerHTML);
    cleanup();

    // 4. D11: the header offers only the set-off's void.
    const header = renderToStaticMarkup(
      <DealCockpitHeader
        deal={{ applicationId: "app_1" as Id<"financeApplications">, dealRef: "D-000024", status: "CLOSED", stages: [] }}
        dealNumberLabel="D-000024"
        ownerLabel={undefined}
        updatedLabel="8 Dec 2026"
        forwardCorrection={{ canVoid: true, setOff: true, open: null, submitting: false, onOpen: () => {}, onClose: () => {}, onConfirm: () => {} }}
        t={t}
      />,
    );
    expect(header).not.toContain("deal-forward-returned");
    write(locale, "header", hosted(header, "header"));

    // 5. D11: the overview's received figure after the receipt, its set-off amount isolated left to right.
    const overview = renderToStaticMarkup(
      <div className="rounded-md border bg-background px-4 py-3">
        <DealFinancialOverview summary={overviewSummary} money={(minor) => money(minor)} setOffMinor={F} t={t} />
      </div>,
    );
    expect(overview).toContain("overview-financier-set-off");
    write(locale, "overview", hosted(overview, "overview"));

    // 6. SCRUM-1122: while a set-off request awaits approval the next step names why the cash payment is not
    // offered (no button). The pending strip, with approve and cancel, comes FIRST, as on the real screen: it is
    // one of the notices drawn above the stage rail, and the step sits below the rail.
    // The approver's view, and the requester's, whose reason says another person approves (SCRUM-1122).
    const nextStepViews = [
      { id: "next-step-pending", reasonKey: "ForwardSetOffPendingReason", request: request(locale) },
      {
        id: "next-step-pending-requester",
        reasonKey: "ForwardSetOffPendingRequesterReason",
        request: request(locale, { viewerIsRequester: true, viewerMayApprove: false }),
      },
    ];
    for (const view of nextStepViews) {
      const nextStep = renderToStaticMarkup(
        <>
          <DealForwardSetOffPanel {...props(locale, { pending: { request: view.request, purchaseMinor: G } })} />
          <StageFocusRow
            state="BLOCKED"
            label={t("StageDisbursement")}
            position={4}
            total={6}
            mirrorNote={false}
            blocker={t("BlockerAwaitingForwardToFinanceCompany")}
            action={{ actionKey: "RecordForwardToFinanceCompany", onStart: () => undefined, unavailableReasonKey: view.reasonKey }}
            outstandingDocuments={[]}
            t={t}
          />
        </>,
      );
      expect(nextStep.indexOf("deal-set-off-pending"), view.id).toBeLessThan(nextStep.indexOf("deal-next-step"));
      expect(nextStep, view.id).not.toContain("deal-next-step-action");
      expect(table[view.reasonKey], `${locale} dictionary lacks ${view.reasonKey}`).toBeTruthy();
      if (locale === "ar") expect(table[view.reasonKey]).toMatch(ARABIC_LETTERS);
      write(locale, view.id, hosted(nextStep, view.id));
    }
  }, 120_000);
});
