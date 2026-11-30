import type { Doc, Id } from "@/convex/_generated/dataModel";
import { denominationOf, isManualFinanceApplication } from "@/lib/manualFinanceLetter";
import type { ManualFinanceWiring, ManualLetter } from "./manualFinanceLetterActions";
import { useFinancedDealDecision } from "./useFinancedDealDecision";

type DecisionArgs = Parameters<typeof useFinancedDealDecision>[0];

/** The fields of the economics read (`getEconomics().application`) the letter wiring reads. */
export type ManualLetterSource = Readonly<{
  _id: Id<"financeApplications">;
  companyId?: Doc<"financeApplications">["companyId"];
  quoteModeAtSubmission?: Doc<"financeApplications">["quoteModeAtSubmission"];
  manualApproval?: ManualLetter;
  targetSellingAmountMinor?: number;
  economicsCurrency?: string;
  status: string;
  salespersonId?: Id<"users">;
  vehicleHandoverAt?: number;
  finalizedSaleId?: unknown;
  financedSalePlanVersion?: unknown;
}>;

/**
 * SCRUM-1067: the approval-letter wiring for a deal whose finance company is not set up, or undefined for every other
 * deal. Every fact is the server's: "manual" is `isManualFinanceApplication`, the letter is the stored `manualApproval`
 * (withheld below the approval-workflow tier), the sale price is the stored quote price (withheld below the finance
 * tier), the denomination is the canonical one or null. Nothing is defaulted.
 */
export function buildManualFinanceWiring({
  orgId,
  app,
  stages,
  operatorId,
  canEnterLetter,
}: Readonly<{
  orgId: Id<"organizations">;
  app: ManualLetterSource | null;
  stages: ReadonlyArray<Readonly<{ key: string; state: string; blocker?: string }>> | undefined;
  operatorId: Id<"users"> | undefined;
  canEnterLetter: boolean;
}>): ManualFinanceWiring | undefined {
  if (app === null || !isManualFinanceApplication(app)) return undefined;
  const stored = app.manualApproval;
  const purchase = stages?.find((stage) => stage.key === "APPROVED_PURCHASE");
  return {
    orgId,
    applicationId: app._id,
    letter: stored
      ? {
          approvedAmountMinor: stored.approvedAmountMinor,
          financierName: stored.financierName,
          dealerSendsMinor: stored.dealerSendsMinor,
        }
      : null,
    letterRecorded:
      purchase?.state === "COMPLETE" ||
      purchase?.blocker === "GapUnresolved" ||
      purchase?.blocker === "GapNegotiationFailed",
    salePriceMinor: app.targetSellingAmountMinor ?? null,
    denomination: denominationOf(app.economicsCurrency),
    status: app.status,
    closed:
      app.status === "CLOSED" ||
      app.status === "CANCELLED" ||
      app.status === "REJECTED" ||
      app.finalizedSaleId !== undefined ||
      app.financedSalePlanVersion !== undefined,
    handedOver: app.vehicleHandoverAt !== undefined,
    canEnterLetter,
    isOwnDeal: operatorId !== undefined && operatorId === app.salespersonId,
  };
}

/** `useFinancedDealDecision`, with the approval-letter wiring attached when the deal is manual. */
export function useFinancedDealLetterDecision(args: DecisionArgs) {
  const result = useFinancedDealDecision(args);
  const manual = buildManualFinanceWiring({
    orgId: args.orgId,
    app: result.economicsApp,
    stages: args.deal?.stages,
    operatorId: args.operatorId,
    canEnterLetter: !args.permissionsLoading && args.access.approveApplication,
  });
  const financeDecision = result.financeDecision && manual ? { ...result.financeDecision, manual } : result.financeDecision;
  return { ...result, financeDecision };
}
