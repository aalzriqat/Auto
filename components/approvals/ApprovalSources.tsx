import { memo, useLayoutEffect, useState } from "react";
import { useQuery, usePaginatedQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { MoneySurfaceErrorBoundary } from "@/components/accounting/MoneySurfaceErrorBoundary";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { Button } from "@/components/ui/button";
import type { Access, Item, Kind } from "./requests";

export type Batch = {
  items: Item[];
  loading?: boolean;
  failed?: boolean;
  more?: () => void;
  busy?: boolean;
  capped?: boolean;
};
type Publish = (type: Kind, batch: Batch) => void;
type Props = Access & { publish: Publish };

// Keep each subscription behind its own boundary. A refused queue never
// removes another role's work or turns a failed read into an empty result.
function Profit({ orgId, approve, publish }: Props) {
  const rows = useQuery(
    api.approvals.listPendingApprovals,
    approve ? { orgId } : "skip",
  );
  useLayoutEffect(
    () =>
      publish("profit", {
        loading: rows === undefined,
        items: (rows ?? []).map((row) => ({
          kind: "profit",
          row,
          id: row._id,
          title: row.vehicleMakeModel,
          detail: row.vehicleVin,
          by: row.salespersonName,
          at: row.createdAt,
          paused: "vehicleId" in row ? undefined : "InboxUnavailable",
        })),
      }),
    [rows, publish],
  );
  return null;
}
function Deposit({ orgId, deposits, publish }: Props) {
  const rows = useQuery(
    api.depositRequests.listPending,
    deposits ? { orgId } : "skip",
  );
  useLayoutEffect(
    () =>
      publish("deposit", {
        loading: rows === undefined,
        capped: rows?.length === 200,
        items: (rows ?? []).map((row) => ({
          kind: "deposit",
          row,
          id: row._id,
          title: row.customerName,
          detail: row.vehicleLabel,
          by: row.requestedByName,
          at: row.requestedAt,
          note: row.note,
        })),
      }),
    [rows, publish],
  );
  return null;
}
function paging(status: string, loadMore: (n: number) => unknown, n: number) {
  return {
    loading: status === "LoadingFirstPage",
    busy: status === "LoadingMore",
    more:
      status === "CanLoadMore" || status === "LoadingMore"
        ? () => loadMore(n)
        : undefined,
  };
}
function Refund({ orgId, publish }: Props) {
  const { results, status, loadMore } = usePaginatedQuery(
    api.retainedCreditRefunds.listRetainedCreditRefundApprovalQueue,
    { orgId },
    { initialNumItems: 25 },
  );
  useLayoutEffect(() => {
    const available = results.every((r) => r.payoutAvailable);
    publish("refund", {
      ...paging(status, loadMore, 25),
      items: results.map((row) => ({
        kind: "refund",
        row,
        id: row._id,
        title: row.customerName || "—",
        detail: row.sourceChequeLabel,
        by: row.requestedByName,
        at: row.createdAt,
        note: row.reason,
        blocked: row.requestedByMe ? "RefundApprovalOwnRequest" : undefined,
        paused: available ? undefined : "RefundApprovalPaused",
      })),
    });
  }, [publish, results, status, loadMore]);
  return null;
}
function Balance({ orgId, publish }: Props) {
  const { results, status, loadMore } = usePaginatedQuery(
    api.cashBalanceViews.listCashBalancePendingApprovals,
    { orgId },
    { initialNumItems: 25 },
  );
  useLayoutEffect(
    () =>
      publish("balance", {
        ...paging(status, loadMore, 25),
        items: results.map((row) => ({
          kind: "balance",
          row,
          id: row.approvalId,
          title: row.customerName || "—",
          detail: row.vehicleLabel,
          at: row.requestedAt,
          by: row.requestedByName,
          note: row.reason,
          blocked:
            row.decisionMode === "SESSION_REFUSED"
              ? "CashBalanceSessionRefused"
              : row.decisionMode === "OWN_REQUEST"
                ? "CashBalanceOwnRequest"
                : row.decisionMode === "MAY_DECIDE" ||
                    row.decisionMode === "OWNER_SELF"
                  ? undefined
                  : "CashBalanceDecisionUnavailable",
          paused:
            row.approvalAvailable === true
              ? undefined
              : "CashBalanceApprovePaused",
        })),
      }),
    [publish, results, status, loadMore],
  );
  return null;
}
function Cost({ orgId, publish }: Props) {
  const { results, status, loadMore } = usePaginatedQuery(
    api.cashDealCloseout.listPendingNoCostConfirmations,
    { orgId },
    { initialNumItems: 10 },
  );
  useLayoutEffect(
    () =>
      publish("cost", {
        ...paging(status, loadMore, 10),
        items: results.map((row) => ({
          kind: "cost",
          row,
          id: row.applicationId,
          title: row.dealReference,
          blocked: Number.isSafeInteger(row.confirmVersion)
            ? undefined
            : "InboxUnavailable",
        })),
      }),
    [publish, results, status, loadMore],
  );
  return null;
}
const readers = {
  profit: Profit,
  deposit: Deposit,
  refund: Refund,
  balance: Balance,
  cost: Cost,
};
const errors = {
  profit: "InboxLoadFailed",
  deposit: "InboxDepositFailed",
  cost: "CashNoCostQueueLoadFailed",
  refund: "RetainedCreditRefundsLoadFailed",
  balance: "CashBalanceQueueLoadFailed",
};
function Failure({
  kind,
  publish,
  retry,
}: {
  kind: Kind;
  publish: Publish;
  retry: () => void;
}) {
  const { t } = useLanguage();
  useLayoutEffect(
    () => publish(kind, { items: [], failed: true }),
    [publish, kind],
  );
  return (
    <div className="flex items-center gap-3 rounded-xl border p-3 text-sm">
      <p role="alert">{t(errors[kind])}</p>
      <Button size="sm" variant="outline" onClick={retry}>
        {t("QueueRetry")}
      </Button>
    </div>
  );
}
export const Source = memo(function Source({
  kind,
  ...props
}: Props & { kind: Kind }) {
  const [attempt, setAttempt] = useState(0);
  const Reader = readers[kind];
  return (
    <MoneySurfaceErrorBoundary
      key={attempt}
      fallback={
        <Failure
          kind={kind}
          publish={props.publish}
          retry={() => setAttempt((n) => n + 1)}
        />
      }
    >
      <Reader {...props} />
    </MoneySurfaceErrorBoundary>
  );
});
