"use client";

import type { Id } from "@/convex/_generated/dataModel";
import { MoneySurfaceErrorBoundary } from "@/components/accounting/MoneySurfaceErrorBoundary";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { CashBalanceApprovalSection } from "./CashBalanceApprovalSection";
import { CashNoCostCloseout } from "./CashNoCostCloseout";

/**
 * The deal cockpit's `noCostCloseout` slot (inside the closing checklist): the no-cost closeout (unchanged) and, on a cash
 * application, the unpaid-balance approval (SCRUM-968). Each read sits behind its own error boundary, so one failing never
 * hides the other or the checklist. Which of the two appear is the cockpit's permission decision (`noCost`,
 * `cashBalance`). The balance approval's promised date is the application's expected payment date, so "register promised
 * date" opens the cockpit's existing register-expected-payment dialog, offered only to a caller who may register it.
 * `mayRequest` (create:finance_application) says who could request while the switch is dark, when the server's own
 * `canRequest` is false for everyone.
 */
export function DealCashCloseouts({
  orgId, applicationId, noCost, cashBalance, canRegisterPayment, mayRequest, openPayment,
}: Readonly<{
  orgId: Id<"organizations">;
  applicationId: Id<"financeApplications">;
  noCost: boolean;
  cashBalance: boolean;
  canRegisterPayment: boolean;
  mayRequest: boolean;
  openPayment: (open: boolean) => void;
}>) {
  const { t } = useLanguage();
  return (
    <>
      {noCost && (
        <MoneySurfaceErrorBoundary key={applicationId} fallback={<p role="status">{t("CashNoCostUnavailable")}</p>}>
          <CashNoCostCloseout orgId={orgId} applicationId={applicationId} t={t} />
        </MoneySurfaceErrorBoundary>
      )}
      {cashBalance && (
        <CashBalanceApprovalSection orgId={orgId} applicationId={applicationId} mayRequest={mayRequest}
          onRegisterPromisedDate={canRegisterPayment ? () => openPayment(true) : undefined} />
      )}
    </>
  );
}
