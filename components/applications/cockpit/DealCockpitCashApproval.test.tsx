/**
 * SCRUM-455 PR 2, B1 and Seat 1 follow-up 1: a cash deal under review, approved from the cockpit.
 *
 * `updateStatus(APPROVED)` refuses the deal's own salesperson unless the caller is the system OWNER, not impersonated,
 * and the deal's mode is exactly CASH (owner ruling c26609, convex/domains/deal/applicationStatus.ts:342-346). A cash
 * deal's dialog offers only the approval (no rejection), so the step is gated on the approve permission and on that rule:
 * otherwise the caller opens a dialog with nothing they can choose.
 *
 * A CONTAINER test, in the shape of `DealCockpitReviewParity.test.tsx`: `DealCockpit` is rendered with the Convex hooks
 * mocked per function, so the real hook (`useOwnDealApproval`), workflow and dialog decide.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Id } from "../../../convex/_generated/dataModel";

vi.mock("@/components/providers/LanguageProvider", () => ({
  useLanguage: () => ({ t: (key: string) => key, isRtl: false, locale: "en" }),
}));

vi.mock("@/hooks/useCurrency", () => ({
  useCurrency: () => ({ code: "JOD", symbol: "JD", displayLabel: "Jordanian Dinar", format: (n: number) => `JD ${n}`, scale: 3 }),
}));

const stubs = vi.hoisted(() => ({
  queryResults: new Map<string, unknown>(),
  permissions: new Set<string>(),
  mutationCalls: new Map<string, unknown[]>(),
  membershipUserId: "user_owner",
  /** `usePermissions().isOwner`: the caller's role is the qualified system owner. */
  isOwner: false,
}));

vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({
    hasPermission: (permission: string) => stubs.permissions.has(permission),
    isLoading: false,
    membership: { userId: stubs.membershipUserId },
    isOwner: stubs.isOwner,
  }),
}));

vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQueries: (queries: Record<string, { query: never }>) =>
      Object.fromEntries(
        Object.entries(queries).map(([key, { query }]) => [key, stubs.queryResults.get(getFunctionName(query))]),
      ),
    useQuery: (reference: never, args: unknown) =>
      args === "skip" ? undefined : stubs.queryResults.get(getFunctionName(reference)),
    useMutation: (reference: never) => {
      const name = getFunctionName(reference);
      return async (args: unknown) => {
        stubs.mutationCalls.set(name, [...(stubs.mutationCalls.get(name) ?? []), args]);
        return null;
      };
    },
  };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));

vi.mock("@/components/ui/sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { DealCockpit } from "./DealCockpit";
import { PERMISSIONS } from "@/convex/utils/permissions";
import { toast } from "@/components/ui/sonner";

const { queryResults, permissions, mutationCalls } = stubs;
const ORG = "org1" as Id<"organizations">;
const APP = "app_2048" as Id<"financeApplications">;
const IMPERSONATION_QUERY = "adminImpersonation:getMyActiveImpersonation";

const cashStages = [
  { key: "APPLICATION", state: "COMPLETE", authority: "DEALER" },
  { key: "CREDIT_DECISION", state: "NOT_APPLICABLE", authority: "MIRROR" },
  { key: "APPRAISAL", state: "NOT_APPLICABLE", authority: "MIRROR" },
  { key: "APPROVED_PURCHASE", state: "NOT_APPLICABLE", authority: "MIRROR" },
  { key: "DELIVERY_ACTIONS", state: "NOT_APPLICABLE", authority: "DEALER" },
  { key: "DISBURSEMENT", state: "NOT_APPLICABLE", authority: "MIRROR" },
  { key: "HANDOVER", state: "CURRENT", authority: "DEALER" },
  { key: "SETTLEMENT", state: "PENDING", authority: "DEALER" },
];

beforeEach(() => {
  queryResults.set("applications:listDisbursementBankOptions", { needsBank: false, banks: [] });
  queryResults.set("dealUnwind:unwindStatus", {
    unwindId: null, status: null, step: null, startedAt: null,
    eligibility: { canStart: false, canForwardReturn: false, canFinish: false, canAbandon: false },
    refusals: {}, evidence: null,
  });
});

afterEach(() => {
  cleanup();
  queryResults.clear();
  permissions.clear();
  mutationCalls.clear();
  stubs.membershipUserId = "user_owner";
  stubs.isOwner = false;
});

function arrangeCashDeal({
  owner = true,
  ownDeal = true,
  // null = no mode recorded (an explicit `undefined` would fall back to this default).
  mode = "CASH" as string | null,
  // "LOADING" = the impersonation read has not answered; null = no impersonation session.
  impersonation = null as unknown,
  approve = true,
  review = true,
} = {}) {
  stubs.isOwner = owner;
  if (approve) permissions.add(PERMISSIONS.APPROVE_FINANCE_APPLICATION);
  if (review) permissions.add(PERMISSIONS.REVIEW_FINANCE_APPLICATION);
  if (impersonation !== "LOADING") queryResults.set(IMPERSONATION_QUERY, impersonation);
  queryResults.set("dealWorkspace:financedDealCockpit", {
    dealKind: "FINANCED", dealRef: APP, applicationId: APP, saleId: null, canonicalSaleId: null,
    status: "UNDER_REVIEW", createdAt: Date.UTC(2026, 11, 1), updatedAt: Date.UTC(2026, 11, 2),
    customer: { id: "c1", name: "Sami Khalil", phone: "" },
    vehicle: { id: "v1", label: "Kia K5 2022", vin: "KNAGT41", consigned: false, supplierName: "" },
    salespersonName: "Owner", financeCompanyName: "",
    settlementAdviceRequiresReconciliation: false, settlementAdviceDiscrepancy: null,
    expectedPaymentRegistered: false, supplierSettlementRouteRequired: false,
    stages: cashStages, documents: [], timeline: [], money: null,
    activeAppraisalProvider: null, pendingDepositResolution: false,
  });
  queryResults.set("applications:get", {
    _id: APP, quoteId: "quote_1", status: "UNDER_REVIEW",
    salespersonId: ownDeal ? "user_owner" : "user_sales",
    economicsCurrency: "JOD", hasExternalFinancier: false, canSettleDirectToSupplier: false, directRouteRefusal: null,
    quoteModeAtSubmission: mode ?? undefined,
    quote: { vehiclePrice: 17000, mode: mode ?? undefined },
    vehicle: { sourceType: "OWNED" }, deposits: [],
  });
  render(<DealCockpit orgId={ORG} applicationId={APP} />);
}

const focusRow = () => screen.getByTestId("deal-next-step");

describe("a cash deal's approval — who the server lets approve it", () => {
  test("a genuine owner approves their own CASH deal: the step opens, Approve is enabled, updateStatus(APPROVED) is sent", async () => {
    arrangeCashDeal();
    fireEvent.click(within(focusRow()).getByRole("button", { name: "ApproveCashDealAction" }));
    const approve = screen.getByTestId("credit-decision-APPROVED") as HTMLButtonElement;
    expect(approve.disabled).toBe(false);
    fireEvent.click(approve);
    fireEvent.click(screen.getByRole("button", { name: "CashDealApproveConfirm" }));
    await waitFor(() => expect(mutationCalls.get("applications:updateStatus")).toHaveLength(1));
    expect(mutationCalls.get("applications:updateStatus")![0]).toEqual({ orgId: ORG, applicationId: APP, status: "APPROVED" });
  });

  test.each([
    ["a Manager on their own deal", { owner: false }],
    ["an owner on their own deal with no recorded mode", { mode: null }],
    ["an impersonated owner session", { impersonation: { targetName: "Owner", expiresAt: 0 } }],
    ["an owner whose impersonation state is still loading", { impersonation: "LOADING" }],
  ] as const)("%s is told who approves it, gets no button, and sends nothing", (_case, setup) => {
    arrangeCashDeal(setup);
    expect(within(focusRow()).queryByRole("button")).toBeNull();
    expect(within(focusRow()).getByText("CashDealOwnDeal")).toBeTruthy();
    expect(mutationCalls.size).toBe(0);
  });

  test("a Manager approves another salesperson's cash deal", () => {
    arrangeCashDeal({ owner: false, ownDeal: false });
    fireEvent.click(within(focusRow()).getByRole("button", { name: "ApproveCashDealAction" }));
    expect((screen.getByTestId("credit-decision-APPROVED") as HTMLButtonElement).disabled).toBe(false);
  });

  test("a reviewer without the approve permission is told a Manager approves it, not handed an empty dialog", () => {
    arrangeCashDeal({ owner: false, ownDeal: false, approve: false });
    expect(within(focusRow()).queryByRole("button")).toBeNull();
    expect(within(focusRow()).getByText("CashDealApproveNeedsPermission")).toBeTruthy();
  });
});

describe("SCRUM-1099: the cash deal's cockpit names no lender step", () => {
  test("the cockpit's rail draws none of the four lender stages on a cash deal", () => {
    arrangeCashDeal({ owner: false, ownDeal: false });
    const rail = screen.getByTestId("deal-stage-rail");
    for (const key of ["CREDIT_DECISION", "APPRAISAL", "APPROVED_PURCHASE", "DISBURSEMENT"]) {
      expect(within(rail).queryByTestId(`deal-stage-node-${key}`), key).toBeNull();
    }
    expect(within(rail).getAllByRole("button").map((node) => node.dataset.testid)).toEqual([
      "deal-stage-node-APPLICATION",
      "deal-stage-node-DELIVERY_ACTIONS",
      "deal-stage-node-HANDOVER",
      "deal-stage-node-SETTLEMENT",
    ]);
  });

  test("approving a cash deal from the cockpit toasts the deal wording", async () => {
    vi.mocked(toast.success).mockClear();
    arrangeCashDeal({ owner: false, ownDeal: false });
    fireEvent.click(within(focusRow()).getByRole("button", { name: "ApproveCashDealAction" }));
    fireEvent.click(screen.getByTestId("credit-decision-APPROVED"));
    fireEvent.click(screen.getByRole("button", { name: "CashDealApproveConfirm" }));
    await waitFor(() => expect(mutationCalls.get("applications:updateStatus")).toHaveLength(1));
    // The stubbed read model never changes, so the held outcome is said when the cockpit leaves the screen.
    await act(async () => {});
    cleanup();
    expect(toast.success).toHaveBeenCalledWith("CashDealApprovedSuccess");
    expect(toast.success).not.toHaveBeenCalledWith("AppApprovedSuccess");
  });
});
