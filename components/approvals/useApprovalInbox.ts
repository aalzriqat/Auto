import { useCallback, useRef, useState } from "react";
import { useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import { useCommandIdentity } from "@/hooks/useCommandIdentity";
import { getCodedErrorMessage, isConvexError } from "@/lib/errors";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { useCurrency } from "@/hooks/useCurrency";
import { toast } from "@/components/ui/sonner";
import type { PaymentMethod } from "@/components/payments/PaymentMethodSelect";
import type { Id } from "@/convex/_generated/dataModel";
import type { Batch } from "./ApprovalSources";
import {
  kinds,
  type Access,
  type Kind,
  type Item,
  type Receipt,
  type Decision,
} from "./requests";

type Input = {
  note: string;
  method?: PaymentMethod;
  bankAccountId?: Id<"bankAccounts">;
};
type View = "pending" | "history" | Decision;
export function useApprovalInbox({ orgId, deposits, approve }: Access) {
  const { t, locale } = useLanguage();
  const { code } = useCurrency();
  const [batches, setBatches] = useState<Partial<Record<Kind, Batch>>>({});
  const publish = useCallback(
    (kind: Kind, batch: Batch) =>
      setBatches((prev) => ({ ...prev, [kind]: batch })),
    [],
  );
  const enabled = kinds.filter((k) => (k === "deposit" ? deposits : approve));
  const loading = enabled.some((k) => !batches[k] || batches[k]?.loading);
  const partial = enabled.some(
    (k) => batches[k]?.failed || batches[k]?.more || batches[k]?.capped,
  );
  const [history, record] = useState<Receipt[]>([]);
  const [view, setView] = useState<View>("pending");
  const [kind, setKind] = useState<Kind | "all">("all");
  const [search, setSearch] = useState("");
  const [oldest, setOldest] = useState(true);
  const [selection, select] = useState<Item>();
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState<
    Record<string, { status: Decision; note: string }>
  >({});
  const command = useCommandIdentity();
  const respondToApproval = useMutation(api.approvals.respondToApproval);
  const refund = useMutation(
    api.retainedCreditRefunds.respondToRetainedCreditRefund,
  );
  const confirm = useMutation(api.depositRequests.confirm);
  const reject = useMutation(api.depositRequests.reject);
  const balance = useMutation(
    api.cashSaleBalanceApprovals.decideBalanceApproval,
  );
  const noCosts = useMutation(api.cashDealCloseout.confirmNoCosts);

  const pending = enabled
    .flatMap((k) => batches[k]?.items ?? [])
    .filter(
      (i) =>
        !history.some(
          (h) =>
            h.item.id === i.id &&
            (i.kind !== "cost" ||
              h.item.kind !== "cost" ||
              h.item.row.confirmVersion === i.row.confirmVersion),
        ),
    );
  const active =
    selection &&
    pending.find(
      (i) =>
        i.id === selection.id &&
        i.kind === selection.kind &&
        (i.kind !== "cost" ||
          selection.kind !== "cost" ||
          i.row.confirmVersion === selection.row.confirmVersion),
    );
  const needle = search.trim().toLowerCase();
  const matches = (i: Item) =>
    (kind === "all" || kind === i.kind) &&
    [i.title, i.detail, i.note, i.by, t("Inbox" + i.kind)].some((s) =>
      s?.toLowerCase().includes(needle),
    );
  const rows = pending
    .filter(matches)
    .sort((a, b) =>
      oldest ? (a.at ?? 0) - (b.at ?? 0) : (b.at ?? 0) - (a.at ?? 0),
    );
  const receipts = history.filter(
    (h) => matches(h.item) && (view === "history" || view === h.status),
  );
  function open(item?: Item) {
    if (lock.current) return;
    setError("");
    toast.dismiss?.("approval-result");
    select(item);
  }
  async function commit(item: Item, status: Decision, input: Input) {
    if (
      lock.current ||
      item !== active ||
      item.blocked ||
      (status === "APPROVED" && item.paused)
    )
      return;
    if (item.kind === "deposit" ? !deposits : !approve) return;
    const note = input.note.trim();
    const yes = status === "APPROVED";
    const frozen = retry[item.id];
    if (frozen && (frozen.status !== status || frozen.note !== note)) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      switch (item.kind) {
        case "profit":
          await respondToApproval({ orgId, requestId: item.row._id, status });
          break;
        case "cost":
          if (!yes || !Number.isSafeInteger(item.row.confirmVersion)) return;
          await noCosts({
            orgId,
            applicationId: item.row.applicationId,
            expectedVersion: item.row.confirmVersion,
          });
          break;
        case "deposit": {
          const requestId = item.row._id;
          if (yes) {
            const { method, bankAccountId } = input;
            if (!method) return;
            const amount = item.row.amount;
            const intent = `confirm-deposit-request:${requestId}:${amount}:${method}:${bankAccountId ?? ""}`;
            await confirm({
              orgId,
              requestId,
              amount,
              method,
              bankAccountId,
              idempotencyKey: command.for(intent),
            });
            command.retire(intent);
          } else {
            if (!note) return;
            await reject({ orgId, requestId, reason: note });
          }
          break;
        }
        case "refund": {
          const requestId = item.row._id;
          const intent = `retained-refund-decide:${requestId}:${status}`;
          await refund({
            orgId,
            requestId,
            status,
            idempotencyKey: command.for(intent),
          });
          command.retire(intent);
          break;
        }
        case "balance": {
          if (!yes && !note) return;
          const approvalId = item.row.approvalId;
          const intent = `cash-balance-decide:${approvalId}:${status}`;
          try {
            await balance({
              orgId,
              approvalId,
              status,
              decisionNotes: note || undefined,
              idempotencyKey: command.for(intent),
            });
            command.retire(intent);
          } catch (e) {
            if (isConvexError(e)) {
              command.retire(intent);
              setRetry((prev) => {
                const next = { ...prev };
                delete next[item.id];
                return next;
              });
            } else
              setRetry((prev) => ({ ...prev, [item.id]: { status, note } }));
            throw e;
          }
          break;
        }
      }
      const receipt = {
        item,
        status,
        time: Date.now(),
        note:
          item.kind === "balance" || (!yes && item.kind === "deposit")
            ? note
            : undefined,
      };
      record((prev) => [receipt, ...prev]);
      select(undefined);
      toast.success(t(yes ? "ApprovalApprovedMsg" : "ApprovalRejectedMsg"), {
        id: "approval-result",
        position: "top-center",
        duration: 2500,
        description: item.title,
      });
    } catch (e) {
      const message = getCodedErrorMessage(e, t) ?? t("InboxSaveFailed");
      setError(message);
      toast.error(message, { id: "approval-result", position: "top-center" });
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return {
    orgId,
    t,
    locale,
    code,
    enabled,
    batches,
    publish,
    loading,
    partial,
    history,
    view,
    setView,
    kind,
    setKind,
    search,
    setSearch,
    oldest,
    setOldest,
    rows,
    receipts,
    pending,
    open,
    active,
    busy,
    error,
    commit,
    retry,
  };
}
export type Inbox = ReturnType<typeof useApprovalInbox>;
