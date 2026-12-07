"use client";

import { useState } from "react";
import { usePaginatedQuery } from "convex/react";
import { Loader2 } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { Button } from "@/components/ui/button";
import { CashBalanceApprovalDecision, type CashBalanceDecision } from "./CashBalanceApprovalDecision";

/** The server's default page; it clamps any request to 1..50. */
const PAGE_SIZE = 25;

/**
 * SCRUM-968: the approver's inbox of unpaid-balance requests on cash deals, mounted on the Approvals page for
 * `approve:requests` (a default MANAGER holds it without view:finance). Reads cashBalanceViews.listCashBalancePendingApprovals,
 * newest first and cursor-paged, so a queue longer than one page is reached with "Load more" rather than cut off. A
 * failed read throws to the page's error boundary. Each row is a CashBalanceApprovalDecision; a decided row leaves the
 * PENDING list on the next read, so the outcome is kept here as a status line. Precedents:
 * RetainedCreditRefundApprovalQueue, CashNoCostApprovalQueue.
 */
export function CashBalancePendingApprovalsQueue({ orgId }: Readonly<{ orgId: Id<"organizations"> }>) {
  const { t } = useLanguage();
  const [lastDecision, setLastDecision] = useState<CashBalanceDecision | null>(null);
  const { results: rows, status, loadMore } = usePaginatedQuery(
    api.cashBalanceViews.listCashBalancePendingApprovals,
    { orgId },
    { initialNumItems: PAGE_SIZE },
  );

  if (status === "LoadingFirstPage") {
    return (
      <output aria-busy="true" data-testid="cash-balance-approval-loading"
        className="flex items-center gap-2 rounded-lg border p-4 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        {t("CashBalanceQueueLoading")}
      </output>
    );
  }

  return (
    <section className="space-y-3 rounded-lg border border-amber-500/40 p-4"
      aria-label={t("CashBalanceQueueTitle")} data-testid="cash-balance-approval-queue">
      <div className="space-y-1">
        <h3 className="text-sm font-semibold">{t("CashBalanceQueueTitle")}</h3>
        <p className="text-xs text-muted-foreground">{t("CashBalanceQueueDesc")}</p>
      </div>
      {lastDecision && (
        <p role="status" className="text-sm font-medium text-emerald-700 dark:text-emerald-400">
          {t(lastDecision === "APPROVED" ? "CashBalanceApproved" : "CashBalanceRejected")}
        </p>
      )}
      {rows.length === 0 ? (
        // A page can come back short of its size before the end; only the end proves "empty".
        status === "Exhausted" && <p className="text-sm text-muted-foreground">{t("CashBalanceQueueEmpty")}</p>
      ) : (
        <ul className="space-y-3">
          {rows.map((row) => (
            <li key={row.approvalId} data-testid="cash-balance-approval-row" className="min-w-0">
              <CashBalanceApprovalDecision orgId={orgId} row={row} onDecided={setLastDecision} />
            </li>
          ))}
        </ul>
      )}
      {status !== "Exhausted" && (
        <Button type="button" size="sm" variant="outline" disabled={status === "LoadingMore"}
          aria-busy={status === "LoadingMore"} onClick={() => loadMore(PAGE_SIZE)}>
          {status === "LoadingMore" && <Loader2 className="me-2 h-4 w-4 animate-spin" aria-hidden="true" />}
          {t(status === "LoadingMore" ? "CashBalanceQueueLoadingMore" : "CashBalanceQueueLoadMore")}
        </Button>
      )}
    </section>
  );
}
