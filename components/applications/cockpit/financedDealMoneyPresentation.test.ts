/**
 * SCRUM-1067: the dealership confirms the money of a finance company that is not set up ("Other") exactly as it
 * confirms a configured company's. `confirmDisbursement` accepts a manual deal once its letter names the payer
 * (`resolveFinancierLeg`: EXPECTED); the screen offered the step only when `companyId` was set, which a manual deal
 * never has, so a closed manual deal had no way to record that the financier paid.
 */
import { describe, expect, test } from "vitest";
import { buildFinancedDealMoney } from "./financedDealMoneyPresentation";

type Args = Parameters<typeof buildFinancedDealMoney>[0];

// A pinned currency that is neither the organisation's nor any default, so no fallback can pass for it.
const orgCurrency = {
  code: "KWD",
  symbol: undefined,
  displayLabel: "KWD",
  format: (major: number) => `${major} KWD`,
} as unknown as Args["orgCurrency"];

function closedApp(overrides: Record<string, unknown> = {}): Args["app"] {
  return {
    _id: "app_1",
    status: "CLOSED",
    economicsCurrency: "KWD",
    financedSaleNetReceivableMinor: 12_500_000,
    quote: { totalFinancedAmount: 12_500 },
    vehicle: { sourceType: "OWNED" },
    ...overrides,
  } as unknown as Args["app"];
}

function dealWith(disbursementState: string): Args["deal"] {
  return {
    stages: [{ key: "DISBURSEMENT", state: disbursementState, blocker: "AwaitingDisbursement" }],
  } as unknown as Args["deal"];
}

function money(app: Args["app"], deal: Args["deal"]) {
  return buildFinancedDealMoney({
    app,
    deal,
    orgCurrency,
    locale: "en",
    canRecordSupplierRoute: false,
    canConfirmFinanceDisbursement: true,
    t: (key) => key,
  });
}

const MANUAL = { quoteModeAtSubmission: "MANUAL_FINANCE_COMPANY" };

describe("confirming the finance company's payment on a closed deal", () => {
  test("a manual deal whose rail waits on the disbursement offers the confirmation", () => {
    expect(money(closedApp(MANUAL), dealWith("CURRENT")).canConfirmDisbursement).toBe(true);
  });

  test("a configured company's deal still offers it", () => {
    expect(money(closedApp({ companyId: "fc_1" }), dealWith("CURRENT")).canConfirmDisbursement).toBe(true);
  });

  test("a manual deal whose rail says no financier pays offers nothing", () => {
    expect(money(closedApp(MANUAL), dealWith("NOT_APPLICABLE")).canConfirmDisbursement).toBe(false);
  });

  test("a deal with neither a configured nor a manual company offers nothing", () => {
    expect(money(closedApp(), dealWith("CURRENT")).canConfirmDisbursement).toBe(false);
  });

  test("a manual deal settling directly with the supplier offers no dealership receipt", () => {
    const app = closedApp({ ...MANUAL, vehicle: { sourceType: "SOURCED" }, supplierSettlementRoute: "DIRECT_TO_SUPPLIER" });
    expect(money(app, dealWith("CURRENT")).canConfirmDisbursement).toBe(false);
  });

  test("a manual deal pinned to a currency the server cannot settle is withheld with the reason", () => {
    const result = money(closedApp({ ...MANUAL, economicsCurrency: "XYZ" }), dealWith("CURRENT"));
    expect(result.disbursementDenominationBlock).toBeDefined();
    expect(result.canConfirmDisbursement).toBe(false);
  });
});

/**
 * SCRUM-1068 D6: after a set-off the finance company remits G - F, and the receipt door accepts exactly that.
 * The dialog showed and sent the frozen G (`financedSaleNetReceivableMinor`), a guaranteed refusal.
 */
describe("the receipt figure after a set-off (SCRUM-1068 D6)", () => {
  const G = 11_900_000;
  const SET_OFF = 1_200_000;
  function dealServing(financeReceiptDueMinor: number | null | undefined): Args["deal"] {
    return {
      stages: [{ key: "DISBURSEMENT", state: "CURRENT", blocker: "AwaitingDisbursement" }],
      forward: { applies: true, state: "SETTLED", financeReceiptDueMinor },
    } as unknown as Args["deal"];
  }
  const app = () => closedApp({ companyId: "fc_1", financedSaleNetReceivableMinor: G });

  test("SCRUM-1068: the confirm dialog shows and sends G - F once a set-off is on the books", () => {
    const result = money(app(), dealServing(G - SET_OFF));
    expect(result.expectedDisbursementMinor).toBe(10_700_000);
    expect(result.expectedDisbursementLabel).toBe("10,700 KWD");
  });

  test("without a set-off the served figure is G, unchanged", () => {
    const result = money(app(), dealServing(G));
    expect(result.expectedDisbursementMinor).toBe(G);
    expect(result.expectedDisbursementLabel).toBe("11,900 KWD");
  });

  test("a backend that predates the served figure, or a caller it is withheld from, keeps the frozen net", () => {
    expect(money(app(), dealServing(undefined)).expectedDisbursementMinor).toBe(G);
    expect(money(app(), dealServing(null)).expectedDisbursementMinor).toBe(G);
  });
});
