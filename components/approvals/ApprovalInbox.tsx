"use client";
import { formatMoneyDisplay } from "@/lib/moneyDisplay";
import { useState, useEffect } from "react";
import {
  Inbox as Tray,
  Clock3,
  CheckCheck,
  CircleX,
  Search,
  ArrowRight,
  History,
  ClipboardCheck,
  Loader2,
} from "lucide-react";
import { OverviewPanel, IconTile } from "@/components/ui/OverviewPanel";
import { QueueTile } from "@/components/ui/QueueTile";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { MoneySurfaceErrorBoundary } from "@/components/accounting/MoneySurfaceErrorBoundary";
import { useApprovalInbox, type Inbox } from "./useApprovalInbox";
import { Source } from "./ApprovalSources";
import { ApprovalReview, Terms } from "./ApprovalReview";
import {
  icons,
  colors,
  valueOfItem,
  valueLabel,
  dateText,
  type Item,
  type Receipt,
  type Access,
  type Kind,
} from "./requests";

const rowIds = {
  deposit: "pending-deposit-requests",
  profit: "approval-card",
  balance: "cash-balance-approval-row",
  refund: "refund-approval-row",
  cost: "no-cost-row",
};
function RequestRow({
  q,
  item,
  receipt,
  show,
}: {
  q: Inbox;
  item: Item;
  receipt?: Receipt;
  show: () => void;
}) {
  const { t, locale, code } = q;
  const amount = valueOfItem(item, locale, code);
  const restricted = item.kind === "balance" && !!item.blocked;
  const when = receipt?.time ?? item.at;
  return (
    <li
      data-testid={rowIds[item.kind]}
      className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 py-3 text-sm xl:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)_minmax(0,1.48fr)_7rem] xl:gap-x-4"
    >
      <div className="flex min-w-0 items-center gap-2 sm:gap-3">
        <IconTile icon={icons[item.kind]} color={colors[item.kind]} />
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-semibold text-muted-foreground">
              {t("Inbox" + item.kind)}
            </span>
            {receipt && (
              <span
                className={
                  "rounded-full px-2 py-0.5 text-xs font-semibold " +
                  (receipt.status === "APPROVED"
                    ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                    : "bg-rose-500/10 text-rose-700 dark:text-rose-300")
                }
              >
                {t(
                  receipt.status === "APPROVED"
                    ? "InboxApproved"
                    : "InboxRejected",
                )}
              </span>
            )}
          </div>
          <h3 className="font-semibold">
            <bdi>{item.title}</bdi>
          </h3>
          {item.detail && (
            <p className="text-xs text-muted-foreground">
              {item.kind === "refund" && t("RetainedCreditFromCheque") + " "}
              <bdi>{item.detail}</bdi>
            </p>
          )}
        </div>
      </div>
      <div className="min-w-0 max-xl:text-xs">
        <span className="text-xs text-muted-foreground xl:hidden">
          {t("InboxRequester")} ·{" "}
        </span>
        {item.by?.trim() ? (
          <bdi className="font-medium">{item.by}</bdi>
        ) : (
          <span className="text-xs text-muted-foreground">
            {t("InboxMissing")}
          </span>
        )}
        {when != null && (
          <p className="text-xs text-muted-foreground">
            {receipt && <span className="xl:hidden">{t("InboxTime")} · </span>}
            {dateText(when, locale)}
          </p>
        )}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-end max-xl:col-start-2 max-xl:row-start-1 max-xl:flex-col xl:text-start">
        {item.kind === "profit" && item.row.listPrice != null && (
          <div className="text-muted-foreground">
            <p className="text-xs">{t("ApprovalListPrice")}</p>
            <bdi dir="ltr" className="tabular-nums">
              {formatMoneyDisplay(
                item.row.listPrice,
                item.row.currency || code,
                locale,
              )}
            </bdi>
          </div>
        )}
        {amount && (
          <div>
            <p className="text-xs text-muted-foreground">
              {t(valueLabel(item))}
            </p>
            <bdi dir="ltr" className="font-bold tabular-nums">
              {amount}
            </bdi>
          </div>
        )}
      </div>
      {restricted ? (
        <p className="text-xs text-muted-foreground">{t(item.blocked || "")}</p>
      ) : (
        <Button
          variant="outline"
          data-testid={"review-" + item.kind + "-" + item.id}
          aria-label={t("InboxReview") + " · " + item.title}
          onClick={show}
          className="h-10 rounded-xl text-indigo-700 xl:h-9 dark:text-indigo-300"
        >
          {t("InboxReview")}
          <ArrowRight className="rtl:rotate-180" />
        </Button>
      )}
      {!receipt && (item.kind === "refund" || item.kind === "balance") && (
        <div className="col-span-full space-y-1 text-xs leading-relaxed xl:ps-[3.2rem]">
          <p>
            {item.kind === "refund" && (
              <span className="font-medium">
                {t(
                  item.row.method === "CASH"
                    ? "MethodCash"
                    : "MethodBankTransfer",
                )}
                {item.row.originatingSaleStatus === "CANCELLED" &&
                  " · " + t("RetainedCreditSaleCancelled")}
              </span>
            )}
            {!restricted && item.note && (
              <>
                {item.kind === "refund" && " · "}
                <bdi>{item.note}</bdi>
              </>
            )}
          </p>
          <p className="text-muted-foreground">
            {t(
              item.kind === "refund"
                ? "InboxRefundEffect"
                : "InboxBalanceEffect",
            )}
          </p>
        </div>
      )}
      {restricted && (
        <div className="col-span-full space-y-2">
          <Terms q={q} item={item} />
          {item.note && (
            <p>
              {t("InboxNote")} · <bdi>{item.note}</bdi>
            </p>
          )}
        </div>
      )}
      {!receipt && (item.paused || item.blocked) && !restricted && (
        <p className="col-span-full text-xs text-amber-800 dark:text-amber-200">
          {t(item.blocked || item.paused || "")}
        </p>
      )}
    </li>
  );
}
function Filters({ q }: { q: Inbox }) {
  const { t } = q;
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(9rem,auto)_minmax(9rem,auto)]">
      <div className="relative col-span-2 sm:col-span-1">
        <Search className="absolute start-3 top-3 size-4 text-muted-foreground" />
        <Input
          className="h-10 rounded-xl ps-9"
          type="search"
          placeholder={t("InboxShortSearch")}
          aria-label={t("InboxSearch")}
          value={q.search}
          onChange={(e) => q.setSearch(e.target.value)}
        />
      </div>
      <Select
        dir={q.locale === "ar" ? "rtl" : "ltr"}
        value={q.kind}
        onValueChange={(k) => q.setKind(k as Kind | "all")}
      >
        <SelectTrigger
          aria-label={t("InboxType")}
          className="h-10 min-w-0 rounded-xl"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">{t("InboxAll")}</SelectItem>
          {q.enabled.map((k) => (
            <SelectItem key={k} value={k}>
              {t("Inbox" + k)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select
        dir={q.locale === "ar" ? "rtl" : "ltr"}
        value={q.oldest ? "old" : "new"}
        onValueChange={(v) => q.setOldest(v === "old")}
      >
        <SelectTrigger
          aria-label={t("InboxSort")}
          className="h-10 min-w-0 rounded-xl"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="old">{t("InboxOld")}</SelectItem>
          <SelectItem value="new">{t("InboxNew")}</SelectItem>
        </SelectContent>
      </Select>
    </div>
  );
}
export function ApprovalInbox(access: Access) {
  const q = useApprovalInbox(access);
  const { t } = q;
  const [receipt, show] = useState<Receipt>();
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);
  const late = (i: Item) => !!i.at && now - i.at >= 86400000;
  const isPending = q.view === "pending";
  const groups = [
    { label: "InboxWaiting", items: q.rows.filter(late) },
    { label: "InboxToday", items: q.rows.filter((i) => i.at && !late(i)) },
  ];
  if (!q.oldest) groups.reverse();
  groups.push({ label: "InboxUndated", items: q.rows.filter((i) => !i.at) });
  const items = isPending ? q.rows : q.receipts;
  const applied = !!q.search || q.kind !== "all";
  const pendingCount = q.loading
    ? "…"
    : String(q.pending.length) + (q.partial ? "+" : "");
  const receipts = q.oldest ? q.receipts.slice().reverse() : q.receipts;
  const selected = receipt?.item ?? q.active;
  return (
    <div className="mx-auto max-w-[1400px] space-y-4 pb-8 [overflow-wrap:anywhere]">
      <header className="flex items-center justify-between gap-2">
        <h1 className="text-2xl font-bold tracking-tight rtl:tracking-normal">
          {t("Approvals")}
        </h1>
        <Button
          data-testid="recent-decisions"
          variant="outline"
          className="h-10 rounded-xl max-sm:px-2 max-sm:text-xs"
          onClick={() => {
            q.setKind("all");
            q.setSearch("");
            q.setView(isPending ? "history" : "pending");
          }}
        >
          {isPending ? <History /> : <Tray />}
          {t(isPending ? "InboxHistory" : "InboxPending")}
        </Button>
      </header>
      {isPending ? (
        <OverviewPanel featured className="gap-2 p-2 sm:p-3">
          <div
            className={
              "grid gap-1 max-lg:[&_button]:justify-center max-lg:[&_button]:text-center max-lg:[&_button>span:first-child]:hidden [&_button]:px-1.5 " +
              (access.approve
                ? "grid-cols-3 lg:[grid-auto-flow:column] lg:grid-cols-none lg:auto-cols-fr"
                : "grid-cols-1")
            }
          >
            <QueueTile
              icon={Tray}
              color="text-amber-200"
              active={q.kind === "all"}
              controls="approvals-list"
              label={t(access.approve ? "InboxAllPending" : "InboxPending")}
              count={pendingCount}
              onClick={() => q.setKind("all")}
            />
            {access.approve &&
              q.enabled.map((k) => {
                const batch = q.batches[k];
                const count =
                  !batch || batch.loading
                    ? "…"
                    : batch.failed
                      ? "—"
                      : String(q.pending.filter((i) => i.kind === k).length) +
                        (batch.more || batch.capped ? "+" : "");
                return (
                  <QueueTile
                    key={k}
                    icon={icons[k]}
                    color="text-indigo-100"
                    active={q.kind === k}
                    controls="approvals-list"
                    label={t("Inbox" + k)}
                    count={count}
                    onClick={() => q.setKind(k)}
                  />
                );
              })}
          </div>
          {access.approve && (
            <p className="px-2 text-xs text-indigo-100">{t("InboxBadge")}</p>
          )}
        </OverviewPanel>
      ) : (
        <OverviewPanel
          featured
          className="grid grid-cols-3 gap-1 p-1.5 sm:p-2 max-sm:[&_button]:flex-col max-sm:[&_button]:justify-center max-sm:[&_button]:text-center max-sm:[&_button>span:first-child]:hidden"
        >
          {(
            [
              ["history", "InboxDecisions", History, "text-amber-200"],
              ["APPROVED", "InboxApproved", CheckCheck, "text-teal-200"],
              ["REJECTED", "InboxRejected", CircleX, "text-rose-200"],
            ] as const
          ).map(([key, label, icon, color]) => (
            <QueueTile
              key={key}
              icon={icon}
              color={color}
              active={q.view === key}
              controls="approvals-list"
              label={t(label)}
              count={
                key === "history"
                  ? q.history.length
                  : q.history.filter((h) => h.status === key).length
              }
              onClick={() => q.setView(key)}
            />
          ))}
        </OverviewPanel>
      )}
      <div className="space-y-2 empty:hidden">
        {(
          [
            "deposit",
            "profit",
            ...q.enabled.filter((k) => k !== "deposit" && k !== "profit"),
          ] as const
        ).map((k) => (
          <Source {...access} kind={k} key={k} publish={q.publish} />
        ))}
      </div>
      <OverviewPanel className="p-3 sm:p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            {t(isPending ? "InboxQueue" : "InboxHistory")}
            {applied && (
              <span
                role="status"
                className="rounded-full bg-muted px-2 text-sm tabular-nums"
              >
                {isPending && q.loading && !items.length ? "…" : items.length}
              </span>
            )}
          </h2>
          {applied && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                q.setKind("all");
                q.setSearch("");
              }}
            >
              {t("InboxClear")}
            </Button>
          )}
        </div>
        {!isPending && (
          <p className="mb-3 text-sm text-muted-foreground">
            {t("InboxScope")}
          </p>
        )}
        {(applied || (isPending ? q.pending.length : q.history.length) > 0) && (
          <Filters q={q} />
        )}
        {isPending && q.partial && (
          <p role="status" className="mt-2 text-xs text-muted-foreground">
            {t("InboxPartial")} {q.batches.deposit?.capped && t("InboxCap")}
          </p>
        )}
        <div id="approvals-list">
          {items.length > 0 && (
            <div
              aria-hidden
              className="mt-3 hidden grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)_minmax(0,1.48fr)_7rem] gap-4 border-t py-2 text-xs font-semibold text-muted-foreground xl:grid"
            >
              <span>{t("InboxType")}</span>
              <span>
                {t("InboxRequester")} ·{" "}
                {t(isPending ? "InboxSent" : "InboxTime")}
              </span>
              <span>{t("InboxTerms")}</span>
              <span className="text-center">{t("Actions")}</span>
            </div>
          )}
          {isPending && q.loading && (
            <output
              aria-busy="true"
              data-testid={
                q.batches.deposit?.loading && access.deposits
                  ? "pending-deposit-loading"
                  : "inbox-loading"
              }
              className="flex items-center gap-2 p-4"
            >
              <Loader2 className="size-4 animate-spin" />
              {t("Loading")}
            </output>
          )}
          {isPending ? (
            groups.map(
              ({ label, items }) =>
                items.length > 0 && (
                  <section key={label}>
                    <h2
                      className={
                        "flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-semibold max-xl:mt-3 " +
                        (label === "InboxWaiting"
                          ? "bg-amber-500/10 text-amber-900 dark:text-amber-200"
                          : "bg-muted text-muted-foreground")
                      }
                    >
                      <Clock3 className="size-3.5" />
                      {t(label)}
                      <span className="rounded-full bg-card px-2">
                        {items.length}
                      </span>
                    </h2>
                    <ul className="divide-y">
                      {items.map((item) => (
                        <RequestRow
                          key={item.id}
                          item={item}
                          q={q}
                          show={() => q.open(item)}
                        />
                      ))}
                    </ul>
                  </section>
                ),
            )
          ) : (
            <ul className="divide-y">
              {receipts.map((h) => (
                <RequestRow
                  key={h.item.id + h.time}
                  item={h.item}
                  q={q}
                  receipt={h}
                  show={() => show(h)}
                />
              ))}
            </ul>
          )}
          {!items.length && (!isPending || (!q.loading && !q.partial)) && (
            <div className="flex flex-col items-center gap-3 py-12 text-center">
              <IconTile
                icon={ClipboardCheck}
                color="bg-teal-500/10 text-teal-700 dark:text-teal-300"
              />
              <h3
                data-testid={
                  !access.approve && isPending && !applied
                    ? "pending-deposit-empty"
                    : undefined
                }
                className="text-lg font-semibold"
              >
                {t(
                  applied
                    ? "InboxNone"
                    : isPending
                      ? access.approve
                        ? "NoPendingApprovals"
                        : "DepositRequestsQueueEmpty"
                      : q.view === "history"
                        ? "InboxNoHistory"
                        : "InboxNone",
                )}
              </h3>
              {isPending && !applied && (
                <>
                  <p className="text-sm text-muted-foreground">
                    {t("InboxCaughtUp")}
                  </p>
                  <ul className="flex max-w-xl flex-wrap justify-center gap-2 text-xs">
                    {q.enabled.map((k) => (
                      <li key={k} className="rounded-full bg-muted px-3 py-1.5">
                        {t("Inbox" + k)}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          )}
          {isPending &&
            q.enabled.map((k) => {
              const b = q.batches[k];
              return (
                b?.more && (
                  <Button
                    className="mt-2 h-auto min-h-10 w-full whitespace-normal"
                    key={k}
                    variant="outline"
                    disabled={b.busy}
                    onClick={b.more}
                  >
                    {t(b.busy ? "Loading" : "LoadMore")} · {t("Inbox" + k)}
                  </Button>
                )
              );
            })}
        </div>
      </OverviewPanel>
      {selected && (
        <MoneySurfaceErrorBoundary
          key={selected.id}
          fallback={
            <div role="alert">
              {t("InboxReviewFailed")}{" "}
              <Button
                onClick={() => {
                  show(undefined);
                  q.open();
                }}
              >
                {t("Close")}
              </Button>
            </div>
          }
        >
          <ApprovalReview
            key={selected.id}
            item={selected}
            q={receipt ? { ...q, open: () => show(undefined) } : q}
            receipt={receipt}
          />
        </MoneySurfaceErrorBoundary>
      )}
    </div>
  );
}
