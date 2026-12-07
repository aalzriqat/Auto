/**
 * SCRUM-455: a cash deal has no credit-decision stage (the server marks it NOT_APPLICABLE), yet it is still reviewed and approved by
 * `updateStatus`. Before approval its live stage is the handover, and the cockpit must offer review and approval ON that stage;
 * a financed deal keeps them on CREDIT_DECISION.
 */
import { describe, expect, test, vi } from "vitest";
import { buildEarlyDealStep, NO_EARLY_STEP } from "./dealEarlyWorkflow";

const cashStages = [
  { key: "CREDIT_DECISION", state: "NOT_APPLICABLE" },
  { key: "APPRAISAL", state: "NOT_APPLICABLE" },
  { key: "APPROVED_PURCHASE", state: "NOT_APPLICABLE" },
  { key: "DISBURSEMENT", state: "NOT_APPLICABLE" },
  { key: "HANDOVER", state: "CURRENT" },
];

function step(
  status: string,
  stages: unknown[],
  liveKey: string,
  allowed = true,
  { approve = allowed, review = allowed, selfApprovalRefused = false } = {},
) {
  return buildEarlyDealStep({
    deal: { status, stages, money: null } as never,
    app: undefined,
    liveStage: { key: liveKey, state: "CURRENT" } as never,
    isOwnDeal: selfApprovalRefused,
    selfApprovalRefused,
    canApproveApplication: approve,
    canReviewApplication: review,
    canViewApplications: true,
    documentsIncomplete: false,
    openGap: vi.fn(),
    recordCreditStatus: vi.fn(),
    openCredit: vi.fn(),
  });
}

describe("the cash deal's early steps", () => {
  test("pending: mark under review, offered on the handover stage", () => {
    expect(step("PENDING_DOCS", cashStages, "HANDOVER")).toMatchObject({ stageKey: "HANDOVER", actionKey: "MarkUnderReview" });
  });
  test("under review: the approval dialog, on the handover stage, named as a cash approval", () => {
    expect(step("UNDER_REVIEW", cashStages, "HANDOVER")).toMatchObject({ stageKey: "HANDOVER", actionKey: "ApproveCashDealAction" });
  });
  test("a caller who may not act is told who reviews or approves a cash deal, not who records a lender's decision", () => {
    expect(step("PENDING_DOCS", cashStages, "HANDOVER", false)).toMatchObject({ unavailableReasonKey: "CashDealDecisionNeedsPermission" });
    expect(step("UNDER_REVIEW", cashStages, "HANDOVER", false)).toMatchObject({ unavailableReasonKey: "CashDealApproveNeedsPermission" });
  });
  // Seat 1 follow-up 1: a cash deal's dialog offers only the approval, so a reviewer without the approve permission would
  // open a dialog with nothing to choose. The step says who approves instead.
  test("under review, a cash deal's approval is gated on the approve permission, not on review", () => {
    expect(step("UNDER_REVIEW", cashStages, "HANDOVER", true, { approve: false, review: true })).toMatchObject({
      actionKey: "ApproveCashDealAction",
      unavailableReasonKey: "CashDealApproveNeedsPermission",
    });
    expect(step("UNDER_REVIEW", cashStages, "HANDOVER", true, { approve: true, review: false })).toMatchObject({
      actionKey: "ApproveCashDealAction",
      unavailableReasonKey: undefined,
    });
  });
  test("under review, a cash deal the server will not let this caller self-approve says who approves it instead", () => {
    expect(step("UNDER_REVIEW", cashStages, "HANDOVER", true, { selfApprovalRefused: true })).toMatchObject({
      actionKey: "ApproveCashDealAction",
      unavailableReasonKey: "CashDealOwnDeal",
    });
  });
  test("a financed deal still offers the decision to a reviewer, who may record a rejection", () => {
    const financed = cashStages.map((s) => ({ ...s, state: s.key === "CREDIT_DECISION" ? "CURRENT" : "PENDING" }));
    expect(step("UNDER_REVIEW", financed, "CREDIT_DECISION", true, { approve: false, review: true, selfApprovalRefused: true })).toMatchObject({
      actionKey: "RecordCreditDecisionAction",
      unavailableReasonKey: undefined,
    });
  });
  test("a financed deal keeps the finance company's action and reason", () => {
    const financed = cashStages.map((s) => ({ ...s, state: s.key === "CREDIT_DECISION" ? "CURRENT" : "PENDING" }));
    expect(step("UNDER_REVIEW", financed, "CREDIT_DECISION")).toMatchObject({ actionKey: "RecordCreditDecisionAction" });
    expect(step("UNDER_REVIEW", financed, "CREDIT_DECISION", false)).toMatchObject({ unavailableReasonKey: "CreditDecisionNeedsPermission" });
  });
  test("approved: no early step, so the handover action renders", () => {
    expect(step("APPROVED", cashStages, "HANDOVER")).toBe(NO_EARLY_STEP);
  });
  test("a financed deal keeps the step on CREDIT_DECISION", () => {
    const financed = cashStages.map((s) => ({ ...s, state: s.key === "CREDIT_DECISION" ? "CURRENT" : "PENDING" }));
    expect(step("PENDING_DOCS", financed, "CREDIT_DECISION")).toMatchObject({ stageKey: "CREDIT_DECISION", actionKey: "MarkUnderReview" });
  });
});