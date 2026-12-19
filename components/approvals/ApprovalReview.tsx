import { useState } from "react";
import { Check, X } from "lucide-react";
import { ActionDialog } from "@/components/ui/ActionDialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { formatMoneyDisplay } from "@/lib/moneyDisplay";
import {
  PaymentMethodSelect,
  type PaymentMethod,
} from "@/components/payments/PaymentMethodSelect";
import {
  DepositReceiptBankPicker,
  useDepositReceiptBankOptions,
} from "@/components/deposits/DepositReceiptBankPicker";
import { CASH_BALANCE_REASON_MAX } from "@/components/applications/cockpit/cashBalanceApprovalView";
import type { Id } from "@/convex/_generated/dataModel";
import type { Inbox } from "./useApprovalInbox";
import {
  dateText,
  minor,
  valueLabel,
  valueOfItem,
  icons,
  type Item,
  type Decision,
  type Receipt,
} from "./requests";

type Props = { q: Inbox; item: Item; receipt?: Receipt };
export function Terms({ q, item }: Props) {
  const { t, code, locale } = q;
  const facts: [string, string][] = [];
  if (item.kind === "profit") {
    const r = item.row;
    const money = (n?: number) =>
      n == null ? "—" : formatMoneyDisplay(n, r.currency || code, locale);
    facts.push(
      ["ApprovalListPrice", money(r.listPrice)],
      ["InboxRequestedPrice", money(r.salePrice)],
      ["InboxMin", money(r.minimumProfit)],
      ["InboxUplift", money(r.requestedProfit)],
    );
  } else if (item.kind === "balance") {
    const r = item.row;
    const money = (n: number) => minor(n, r.currency, locale);
    facts.push(
      ["CashBalanceInvoice", money(r.invoiceMinor)],
      ["CashBalanceDepositsApplied", money(r.appliedMinor)],
      ["CashBalanceBalance", money(r.balanceMinor)],
      [
        "CashBalancePromisedDate",
        r.promisedDate
          ? new Date(r.promisedDate).toLocaleDateString(
              locale === "ar" ? "ar-JO" : "en-GB",
              { dateStyle: "medium", numberingSystem: "latn" },
            )
          : "—",
      ],
    );
  } else if (item.kind !== "cost") {
    facts.push([valueLabel(item), valueOfItem(item, locale, code)]);
    if (item.kind === "refund")
      facts.push([
        "PaymentMethodLabel",
        t(item.row.method === "CASH" ? "MethodCash" : "MethodBankTransfer"),
      ]);
  }
  return (
    <>
      {facts.length > 0 && (
        <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border bg-border">
          {facts.map(([key, value]) => (
            <div
              key={key}
              className="bg-slate-50 p-3 only:col-span-full dark:bg-slate-900"
            >
              <dt className="text-xs text-muted-foreground">{t(key)}</dt>
              <dd className="mt-1 text-sm font-semibold tabular-nums sm:text-base">
                <bdi dir="ltr">{value}</bdi>
              </dd>
            </div>
          ))}
        </dl>
      )}
      {item.kind === "profit" &&
        (item.row.salePrice == null || item.row.listPrice == null) && (
          <p>{t("InboxLegacy")}</p>
        )}
      {item.kind === "refund" &&
        item.row.sourceChequeLabel &&
        item.row.originatingSaleStatus === "CANCELLED" && (
          <p>{t("RetainedCreditSaleCancelled")}</p>
        )}
    </>
  );
}
export function ApprovalReview({ item, q, receipt }: Props) {
  const { t, locale } = q;
  const frozen = q.retry[item.id];
  const [decision, choose] = useState<Decision | undefined>(frozen?.status);
  const [text, setText] = useState(frozen?.note ?? "");
  const [method, setMethod] = useState<PaymentMethod>();
  const [bank, setBank] = useState<Id<"bankAccounts">>();
  const yes = decision === "APPROVED";
  const deposit = item.kind === "deposit";
  const cash = deposit && yes;
  const { required, options } = useDepositReceiptBankOptions(
    cash ? q.orgId : undefined,
    cash ? method : undefined,
    deposit ? item.row.currency : "",
  );
  const validBank = !required || options?.banks.some((b) => b._id === bank);
  const needsReason = !yes && (deposit || item.kind === "balance");
  const disabled =
    q.busy ||
    !!item.blocked ||
    !!(yes && item.paused) ||
    (cash && (!method || !validBank)) ||
    (needsReason && !text.trim());
  const reviewOnly = receipt || item.blocked;
  const confirm = yes
    ? cash
      ? "DepositRequestReceivedConfirm"
      : item.kind === "cost"
        ? "CashNoCostConfirm"
        : "InboxConfirm"
    : "InboxDecline";
  const commit = () => {
    if (decision && !disabled)
      void q.commit(item, decision, {
        note: text,
        method,
        bankAccountId: required ? bank : undefined,
      });
  };
  const explain = (approve: boolean) =>
    t((approve ? "InboxApprove" : "InboxReject") + item.kind);
  const testId = deposit
    ? yes
      ? "deposit-request-confirm"
      : "deposit-request-reject"
    : undefined;
  return (
    <ActionDialog
      open
      wide
      icon={icons[item.kind]}
      danger={decision === "REJECTED"}
      onOpenChange={() => q.open()}
      title={t("Inbox" + item.kind)}
      description={<bdi>{item.title}</bdi>}
      actions={
        reviewOnly ? (
          <Button variant="outline" onClick={() => q.open()}>
            {t("Close")}
          </Button>
        ) : decision ? (
          <>
            <Button
              autoFocus={!cash && !needsReason && item.kind !== "balance"}
              disabled={q.busy}
              variant="ghost"
              onClick={() => (frozen ? q.open() : choose(undefined))}
            >
              {t(frozen ? "Close" : "InboxBack")}
            </Button>
            <Button
              data-testid={testId ? testId + "-submit" : "commit-decision"}
              disabled={disabled}
              variant={yes ? "default" : "destructive"}
              className="h-auto min-h-10 whitespace-normal"
              onClick={commit}
            >
              {q.busy ? t("Saving") : t(confirm)}
            </Button>
          </>
        ) : (
          <>
            {item.kind !== "cost" && (
              <Button
                variant="outline"
                data-testid={
                  deposit ? "deposit-request-reject-open" : "decision-REJECTED"
                }
                className="me-auto h-10 text-rose-700 dark:text-rose-300"
                onClick={() => choose("REJECTED")}
              >
                <X />
                {t("Reject")}
              </Button>
            )}
            <Button
              data-testid={
                deposit ? "deposit-request-confirm-open" : "decision-APPROVED"
              }
              className="h-auto min-h-10 whitespace-normal"
              disabled={!!item.paused}
              onClick={() => choose("APPROVED")}
            >
              <Check />
              {t(
                deposit
                  ? "DepositRequestConfirmAction"
                  : item.kind === "cost"
                    ? "CashNoCostConfirm"
                    : "Approve",
              )}
            </Button>
          </>
        )
      }
    >
      <div className="grid gap-4 text-sm">
        {item.detail && (
          <p className="font-medium">
            {item.kind === "profit"
              ? "VIN · "
              : item.kind === "refund"
                ? t("RetainedCreditFromCheque") + " · "
                : ""}
            <bdi>{item.detail}</bdi>
          </p>
        )}
        <dl className="flex flex-wrap justify-between gap-3">
          {[
            [t("InboxRequester"), item.by?.trim() || t("InboxMissing")],
            ...(item.at ? [[t("InboxSent"), dateText(item.at, locale)]] : []),
          ].map(([label, value]) => (
            <div key={label}>
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd
                className={
                  value === t("InboxMissing")
                    ? "text-muted-foreground"
                    : "font-semibold"
                }
              >
                <bdi>{value}</bdi>
              </dd>
            </div>
          ))}
        </dl>
        <Terms q={q} item={item} />
        {item.note && (
          <div>
            <p className="text-xs text-muted-foreground">{t("InboxNote")}</p>
            <bdi>{item.note}</bdi>
          </div>
        )}
        {receipt ? (
          <div className="rounded-xl bg-muted p-3">
            <strong>
              {t(
                receipt.status === "APPROVED"
                  ? "InboxApproved"
                  : "InboxRejected",
              )}
            </strong>{" "}
            · {dateText(receipt.time, locale)}
            {receipt.note && (
              <p>
                {t("InboxDecisionNote")} · <bdi>{receipt.note}</bdi>
              </p>
            )}
          </div>
        ) : (
          <>
            {item.kind === "balance" &&
              item.row.decisionMode === "OWNER_SELF" && (
                <p className="font-semibold">
                  {t("CashBalanceOwnerSelfNotice")}
                </p>
              )}
            {(item.blocked || item.paused) && (
              <p role="note" className="rounded-xl bg-amber-500/10 p-3">
                {t(item.blocked || item.paused || "")}
              </p>
            )}
            {!item.blocked && (
              <div
                aria-live="polite"
                className="grid gap-3 rounded-xl border p-3 text-sm"
              >
                {(!decision || yes) && (
                  <p>
                    <strong className="text-indigo-700 dark:text-indigo-300">
                      {t(deposit ? "DepositRequestConfirmAction" : "Approve")}{" "}
                      ·{" "}
                    </strong>
                    {explain(true)}
                  </p>
                )}
                {item.kind !== "cost" && (!decision || !yes) && (
                  <p>
                    <strong className="text-rose-700 dark:text-rose-300">
                      {t("Reject")} ·{" "}
                    </strong>
                    {explain(false)}
                  </p>
                )}
              </div>
            )}
            {decision && (
              <div
                role="group"
                aria-label={t(confirm)}
                data-testid={testId ? testId + "-form" : undefined}
                className="grid gap-2"
              >
                {cash ? (
                  <>
                    <span className="font-medium">
                      {t("PaymentMethodLabel")} *
                    </span>
                    <PaymentMethodSelect<PaymentMethod>
                      t={t}
                      disabled={q.busy}
                      value={method}
                      onValueChange={(m) => {
                        setMethod(m);
                        setBank(undefined);
                      }}
                      ariaLabel={t("PaymentMethodLabel")}
                      placeholder={t("DepositChooseMethod")}
                    />
                    {required && (
                      <DepositReceiptBankPicker
                        id={"deposit-request-bank-" + item.id}
                        options={options}
                        value={bank}
                        onChange={setBank}
                      />
                    )}
                    {!method && (
                      <p className="text-xs text-muted-foreground">
                        {t("DepositMethodRequired")}
                      </p>
                    )}
                  </>
                ) : deposit ? (
                  <label className="grid gap-2">
                    {t("InboxReason")}
                    <Input
                      required
                      autoFocus
                      dir="auto"
                      disabled={q.busy}
                      value={text}
                      onChange={(e) => setText(e.target.value)}
                    />
                  </label>
                ) : item.kind === "balance" ? (
                  <label className="grid gap-2">
                    {t(yes ? "InboxOptional" : "InboxReason")}
                    <Textarea
                      required={!yes}
                      maxLength={CASH_BALANCE_REASON_MAX}
                      autoFocus
                      dir="auto"
                      readOnly={!!frozen || q.busy}
                      value={text}
                      onChange={(e) => setText(e.target.value)}
                    />
                  </label>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {t("InboxNoReason")}
                  </p>
                )}
                {frozen && <p>{t("CashBalanceRetrySameDetails")}</p>}
                {q.error && (
                  <p role="alert" className="text-destructive">
                    {q.error}
                  </p>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </ActionDialog>
  );
}
