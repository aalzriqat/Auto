"use client";

import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { MoneySurfaceErrorBoundary } from "@/components/accounting/MoneySurfaceErrorBoundary";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { CashBalanceApprovalPanel } from "./CashBalanceApprovalPanel";

type SectionProps = Readonly<{
  orgId: Id<"organizations">;
  applicationId: Id<"financeApplications">;
  /** Opens the cockpit's register-expected-payment dialog; absent when the caller may not register it. */
  onRegisterPromisedDate?: () => void;
  /** The caller holds create:finance_application, so could request once the switch is on. */
  mayRequest?: boolean;
}>;

/**
 * SCRUM-968: the cash deal's unpaid-balance approval as mounted in the deal cockpit's closing checklist. Reads
 * cashBalanceViews.cashBalanceApplicationView, which the server authorizes like the deal cockpit (view:sales). The cockpit
 * mounts this only for a caller holding view:sales on a cash application (components may not import the permission
 * table; the mounting parent decides, as HeldCommissionsPanel's page does), so the query is never asked of someone it
 * would refuse. A read that still fails degrades to this section's own alert (MoneySurfaceErrorBoundary), leaving the rest
 * of the cockpit working. Nothing is shown for an application the server does not report (another organisation's) or one
 * with neither cash terms nor an approval. Precedent: CashNoCostCloseout (cash-deal cockpit section in the same slot).
 */
export function CashBalanceApprovalSection(props: SectionProps) {
  const { t } = useLanguage();
  return (
    <MoneySurfaceErrorBoundary key={props.applicationId}
      fallback={<p role="alert" className="text-sm text-destructive">{t("CashBalanceLoadFailed")}</p>}>
      <CashBalanceApprovalRead {...props} />
    </MoneySurfaceErrorBoundary>
  );
}

function CashBalanceApprovalRead({ orgId, applicationId, onRegisterPromisedDate, mayRequest }: SectionProps) {
  const view = useQuery(api.cashBalanceViews.cashBalanceApplicationView, { orgId, applicationId });
  if (view === null) return null;
  if (view !== undefined && view.terms === null && view.latest === null) return null;
  return (
    <CashBalanceApprovalPanel orgId={orgId} view={view} mayRequest={mayRequest}
      onRegisterPromisedDate={onRegisterPromisedDate} />
  );
}
