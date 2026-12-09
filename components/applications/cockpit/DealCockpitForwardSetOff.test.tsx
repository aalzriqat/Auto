/**
 * SCRUM-1068 (ADR 2026-12-08, D6, D11, D13): the set-off WIRED THROUGH THE DEAL SCREEN. `DealCockpit` is rendered
 * from a cockpit payload, as the server serves it, with only the Convex client, the language hook, the currency,
 * the permissions, the router and the toast replaced. The component tests pin what each piece draws; these pin
 * that the screen hands each piece the served facts: the amount confirmDisbursement sends, the receipt breakdown,
 * the void-only correction and its copy, the set-off section, the overview note and the offer's gates.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Id } from "../../../convex/_generated/dataModel";

vi.mock("@/components/payments/PaymentMethodSelect", () => import("@/test-utils/paymentMethodSelect"));

vi.mock("@/components/providers/LanguageProvider", () => ({
  useLanguage: () => ({ t: (key: string) => stubs.t(key), isRtl: false, locale: "en" }),
}));

vi.mock("@/hooks/useCurrency", () => ({
  useCurrency: () => ({ code: "JOD", symbol: "JD", displayLabel: "Jordanian Dinar", format: (n: number) => `JD ${n}`, scale: 3 }),
}));

const stubs = vi.hoisted(() => ({
  queryResults: new Map<string, unknown>(),
  permissions: new Set<string>(),
  mutationCalls: new Map<string, unknown[]>(),
  mutationFailures: new Map<string, { code: string; message: string }>(),
  t: (key: string): string => key,
}));

vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({
    hasPermission: (permission: string) => stubs.permissions.has(permission),
    isLoading: false,
    membership: { userId: "user_manager" },
  }),
}));

vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  const { ConvexError } = await import("convex/values");
  return {
    useQueries: (queries: Record<string, { query: never }>) =>
      Object.fromEntries(Object.entries(queries).map(([key, { query }]) => [key, stubs.queryResults.get(getFunctionName(query))])),
    useQuery: (reference: never, args: unknown) => (args === "skip" ? undefined : stubs.queryResults.get(getFunctionName(reference))),
    useMutation: (reference: never) => {
      const name = getFunctionName(reference);
      return async (args: unknown) => {
        stubs.mutationCalls.set(name, [...(stubs.mutationCalls.get(name) ?? []), args]);
        const failure = stubs.mutationFailures.get(name);
        if (failure) throw new ConvexError(failure);
        return null;
      };
    },
  };
});

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));
vi.mock("@/components/ui/sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { DealCockpit } from "./DealCockpit";
import { PERMISSIONS } from "@/convex/utils/permissions";
import { toast } from "@/components/ui/sonner";
import { dictionaries } from "@/lib/i18n/dictionaries";

const { queryResults, permissions, mutationCalls } = stubs;
const ORG = "org1" as Id<"organizations">;
const APP = "app_24" as Id<"financeApplications">;
const COCKPIT_QUERY = "dealWorkspace:financedDealCockpit";
const GET_QUERY = "applications:get";
const OVERVIEW_QUERY = "dealOverview:financedDealOverview";
/** G: what the finance company owes (the frozen purchase amount); F: what the dealership owes it onward. */
const G = 11_900_000;
const F = 1_200_000;

const forwardMoney = {
  currency: "JOD",
  settlesDirectToSupplier: false,
  routeKnown: true,
  profit: { available: false },
  managementProfit: { available: false },
  expenses: { lines: [], actualTotalMinor: 0, awaitingActuals: 0 },
  parties: [],
  supplierReceipt: { actionable: false, reason: "NOT_DIRECT_ROUTE" },
  appraisalGapMinor: undefined,
  forward: { dueMinor: F, depositMinor: 200_000, contributionMinor: 1_000_000, onBooksMinor: F },
};

/** The cockpit's `forward` block: by default a set-off on the books, the receipt still to come. */
function forward(overrides: Record<string, unknown> = {}) {
  return {
    planV2: true,
    applies: true,
    state: "SETTLED",
    returnedExceptionOpen: false,
    onBooksForwardId: "fwd_1",
    onBooksMethod: "SET_OFF",
    transferConfirmed: false,
    mayRecord: true,
    mayCancelFinalized: true,
    financeReceiptDueMinor: G - F,
    ...overrides,
  };
}

const awaitingReceipt = [
  { key: "APPROVED_PURCHASE", state: "COMPLETE", authority: "MIRROR" },
  { key: "DISBURSEMENT", state: "BLOCKED", blocker: "AwaitingDisbursement", authority: "MIRROR" },
  { key: "HANDOVER", state: "COMPLETE", authority: "DEALER" },
  { key: "SETTLEMENT", state: "PENDING", authority: "DEALER" },
];
const received = [
  { key: "APPROVED_PURCHASE", state: "COMPLETE", authority: "MIRROR" },
  { key: "DISBURSEMENT", state: "COMPLETE", authority: "MIRROR" },
  { key: "HANDOVER", state: "COMPLETE", authority: "DEALER" },
];

function cockpit(overrides: Record<string, unknown> = {}) {
  return {
    dealKind: "FINANCED",
    dealRef: "D-000024",
    applicationId: APP,
    saleId: null,
    canonicalSaleId: null,
    status: "CLOSED",
    createdAt: Date.UTC(2026, 10, 2),
    updatedAt: Date.UTC(2026, 11, 8),
    customer: { id: "c1", name: "Samer", phone: "0790112233" },
    vehicle: { id: "v1", label: "Toyota Corolla 2024", vin: "JTDBR32E720123456", consigned: false, supplierName: "" },
    salespersonName: "Laith",
    financeCompanyName: "National Finance",
    settlementAdviceRequiresReconciliation: false,
    settlementAdviceDiscrepancy: null,
    expectedPaymentRegistered: false,
    supplierSettlementRouteRequired: false,
    stages: awaitingReceipt,
    documents: [],
    timeline: [],
    money: forwardMoney,
    activeAppraisalProvider: null,
    pendingDepositResolution: false,
    forward: forward(),
    pendingForwardSetOff: null,
    ...overrides,
  };
}

function application(overrides: Record<string, unknown> = {}) {
  return {
    _id: APP,
    quoteId: "quote_1",
    status: "CLOSED",
    salespersonId: "user_sales",
    companyId: "company_1",
    economicsCurrency: "JOD",
    quote: { totalFinancedAmount: 11900, downPayment: 200, vehiclePrice: 13100 },
    vehicle: { sourceType: "OWNED", sourcedFromName: undefined },
    deposits: [],
    hasExternalFinancier: true,
    canSettleDirectToSupplier: false,
    directRouteRefusal: null,
    supplierSettlementRoute: undefined,
    disbursedAt: undefined,
    supplierDisbursementStatus: undefined,
    approvedDealerPurchaseAmountMinor: G,
    financedSaleNetReceivableMinor: G,
    ...overrides,
  };
}

/** A set-off request awaiting approval, as the cockpit serves it (`pendingForwardSetOff`). */
function pendingRequest(overrides: Record<string, unknown> = {}) {
  return {
    requestId: "req_1",
    amountMinor: F,
    currency: "JOD",
    adviceReference: "ADV-77",
    reason: "net funding",
    requestedByName: "Sami",
    requestedAt: Date.UTC(2026, 11, 8, 9, 30),
    viewerIsRequester: false,
    viewerMayApprove: true,
    ...overrides,
  };
}

/** The overview read model once the company's remittance of G - F is confirmed. */
function overviewAfterReceipt() {
  return {
    financialSummary: {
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
      profit: { available: false, reason: "AwaitingSettlement" },
    },
    vehicleCostBasis: null,
    dealerPreparation: null,
  };
}

beforeEach(() => {
  permissions.add(PERMISSIONS.CONFIRM_FINANCE_DISBURSEMENT);
  permissions.add(PERMISSIONS.VIEW_FINANCE);
  queryResults.set("applications:listDisbursementBankOptions", { needsBank: false, banks: [] });
  queryResults.set("dealUnwind:unwindStatus", {
    unwindId: null,
    status: null,
    step: null,
    startedAt: null,
    eligibility: { canStart: false, canForwardReturn: false, canFinish: false, canAbandon: false },
    refusals: {},
    evidence: null,
  });
  queryResults.set(GET_QUERY, application());
});

afterEach(() => {
  cleanup();
  queryResults.clear();
  permissions.clear();
  mutationCalls.clear();
  stubs.mutationFailures.clear();
  stubs.t = (key: string) => key;
  vi.mocked(toast.error).mockClear();
});

function renderCockpit(payload: Record<string, unknown>) {
  queryResults.set(COCKPIT_QUERY, payload);
  const view = render(<DealCockpit orgId={ORG} applicationId={APP} />);
  const toggle = screen.queryByTestId("deal-details-toggle");
  if (toggle?.getAttribute("aria-expanded") === "false") fireEvent.click(toggle);
  return view;
}

/** Serves a new cockpit payload to the mounted screen, as a live query update does. */
function reserveCockpit(view: ReturnType<typeof render>, payload: Record<string, unknown>) {
  queryResults.set(COCKPIT_QUERY, payload);
  view.rerender(<DealCockpit orgId={ORG} applicationId={APP} />);
}

/** The row of a definition list whose term is `term`. */
const rowOf = (scope: HTMLElement, term: string) => within(scope).getByText(term).closest("div") as HTMLElement;

/** Opens the finance-company receipt dialog from the deal's next step. */
function openReceiptDialog(): HTMLElement {
  fireEvent.click(within(screen.getByTestId("deal-next-step")).getByRole("button", { name: "ConfirmDisbursement" }));
  return screen.getByRole("dialog");
}

describe("SCRUM-1068: a live set-off on the books, before the receipt", () => {
  test("SCRUM-1068: the deal screen mounts the set-off section and offers only the set-off's void, with its own copy", async () => {
    renderCockpit(cockpit());

    // D11: the section is mounted and says the payment was settled by set-off.
    const strip = screen.getByTestId("deal-set-off-on-books");
    expect(within(strip).getByTestId("set-off-on-books-amount").textContent).toContain("1,200");
    expect(within(strip).getByTestId("set-off-on-books-due").textContent).toContain("10,700");

    // D1/D11: void only, with the set-off's own label and copy; never "report returned".
    expect(screen.getByTestId("deal-forward-void").textContent).toBe("ForwardSetOffVoidAction");
    expect(screen.queryByTestId("deal-forward-returned")).toBeNull();
    fireEvent.click(screen.getByTestId("deal-forward-void"));
    const voidDialog = screen.getByRole("dialog");
    expect(within(voidDialog).getByText("ForwardSetOffVoidTitle")).toBeTruthy();
    expect(within(voidDialog).getByText("ForwardSetOffVoidDesc")).toBeTruthy();
    expect(within(voidDialog).queryByText("ForwardVoidTitle")).toBeNull();
    fireEvent.click(within(voidDialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  test("SCRUM-1068: the deal screen's receipt dialog states the set-off breakdown from the payload", () => {
    renderCockpit(cockpit());

    // D6: the receipt dialog states G - F and what it is made of, each figure on its own label.
    const receipt = openReceiptDialog();
    expect(within(receipt).getByTestId("disbursement-amount").textContent).toContain("DisbursementDueAfterSetOff");
    expect(within(receipt).getByTestId("disbursement-amount").textContent).toContain("10,700");
    const breakdown = within(receipt).getByTestId("disbursement-set-off");
    expect(rowOf(breakdown, "DisbursementSetOffGross").textContent).toContain("11,900");
    expect(rowOf(breakdown, "DisbursementSetOffGross").textContent).not.toContain("1,200");
    expect(rowOf(breakdown, "DisbursementSetOffLess").textContent).toContain("1,200");
    expect(rowOf(breakdown, "DisbursementSetOffLess").textContent).not.toContain("11,900");
  });

  test("SCRUM-1068: the deal screen confirms exactly the served receipt due, never the frozen purchase amount", async () => {
    renderCockpit(cockpit());

    // D6: confirmDisbursement sends the served financeReceiptDueMinor (G - F), not G.
    const receipt = openReceiptDialog();
    fireEvent.click(within(receipt).getByRole("button", { name: "ConfirmReceipt" }));
    await waitFor(() => expect(mutationCalls.get("applications:confirmDisbursement")).toHaveLength(1));
    expect(mutationCalls.get("applications:confirmDisbursement")![0]).toMatchObject({
      orgId: ORG,
      applicationId: APP,
      disbursedAmountMinor: G - F,
    });
  });

  test("SCRUM-1068: a refused void of the set-off is shown in the viewer's language, by its code", async () => {
    const ar = dictionaries.ar as Record<string, string>;
    stubs.t = (key: string) => ar[key] ?? key;
    stubs.mutationFailures.set("financeCompanyForward:reverseFinanceCompanyForward", {
      code: "FORWARD_SET_OFF_REVERSAL_UNPROVEN",
      message: "The set-off reversal could not be proven.",
    });
    renderCockpit(cockpit());
    fireEvent.click(screen.getByTestId("deal-forward-void"));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "Recorded on the wrong deal" } });
    fireEvent.click(within(dialog).getAllByRole("button", { name: ar.ForwardSetOffVoidAction }).at(-1)!);
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    expect(ar.ServerError_FORWARD_SET_OFF_REVERSAL_UNPROVEN).toBeTruthy();
    expect(vi.mocked(toast.error).mock.calls[0][0]).toBe(ar.ServerError_FORWARD_SET_OFF_REVERSAL_UNPROVEN);
  });
});

describe("SCRUM-1068: the set-off after the receipt is confirmed", () => {
  test("SCRUM-1068: no correction is offered, the strip says received, and the overview's received figure states the set-off", () => {
    queryResults.set(OVERVIEW_QUERY, overviewAfterReceipt());
    renderCockpit(cockpit({ stages: received, forward: forward({ transferConfirmed: true }) }));

    // Not even an empty correction slot: a set-off after the receipt can neither be voided nor reported returned.
    expect(screen.queryByTestId("deal-forward-correction")).toBeNull();
    expect(screen.queryByTestId("deal-forward-void")).toBeNull();
    expect(screen.queryByTestId("deal-forward-returned")).toBeNull();

    const strip = screen.getByTestId("deal-set-off-on-books");
    expect(within(strip).queryByTestId("set-off-on-books-due")).toBeNull();
    expect(within(strip).getByTestId("set-off-on-books-received").textContent).toContain("10,700");

    const receivedFact = screen.getByTestId("overview-financier-received");
    expect(receivedFact.textContent).toContain("OverviewFinancierSetOffNote");
    const isolated = within(receivedFact).getByTestId("overview-financier-set-off");
    expect(isolated.tagName).toBe("BDI");
    expect(isolated.getAttribute("dir")).toBe("ltr");
    expect(isolated.textContent).toContain("1,200");
  });
});

describe("SCRUM-1068: the set-off is offered only on a closed deal whose payment to the finance company is due", () => {
  const due = forward({ state: "DUE", onBooksForwardId: null, onBooksMethod: undefined, financeReceiptDueMinor: G });
  const dueStages = [
    { key: "APPROVED_PURCHASE", state: "COMPLETE", authority: "MIRROR" },
    { key: "DISBURSEMENT", state: "BLOCKED", blocker: "AwaitingForwardToFinanceCompany", authority: "DEALER" },
    { key: "HANDOVER", state: "COMPLETE", authority: "DEALER" },
  ];

  test("SCRUM-1068: offered when CLOSED and DUE; not when the deal is not closed, nor when the payment is on the books in cash", () => {
    renderCockpit(cockpit({ stages: dueStages, forward: due }));
    expect(screen.getByTestId("deal-set-off-offer")).toBeTruthy();
    cleanup();

    queryResults.set(GET_QUERY, application({ status: "APPROVED" }));
    renderCockpit(cockpit({ status: "APPROVED", stages: dueStages, forward: due }));
    expect(screen.queryByTestId("deal-set-off-offer")).toBeNull();
    cleanup();

    queryResults.set(GET_QUERY, application());
    renderCockpit(cockpit({ forward: forward({ onBooksMethod: undefined, financeReceiptDueMinor: G }) }));
    expect(screen.queryByTestId("deal-set-off-offer")).toBeNull();
    expect(screen.queryByTestId("deal-set-off-on-books")).toBeNull();
  });

  test("SCRUM-1122: the cash payment to the finance company is not offered while a set-off request awaits approval", () => {
    renderCockpit(cockpit({ stages: dueStages, forward: due }));
    expect(screen.getByTestId("deal-next-step-action").textContent).toBe("RecordForwardToFinanceCompany");
    cleanup();

    renderCockpit(cockpit({ stages: dueStages, forward: due, pendingForwardSetOff: pendingRequest() }));
    const step = screen.getByTestId("deal-next-step");
    expect(within(step).queryByTestId("deal-next-step-action")).toBeNull();
    expect(within(step).getByText("ForwardSetOffPendingReason")).toBeTruthy();
    // The set-off strip, with its own approve and withdraw, is the way forward.
    expect(within(screen.getByTestId("deal-set-off-pending")).getByTestId("deal-set-off-approve")).toBeTruthy();
  });

  test("SCRUM-1122: the requester is told their set-off request awaits another person's approval", () => {
    renderCockpit(cockpit({
      stages: dueStages,
      forward: due,
      pendingForwardSetOff: pendingRequest({ viewerIsRequester: true, viewerMayApprove: false }),
    }));
    const step = screen.getByTestId("deal-next-step");
    expect(within(step).queryByTestId("deal-next-step-action")).toBeNull();
    expect(within(step).getByText("ForwardSetOffPendingRequesterReason")).toBeTruthy();
    expect(within(step).queryByText("ForwardSetOffPendingReason")).toBeNull();
  });

  test("SCRUM-1122: a payment that is no longer due keeps its returned-not-settled reason while a set-off request is pending", () => {
    queryResults.set(GET_QUERY, application({ disbursedAt: Date.UTC(2026, 11, 1) }));
    const returned = forward({ state: "NEEDS_REPAIR", returnedExceptionOpen: true, transferConfirmed: true, onBooksMethod: undefined });
    renderCockpit(cockpit({ stages: dueStages, forward: returned, pendingForwardSetOff: pendingRequest() }));
    const step = screen.getByTestId("deal-next-step");
    expect(within(step).getByText("ForwardReturnedNotSettledReason")).toBeTruthy();
    expect(within(step).queryByText("ForwardSetOffPendingReason")).toBeNull();
  });

  test("SCRUM-1122: a deal whose amounts cannot be spelled draws no set-off strip, so the cash payment stays offered", () => {
    renderCockpit(cockpit({
      stages: dueStages,
      forward: due,
      pendingForwardSetOff: pendingRequest(),
      denomination: null,
      economicsRecorded: true,
    }));
    expect(screen.queryByTestId("deal-set-off-pending")).toBeNull();
    expect(screen.getByTestId("deal-next-step-action").textContent).toBe("RecordForwardToFinanceCompany");
  });

  test("SCRUM-1122: an open cash payment dialog closes when a set-off request for the same payment arrives", async () => {
    const view = renderCockpit(cockpit({ stages: dueStages, forward: due }));
    fireEvent.click(screen.getByTestId("deal-next-step-action"));
    expect(await screen.findByRole("dialog")).toBeTruthy();

    reserveCockpit(view, cockpit({ stages: dueStages, forward: due, pendingForwardSetOff: pendingRequest() }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByTestId("deal-set-off-pending")).toBeTruthy();
  });
});
