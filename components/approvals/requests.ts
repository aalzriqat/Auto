import type { FunctionReturnType } from "convex/server";
import type { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  formatExactMinorAmount,
  formatMoneyDisplay,
  moneyDisplayLabel,
} from "@/lib/moneyDisplay";
import {
  Banknote,
  ReceiptText,
  CarFront,
  HandCoins,
  ClipboardCheck,
} from "lucide-react";

export type Access = {
  orgId: Id<"organizations">;
  approve: boolean;
  deposits: boolean;
};
type RecordsByKind = {
  profit: FunctionReturnType<typeof api.approvals.listPendingApprovals>[number];
  deposit: FunctionReturnType<typeof api.depositRequests.listPending>[number];
  cost: FunctionReturnType<
    typeof api.cashDealCloseout.listPendingNoCostConfirmations
  >["page"][number];
  refund: FunctionReturnType<
    typeof api.retainedCreditRefunds.listRetainedCreditRefundApprovalQueue
  >["page"][number];
  balance: FunctionReturnType<
    typeof api.cashBalanceViews.listCashBalancePendingApprovals
  >["page"][number];
};
export type Kind = keyof RecordsByKind;
export const kinds: Kind[] = ["profit", "deposit", "refund", "balance", "cost"];
export const icons = {
  profit: CarFront,
  deposit: Banknote,
  refund: HandCoins,
  balance: ReceiptText,
  cost: ClipboardCheck,
};
export const colors = {
  profit: "bg-indigo-500/10 text-indigo-700 dark:text-indigo-300",
  deposit: "bg-teal-500/10 text-teal-700 dark:text-teal-300",
  refund: "bg-violet-500/10 text-violet-700 dark:text-violet-300",
  balance: "bg-amber-500/10 text-amber-800 dark:text-amber-300",
  cost: "bg-sky-500/10 text-sky-700 dark:text-sky-300",
};
export type Item = {
  [K in Kind]: {
    kind: K;
    row: RecordsByKind[K];
    id: string;
    at?: number;
    by?: string | null;
    title: string;
    detail?: string | null;
    note?: string | null;
    blocked?: string;
    paused?: string;
  };
}[Kind];
export type Decision = "APPROVED" | "REJECTED";
export type Receipt = {
  item: Item;
  status: Decision;
  time: number;
  note?: string;
};
export function dateText(at: number | undefined, locale: string) {
  if (!at || !Number.isFinite(new Date(at).getTime())) return "—";
  return new Date(at).toLocaleString(locale === "ar" ? "ar-JO" : "en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    numberingSystem: "latn",
  });
}
export function minor(n: number, currency: string, locale: "en" | "ar") {
  if (!currency || !Number.isSafeInteger(n)) return "—";
  return (
    formatExactMinorAmount(n, currency) +
    " " +
    moneyDisplayLabel(currency, locale)
  );
}
export function valueOfItem(item: Item, locale: "en" | "ar", code: string) {
  switch (item.kind) {
    case "profit":
      return formatMoneyDisplay(
        item.row.salePrice ?? item.row.requestedProfit,
        item.row.currency || code,
        locale,
      );
    case "deposit":
      return formatMoneyDisplay(
        item.row.amount,
        item.row.currency || code,
        locale,
      );
    case "refund":
      return minor(item.row.amountMinor, item.row.currency, locale);
    case "balance":
      return minor(item.row.balanceMinor, item.row.currency, locale);
    case "cost":
      return "";
  }
}
export const valueLabel = (item: Item) =>
  item.kind === "profit"
    ? item.row.salePrice == null
      ? "InboxUplift"
      : "InboxRequestedPrice"
    : item.kind === "balance"
      ? "CashBalanceBalance"
      : "Inbox" + item.kind;
