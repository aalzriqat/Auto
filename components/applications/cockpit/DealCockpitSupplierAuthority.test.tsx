import { ALL_PERMISSIONS } from "@/convex/utils/permissions";
/**
 * Who is offered "Settle supplier", decided at the CONTAINER.
 *
 * `supplierReceivables.recordReceipt` requires MANAGE_FINANCE. The party
 * summary used to offer the action from the deal's state alone — a direct
 * supplier route and a claim owed to the dealership — so a custom role that
 * could READ the money block (VIEW_FINANCE + VIEW_SALES) was shown a button the
 * server would refuse on click. The server was never wrong; the screen was
 * promising something it could not deliver.
 *
 * These tests render the two CONTAINERS, not the pure view, because the view
 * already defaults `canSettleSupplier` to `false`: a view-level test cannot
 * tell "the container wired the permission" from "the container forgot and the
 * default hid it". Rendering `DealCockpit` and `SaleDealCockpit` against a
 * real permission hook with controllable SDK membership catches missing wires
 * on either path. Qualified owners receive the server-resolved permission list;
 * an OWNER display name alone grants no action.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render as renderTree, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { OrgProvider } from "@/components/providers/OrgProvider";
import type { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { PERMISSIONS } from "@/convex/utils/permissions";
import type { SupplierReceiptActionability } from "@/convex/utils/financingEconomics";
import type { DealCockpitData } from "./DealStagePresentation";

vi.mock("@/components/providers/LanguageProvider", () => ({
  useLanguage: () => ({ t: (key: string) => key, isRtl: false, locale: "en" }),
}));

vi.mock("@/hooks/useCurrency", () => ({
  useCurrency: () => ({
    code: "JOD",
    symbol: "JD",
    displayLabel: "Jordanian Dinar",
    format: (n: number) => `JD ${n}`,
    formatCompact: (n: number) => String(n),
    scale: 3,
  }),
}));

vi.mock("@/components/accounting/AccountingTabShared", () => ({
  scaleForCurrency: () => 3,
}));

const stubs = vi.hoisted(() => ({
  queryResults: new Map<string, unknown>(),
  queryArgs: new Map<string, unknown>(),
  /**
   * The membership as the real `usePermissions` reads it: `undefined` while the
   * query is in flight, otherwise a role name and a flat permission list.
   */
  membership: undefined as { roleName: string; isSystemOwnerRole?: boolean; permissions: string[] } | undefined,
}));

// Use the real permission hook; only the Convex SDK boundary is simulated.
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    // The cockpit reads closing readiness through the non-throwing useQueries (SCRUM-414 R2).
    useQueries: (queries: Record<string, { query: never }>) =>
      Object.fromEntries(
        Object.entries(queries).map(([key, { query }]) => [key, stubs.queryResults.get(getFunctionName(query))])
      ),
    useConvexAuth: () => ({ isAuthenticated: true }),
    useQuery: (reference: never, args: unknown) => {
      const name = getFunctionName(reference);
      stubs.queryArgs.set(name, args);
      if (name === "organizations:listMine") return [{ _id: "org1" }];
      return name === "memberships:getMyMembership" ? stubs.membership : stubs.queryResults.get(name);
    },
    useMutation: () => vi.fn(),
  };
});

vi.mock("next/navigation", () => ({
  useParams: () => ({ orgId: "org1" }),
  usePathname: () => "/org1/deals",
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));

import { DealCockpit } from "./DealCockpit";
import { SaleDealCockpit } from "./SaleDealCockpit";

test.each([false, true])("SCRUM-902 financed cost query requires cost grant=%s", granted => {
  stubs.membership = { roleName: "Custom", permissions: ["view:sales", "view:finance_applications", "view:finance",
    ...(granted ? ["view:cost_price"] : [])] };
  stubs.queryResults.set("dealWorkspace:financedDealCockpit", financedDirectDeal());
  render(<DealCockpit orgId={ORG} applicationId={APP} />);
  expect(stubs.queryArgs.get("financeDealCosts:listDealCosts"))
    .toEqual(granted ? { orgId: ORG, applicationId: APP } : "skip");
});

type FinancedDealCockpitData = Extract<DealCockpitData, { dealKind: "FINANCED" }>;
type CashDealCockpitData = NonNullable<(typeof api.sales.dealCockpit)["_returnType"]>;

function render(element: ReactElement) { return renderTree(element, { wrapper: OrgProvider }); }

const ORG = "org1" as Id<"organizations">;
const SALE = "sale_7731" as Id<"sales">;
const APP = "app_2048" as Id<"financeApplications">;
const SCALE = 1_000;
/** SCRUM-766: a deal with no shortfall, as the server's money block states it. */
const NO_SHORTFALL = {
  method: "NONE" as const,
  totalMinor: undefined,
  valuationMinor: undefined,
  termsMinor: undefined,
};

/** A supplier the dealership must collect the margin FROM: the settle-able position. */
const SUPPLIER_OWES_MARGIN = {
  party: "SUPPLIER" as const,
  name: "شركة عمّان للاستيراد",
  position: "OWED_TO_DEALERSHIP" as const,
  amountMinor: 3_000 * SCALE,
  currency: "JOD",
  reference: undefined,
  receivableId: "recv_1" as Id<"vehicleSupplierReceivables">,
};

/**
 * A financed deal settled DIRECT_TO_SUPPLIER with the supplier holding the
 * margin — every deal-state condition for the action is met, so only the
 * caller's authority decides. Ids are the only casts; the shape is checked.
 */
function financedDirectDeal(): FinancedDealCockpitData {
  const profit = {
    available: true,
    basis: "MANAGEMENT_ESTIMATE",
    amountMinor: 2_410 * SCALE,
    currency: "JOD",
    classification: "ESTIMATED_AWAITING_SETTLEMENT",
    postable: false,
    lines: [{ key: "APPROVED_PURCHASE", sign: 1, amountMinor: 12_500 * SCALE }],
  } satisfies NonNullable<FinancedDealCockpitData["money"]>["profit"];
  return {
    dealKind: "FINANCED",
    denomination: { code: "JOD", scale: 3 },
    dealRef: "app_2048",
    applicationId: APP,
    saleId: null,
    canonicalSaleId: null,
    status: "APPROVED",
    createdAt: Date.UTC(2026, 6, 28),
    updatedAt: Date.UTC(2026, 7, 9),
    customer: { id: "c1" as Id<"customers">, name: "سامر الخطيب", phone: "0790112233" },
    vehicle: {
      id: "v1" as Id<"vehicles">,
      label: "Volkswagen e-Golf 2020",
      vin: "WVWZZZAUZLW901234",
      consigned: true,
      supplierName: "شركة عمّان للاستيراد",
      profile: null,
    },
    salespersonName: "ليث العمري",
    financeCompanyName: "شركة التمويل الوطني",
    activeAppraisalProvider: null,
    stages: [{ key: "APPLICATION", state: "COMPLETE", authority: "DEALER" }],
    forward: { planV2: false, applies: false, state: "NOT_DUE" as const, returnedExceptionOpen: false, onBooksForwardId: null, transferConfirmed: false, mayRecord: false, mayCancelFinalized: false },
    disbursementReturn: { mayReturn: false, chequeId: null, lastReturnedChequeId: null },
    pendingForwardSetOff: null,
    documents: [],
    timeline: [],
    money: {
      currency: "JOD",
      settlesDirectToSupplier: true,
      routeKnown: true,
      profit,
      managementProfit: profit,
      expenses: { lines: [], actualTotalMinor: 0, awaitingActuals: 0 },
      parties: [SUPPLIER_OWES_MARGIN],
      customerInvoice: { state: "NONE", outstandingMinor: null, currency: "JOD" },
      supplierReceipt: { actionable: true },
      appraisalGapMinor: undefined,
      shortfall: NO_SHORTFALL,
      forward: { dueMinor: 0, depositMinor: 0, approvalExcessMinor: 0, contributionMinor: 0, onBooksMinor: 0 },
    },
    customerInvoiceState: "NONE",
    handoverEvidence: {
      approvedPurchaseAmountMinor: 12_500 * SCALE,
      financeCompanyFundedPortionMinor: 12_000 * SCALE,
      dealerContributionMinor: 500 * SCALE,
      approvedAmountIsFarFromEvidence: false,
      currency: { code: "JOD", scale: 3 },
    },
    settlementAdviceDiscrepancy: null,
    settlementAdviceRequiresReconciliation: false,
    expectedPaymentRegistered: false,
    chequeFaceUnrecorded: false,
    unattestedChequeId: null,
    chequePaymentRegistered: false,
    expectedPaymentCorrectable: false,
    expectedPaymentReRegistrable: false,
    chequeNeedsCorrection: false,
    chequeNeedsAccountingReview: false,
    chequeFaceAttested: false,
    supplierSettlementRouteRequired: false,
    economicsRecorded: true,
    economicsStamp: "fixture-economics-stamp",
    pendingDepositResolution: false,
    pendingDepositRequests: [],
    firstPaymentCorrection: { block: "NOT_ZERO", quoteDownPaymentMinor: null },
  } satisfies FinancedDealCockpitData;
}

/** The cash equivalent, as `sales.dealCockpit` serves a consigned DIRECT sale. */
function cashDirectDeal(): CashDealCockpitData {
  return {
    dealKind: "CASH",
    financingApplicationId: null,
    dealRef: "sale_7731",
    saleId: SALE,
    applicationId: null,
    status: "COMPLETED",
    createdAt: Date.UTC(2026, 7, 1),
    updatedAt: undefined,
    customer: { id: "c1" as Id<"customers">, name: "سامر الخطيب", phone: "0790112233" },
    vehicle: {
      id: "v1" as Id<"vehicles">,
      label: "Volkswagen e-Golf 2020",
      vin: "WVWZZZAUZLW901234",
      consigned: true,
      supplierName: "شركة عمّان للاستيراد",
      profile: null,
    },
    salespersonName: "ليث العمري",
    financeCompanyName: "",
    settlementAdviceRequiresReconciliation: false,
    settlementAdviceDiscrepancy: null,
    stages: [
      { key: "SALE_AGREED", state: "COMPLETE", authority: "DEALER" },
      { key: "HANDOVER", state: "COMPLETE", authority: "DEALER" },
      { key: "SETTLEMENT", state: "BLOCKED", blocker: "AwaitingSettlement", authority: "DEALER" },
    ],
    documents: [],
    timeline: [],
    money: {
      currency: "JOD",
      settlesDirectToSupplier: true,
      routeKnown: true,
      managementNetProfit: { available: false, reason: "CommissionsUnreadable" },
      profit: {
        available: true,
        basis: "ACCOUNTING_RESULT",
        amountMinor: 3_000 * SCALE,
        currency: "JOD",
        reconcilesToLedger: true,
        lines: [
          { key: "SALE_PRICE", sign: 1, amountMinor: 20_000 * SCALE },
          { key: "VEHICLE_COST", sign: -1, amountMinor: 0 },
          { key: "SUPPLIER_ENTITLEMENT", sign: -1, amountMinor: 17_000 * SCALE },
        ],
      },
      expenses: { lines: [], actualTotalMinor: 0, awaitingActuals: 0 },
      parties: [SUPPLIER_OWES_MARGIN],
      customerInvoice: { state: "NONE", outstandingMinor: null, currency: "JOD" },
      supplierReceipt: { actionable: true },
      appraisalGapMinor: undefined,
      shortfall: undefined,
    },
    customerInvoiceState: "NONE",
  } satisfies CashDealCockpitData;
}

/** The role under test: may READ finance and sales, may not MANAGE finance. */
const FINANCE_READER = {
  roleName: "Finance Reader",
  permissions: [PERMISSIONS.VIEW_FINANCE, PERMISSIONS.VIEW_SALES, PERMISSIONS.VIEW_FINANCE_APPLICATIONS],
};
/** A custom role holding exactly the permission the mutation requires. */
const FINANCE_MANAGER = {
  roleName: "Settlements",
  permissions: [...FINANCE_READER.permissions, PERMISSIONS.MANAGE_FINANCE],
};

/**
 * The MONEY PANEL's settle action. Since SCRUM-417 the cash SETTLEMENT step
 * names the same action in the focus row too (it opens this same dialog), so
 * the panel's own button is picked out explicitly; the focus row has its own
 * suite (`DealCockpitWizard.test.tsx`).
 */
function settleButton() {
  return (
    screen
      .queryAllByRole("button", { name: "SettleSupplierAction" })
      .find((button) => !button.closest('[data-testid="deal-next-step"]')) ?? null
  );
}

afterEach(() => {
  cleanup();
  stubs.queryResults.clear();
  stubs.queryArgs.clear();
  stubs.membership = undefined;
});

test("supplier concession query is skipped without cost access and mounted with it (SCRUM-902)", () => {
  const deal = financedDirectDeal();
  stubs.queryResults.set("dealWorkspace:financedDealCockpit", {
    ...deal, money: { ...deal.money, shortfall: { method: "NET", totalMinor: 850000, valuationMinor: 0, termsMinor: 850000 } },
  });
  stubs.membership = { roleName: "Custom", permissions: ["view:sales", "view:finance_applications", "view:finance"] };
  const { rerender } = render(<DealCockpit orgId={ORG} applicationId={APP} />);
  expect(stubs.queryArgs.get("financingEconomics:supplierConcessionBasis")).toBe("skip");
  expect(screen.queryByTestId("gap-supplier-entitlement")).toBeNull();
  stubs.membership.permissions.push("view:cost_price");
  rerender(<DealCockpit orgId={ORG} applicationId={APP} />);
  expect(stubs.queryArgs.get("financingEconomics:supplierConcessionBasis")).toEqual({ orgId: ORG, applicationId: APP });
});

/** A supplier the dealership OWES (gross route): the state that offers no settlement. */
const SUPPLIER_IS_OWED = { ...SUPPLIER_OWES_MARGIN, position: "DEALERSHIP_OWES" as const };

/**
 * Each container, mounted once and re-rendered in place — the same React tree
 * the operator is looking at, fed a NEW membership or a NEW deal by the
 * stubbed hooks, exactly as the live queries would feed it. A FRESH element is
 * built for every re-render: handing React the identical element object lets
 * it bail out of the container entirely, and a test that "re-rendered" that
 * way would be asserting against the screen it never repainted.
 */
const PATHS = [
  {
    path: "the financed DealCockpit",
    mount: () => {
      const element = () => <DealCockpit orgId={ORG} applicationId={APP} />;
      stubs.queryResults.set("dealWorkspace:financedDealCockpit", financedDirectDeal());
      const { rerender } = render(element());
      return {
        rerender: () => rerender(element()),
        withdrawClaim: () => {
          const deal = financedDirectDeal();
          stubs.queryResults.set("dealWorkspace:financedDealCockpit", {
            ...deal,
            money: { ...deal.money!, parties: [SUPPLIER_IS_OWED] },
          });
          rerender(element());
        },
        serveSupplierReceipt: (supplierReceipt: SupplierReceiptActionability) => {
          const deal = financedDirectDeal();
          stubs.queryResults.set("dealWorkspace:financedDealCockpit", {
            ...deal,
            money: { ...deal.money!, supplierReceipt },
          });
          rerender(element());
        },
      };
    },
  },
  {
    path: "the cash SaleDealCockpit",
    mount: () => {
      const element = () => <SaleDealCockpit orgId={ORG} saleId={SALE} />;
      stubs.queryResults.set("sales:dealCockpit", cashDirectDeal());
      const { rerender } = render(element());
      return {
        rerender: () => rerender(element()),
        withdrawClaim: () => {
          const deal = cashDirectDeal();
          stubs.queryResults.set("sales:dealCockpit", {
            ...deal,
            money: { ...deal.money!, parties: [SUPPLIER_IS_OWED] },
          });
          rerender(element());
        },
        serveSupplierReceipt: (supplierReceipt: SupplierReceiptActionability) => {
          const deal = cashDirectDeal();
          stubs.queryResults.set("sales:dealCockpit", {
            ...deal,
            money: { ...deal.money!, supplierReceipt },
          });
          rerender(element());
        },
      };
    },
  },
];

describe.each(PATHS)("$path offers the supplier settlement only to a caller who may record it", ({ mount }) => {
  test("a VIEW_FINANCE + VIEW_SALES custom role WITHOUT MANAGE_FINANCE sees no action and can open no dialog", () => {
    stubs.membership = FINANCE_READER;
    mount();

    // The claim itself is on screen — this role may read it...
    expect(screen.getByText("FactSupplier")).toBeTruthy();
    expect(screen.getByText("PositionOwedToDealership")).toBeTruthy();
    // ...but the action the server would refuse is absent, not merely disabled.
    expect(settleButton()).toBeNull();
    expect(screen.queryByText("SettleSupplierTitle")).toBeNull();
  });

  test("while the membership is still loading the action is withheld", () => {
    stubs.membership = undefined;
    mount();
    expect(settleButton()).toBeNull();
  });

  test("a caller holding MANAGE_FINANCE sees the action and opens the receipt dialog", () => {
    stubs.membership = FINANCE_MANAGER;
    mount();

    const button = settleButton();
    expect(button).not.toBeNull();
    fireEvent.click(button!);
    expect(screen.getByText("SettleSupplierTitle")).toBeTruthy();
  });

  test("an unqualified OWNER name does not grant supplier settlement", () => {
    stubs.membership = { roleName: "OWNER", isSystemOwnerRole: false, permissions: [] };
    mount();
    expect(settleButton()).toBeNull();
  });

  test("a qualified owner receives the action through the resolved permission list", () => {
    stubs.membership = { roleName: "OWNER", isSystemOwnerRole: true, permissions: [...ALL_PERMISSIONS] };
    mount();
    expect(settleButton()).not.toBeNull();
  });
});

/**
 * Authority is LIVE. The membership query can resolve or be revoked while the
 * receipt form is open, and the deal can stop being settle-able under it (the
 * route changed, the claim was collected elsewhere). A dialog that stayed open
 * would carry a submit the server refuses — and the operator would learn that
 * only after typing the amount. The open dialog must go, on both paths, the
 * moment the capability does.
 */
describe.each(PATHS)("$path closes an open supplier settlement the moment authority is lost", ({ mount }) => {
  function openAsManager() {
    stubs.membership = FINANCE_MANAGER;
    const tree = mount();
    fireEvent.click(settleButton()!);
    expect(screen.getByText("SettleSupplierTitle")).toBeTruthy();
    return tree;
  }

  test("authorized → membership WITHOUT MANAGE_FINANCE: the dialog is gone and the action with it", () => {
    const tree = openAsManager();
    stubs.membership = FINANCE_READER;
    tree.rerender();
    expect(screen.queryByText("SettleSupplierTitle")).toBeNull();
    expect(settleButton()).toBeNull();
  });

  test("authorized → membership LOADING again: the dialog is gone, not held open on a stale grant", () => {
    const tree = openAsManager();
    stubs.membership = undefined;
    tree.rerender();
    expect(screen.queryByText("SettleSupplierTitle")).toBeNull();
    expect(settleButton()).toBeNull();
  });

  test("authorized → the deal no longer has a claim to settle: the dialog is gone", () => {
    const tree = openAsManager();
    tree.withdrawClaim();
    expect(screen.queryByText("SettleSupplierTitle")).toBeNull();
    expect(settleButton()).toBeNull();
  });

  test("regaining authority does not silently re-open the form the operator never re-requested", () => {
    const tree = openAsManager();
    stubs.membership = FINANCE_READER;
    tree.rerender();
    stubs.membership = FINANCE_MANAGER;
    tree.rerender();
    expect(settleButton()).not.toBeNull();
    expect(screen.queryByText("SettleSupplierTitle")).toBeNull();
  });
});

/**
 * A DISPUTED claim is still OWED_TO_DEALERSHIP — the money is genuinely owed,
 * the two sides just disagree about it — and `recordReceipt` refuses it on
 * sight. The screen used to offer "Settle supplier" from the position alone, so
 * a fully authorized operator was handed a form whose submit could only fail.
 * The SERVER now says whether the receipt may be recorded, beside the position;
 * the position stays truthful and the action follows the verdict — including
 * when the dispute is raised while the form is open.
 */
describe.each(PATHS)("$path withholds the settlement on a DISPUTED claim, and says why", ({ mount }) => {
  const DISPUTED = { actionable: false, reason: "CLAIM_DISPUTED" } as const;

  test("served disputed from the start: the position is still owed, no action, guidance instead", () => {
    stubs.membership = FINANCE_MANAGER;
    const tree = mount();
    tree.serveSupplierReceipt(DISPUTED);

    // The obligation is not rewritten to hide the button...
    expect(screen.getByText("PositionOwedToDealership")).toBeTruthy();
    // ...the button the server would refuse is absent, not merely disabled...
    expect(settleButton()).toBeNull();
    expect(screen.queryByText("SettleSupplierTitle")).toBeNull();
    // ...and the tile says what to do about it.
    expect(screen.getByRole("status").textContent).toBe("SupplierClaimDisputedGuidance");
  });

  test("positive control: the same deal served actionable offers the action and no guidance", () => {
    stubs.membership = FINANCE_MANAGER;
    const tree = mount();
    tree.serveSupplierReceipt({ actionable: true });
    expect(settleButton()).not.toBeNull();
    expect(screen.queryByText("SupplierClaimDisputedGuidance")).toBeNull();
  });

  test("open → disputed while the form is open: the dialog unmounts and the action goes with it", () => {
    stubs.membership = FINANCE_MANAGER;
    const tree = mount();
    fireEvent.click(settleButton()!);
    expect(screen.getByText("SettleSupplierTitle")).toBeTruthy();

    tree.serveSupplierReceipt(DISPUTED);
    expect(screen.queryByText("SettleSupplierTitle")).toBeNull();
    expect(settleButton()).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("SupplierClaimDisputedGuidance");
  });

  test("lifting the dispute restores the action without re-opening the form nobody re-requested", () => {
    stubs.membership = FINANCE_MANAGER;
    const tree = mount();
    fireEvent.click(settleButton()!);
    tree.serveSupplierReceipt(DISPUTED);
    tree.serveSupplierReceipt({ actionable: true });
    expect(settleButton()).not.toBeNull();
    expect(screen.queryByText("SettleSupplierTitle")).toBeNull();
  });

  test("a non-dispute refusal withholds the action silently, and MANAGE_FINANCE cannot override it", () => {
    stubs.membership = { roleName: "OWNER", isSystemOwnerRole: true, permissions: [...ALL_PERMISSIONS] };
    const tree = mount();
    tree.serveSupplierReceipt({ actionable: false, reason: "CLAIM_NOT_OPEN" });
    expect(settleButton()).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });
});

/**
 * SCRUM-444 F3: a deposit request waiting on the deal is shown IN the cockpit,
 * where an accountant finalizing the deal actually is. Deciders get the
 * controls; everyone else gets a read-only line naming who has to act.
 */
describe("a pending deposit request on the financed cockpit", () => {
  const pending = [
    {
      _id: "req_1" as Id<"depositRequests">,
      amount: 1500,
      currency: "JOD",
      requestedBy: "user_1" as Id<"users">,
      requestedAt: 1,
    },
  ];
  const mountWithPending = () => {
    stubs.queryResults.set("dealWorkspace:financedDealCockpit", {
      ...financedDirectDeal(),
      pendingDepositRequests: pending,
    });
    render(<DealCockpit orgId={ORG} applicationId={APP} />);
  };

  test("a confirmer sees the request with confirm and reject at hand", () => {
    stubs.membership = {
      roleName: "Accountant",
      permissions: [...FINANCE_READER.permissions, PERMISSIONS.CONFIRM_FINANCE_DISBURSEMENT],
    };
    mountWithPending();
    expect(screen.getByTestId("deal-pending-deposit-requests")).toBeTruthy();
    expect(screen.getByTestId("deposit-request-confirm-open")).toBeTruthy();
    expect(screen.getByTestId("deposit-request-reject-open")).toBeTruthy();
    expect(screen.queryByTestId("deal-pending-deposit-readonly")).toBeNull();
  });

  test("anyone else sees a read-only line and no controls", () => {
    stubs.membership = FINANCE_READER;
    mountWithPending();
    expect(screen.getByTestId("deal-pending-deposit-requests")).toBeTruthy();
    expect(screen.getByTestId("deal-pending-deposit-readonly")).toBeTruthy();
    expect(screen.queryByTestId("deposit-request-confirm-open")).toBeNull();
  });

  test("no block at all when nothing is waiting", () => {
    stubs.membership = FINANCE_READER;
    stubs.queryResults.set("dealWorkspace:financedDealCockpit", {
      ...financedDirectDeal(),
      pendingDepositRequests: [],
    });
    render(<DealCockpit orgId={ORG} applicationId={APP} />);
    expect(screen.queryByTestId("deal-pending-deposit-requests")).toBeNull();
  });
});
