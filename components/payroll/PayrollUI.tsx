import { useRef, useState, type ReactNode } from "react";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogTrigger,
  DialogClose,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import { useLanguage } from "@/components/providers/LanguageProvider";
import {
  formatMoneyAmount,
  formatExactMinorAmount,
  moneyDisplayLabel,
  type MoneyLocale,
} from "@/lib/moneyDisplay";
import { PayrollBankPicker } from "./PayrollBankPicker";
import {
  METHODS,
  type PayrollMethod,
  type Payroll,
  type Run,
} from "./usePayroll";

// Keep the sign and digits in one isolated run. Typed amounts are shown
// verbatim during confirmation, including any extra digits before validation.
export function Money({
  p,
  value,
  currency = p.code,
  deduction = false,
  minor = false,
  ledger = false,
}: {
  p: { locale: MoneyLocale; code: string };
  value?: number | string | null;
  currency?: string;
  deduction?: boolean;
  minor?: boolean;
  ledger?: boolean;
}) {
  if (ledger && value === 0)
    return (
      <bdi className="text-slate-500 dark:text-slate-400" aria-label="0">
        —
      </bdi>
    );
  const amount =
    typeof value === "string"
      ? value.trim()
      : typeof value === "number"
        ? minor
          ? formatExactMinorAmount(value, currency)
          : formatMoneyAmount(value, currency)
        : "—";
  if (!amount || amount === "—") return <>—</>;
  return (
    <bdi
      dir="ltr"
      className={
        "inline-block whitespace-nowrap tabular-nums" +
        (ledger && deduction
          ? " font-semibold text-rose-700 dark:text-rose-300"
          : "")
      }
    >
      {deduction && typeof value === "number" && value > 0 ? (
        <bdi dir="ltr" className="[unicode-bidi:isolate]">
          {"−" + amount}
        </bdi>
      ) : (
        amount
      )}
      {"\u00a0"}
      {moneyDisplayLabel(currency, p.locale)}
    </bdi>
  );
}
export function period(p: Payroll, r: Run) {
  return new Intl.DateTimeFormat(p.locale === "ar" ? "ar-JO" : "en", {
    month: "long",
    year: "numeric",
    numberingSystem: "latn",
  }).format(new Date(r.periodYear, r.periodMonth - 1, 1));
}
export function State({ text }: { text: string }) {
  return (
    <p role="status" className="py-8 text-center text-sm text-muted-foreground">
      {text}
    </p>
  );
}
export function RunBadge({ status }: { status: Run["status"] }) {
  const { t } = useLanguage();
  const tone =
    status === "PAID"
      ? "bg-emerald-500/10 text-emerald-800 dark:text-emerald-300"
      : status === "APPROVED"
        ? "bg-sky-500/10 text-sky-800 dark:text-sky-300"
        : status === "DRAFT"
          ? "bg-amber-500/15 text-amber-900 dark:text-amber-300"
          : status === "NEEDS_REAPPROVAL"
            ? "bg-rose-500/10 text-rose-800 dark:text-rose-300"
            : "bg-muted text-muted-foreground";
  return (
    <span
      className={
        "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold " +
        tone
      }
    >
      <span className="size-1.5 rounded-full bg-current" />
      {t("PayrollStatus_" + status)}
    </span>
  );
}

// Each compact row has its own visible labels. Keep column headings for assistive technology.
export function Ledger({
  title,
  columns,
  footer,
  children,
}: {
  title: string;
  columns: string[];
  footer?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Table
      aria-label={title}
      className="max-md:block [&_td]:py-3.5 [&_td:not(:first-child)]:text-end max-md:[&_tbody]:block max-md:[&_tr]:grid max-md:[&_tr]:grid-cols-2 max-md:[&_tr]:items-center max-md:[&_tr]:gap-2 max-md:[&_tr]:py-3 max-md:[&_td]:p-0 max-md:[&_td]:min-w-0 max-md:[&_td:first-child]:font-semibold"
    >
      <TableHeader className="max-md:sr-only bg-muted/55 text-xs">
        <TableRow>
          {columns.map((c) => (
            <TableHead
              scope="col"
              key={c}
              className="first:rounded-s-lg last:rounded-e-lg not-first:text-end"
            >
              {c}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>{children}</TableBody>
      {footer && <TableFooter className="max-md:block">{footer}</TableFooter>}
    </Table>
  );
}
export function MobileLabel({ text }: { text: string }) {
  return (
    <span
      aria-hidden
      className="block text-xs font-normal text-muted-foreground md:hidden"
    >
      {text}
    </span>
  );
}

export function Modal({
  title,
  description,
  close,
  wide,
  children,
}: {
  title: ReactNode;
  description: ReactNode;
  close: () => void;
  wide?: boolean;
  children: ReactNode;
}) {
  const origin = useRef<HTMLElement | null>(null);
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <DialogContent
        onOpenAutoFocus={() => {
          origin.current = document.activeElement as HTMLElement;
        }}
        onCloseAutoFocus={(e) => {
          if (origin.current?.isConnected) {
            e.preventDefault();
            origin.current.focus();
          }
        }}
        className={
          "grid-cols-1 dark:[color-scheme:dark] [&_input[type=number]]:text-start [&_input[type=number]]:[appearance:textfield] [&_input::-webkit-inner-spin-button]:appearance-none max-h-[92dvh] w-[calc(100%-1.5rem)] gap-5 overflow-y-auto rounded-2xl bg-card p-5 [overflow-wrap:anywhere] sm:rounded-2xl sm:p-6 " +
          (wide ? "max-w-4xl max-sm:gap-3 max-sm:p-4" : "max-w-md")
        }
      >
        <div className="space-y-1 pe-6">
          <DialogTitle className="text-xl tracking-normal">{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </div>
        {children}
      </DialogContent>
    </Dialog>
  );
}
export const payrollPrimary =
  "rounded-lg bg-indigo-700 text-white font-semibold shadow-sm hover:bg-indigo-800 dark:bg-indigo-300 dark:text-slate-950 dark:hover:bg-indigo-200";
export function Confirm({
  trigger,
  action,
  children,
  onConfirm,
  danger = false,
  disabled = false,
}: {
  trigger?: ReactNode;
  action: string;
  children: ReactNode;
  onConfirm: () => Promise<unknown>;
  danger?: boolean;
  disabled?: boolean;
}) {
  const { t } = useLanguage();
  const [busy, setBusy] = useState(false);
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          disabled={disabled || busy}
          variant={danger ? "outline" : "default"}
          className={
            trigger
              ? payrollPrimary +
                " h-auto min-h-11 border border-transparent flex-wrap gap-x-2 gap-y-1 whitespace-normal py-2 disabled:border-slate-300 disabled:bg-slate-100 disabled:text-slate-600 dark:disabled:border-slate-600 dark:disabled:bg-slate-800 dark:disabled:text-slate-400 disabled:opacity-100 disabled:shadow-none max-sm:px-2"
              : danger
                ? "rounded-lg border-rose-400 bg-transparent text-rose-700 hover:bg-rose-50 hover:text-rose-900 dark:border-rose-500 dark:text-rose-300 dark:hover:bg-rose-950"
                : "rounded-lg"
          }
        >
          {trigger ?? action}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[92dvh] overflow-y-auto [overflow-wrap:anywhere] w-[calc(100%-2rem)] max-w-sm rounded-2xl bg-card sm:rounded-2xl">
        <DialogTitle className="pe-6 tracking-normal">
          {t("PayCheck")}
        </DialogTitle>
        <DialogDescription asChild>
          <div className="space-y-2 rounded-xl bg-slate-100 dark:bg-slate-800 p-4 text-foreground">
            {children}
          </div>
        </DialogDescription>
        <div className="flex flex-wrap justify-end gap-2">
          <DialogClose asChild>
            <Button variant="outline">{t("PayBack")}</Button>
          </DialogClose>
          <DialogClose asChild>
            <Button
              disabled={disabled || busy}
              className={trigger ? payrollPrimary : undefined}
              variant={danger ? "destructive" : "default"}
              onClick={async () => {
                setBusy(true);
                try {
                  await onConfirm();
                } finally {
                  setBusy(false);
                }
              }}
            >
              {action}
            </Button>
          </DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}
export type Payment = {
  hint?: string;
  p: Payroll;
  id: string;
  method: PayrollMethod;
  bankId: string;
  chooseMethod: (v: PayrollMethod) => void;
  chooseBank: (v: string) => void;
  locked: boolean;
  frozen?: string | null;
  showBank: boolean;
  retry: boolean;
};
export function PaymentFields({
  p,
  id,
  method,
  bankId,
  chooseMethod,
  chooseBank,
  locked,
  frozen,
  showBank,
  hint,
  retry,
}: Payment) {
  const { t } = p;
  return (
    <>
      <div className="min-w-40 space-y-1">
        <label className="text-sm font-medium" htmlFor={id + "-method"}>
          {t("PaymentMethodLabel")}
        </label>
        <Select
          dir={p.locale === "ar" ? "rtl" : "ltr"}
          value={method}
          disabled={locked}
          onValueChange={(v) => chooseMethod(v as PayrollMethod)}
        >
          <SelectTrigger id={id + "-method"} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {METHODS.map((m) => (
              <SelectItem key={m} value={m}>
                {t("PaymentMethod_" + m)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {showBank && (
        <PayrollBankPicker
          hint={hint}
          dir={p.locale === "ar" ? "rtl" : "ltr"}
          id={id}
          value={bankId}
          onChange={chooseBank}
          options={p.payrollBanks}
          disabled={locked}
          frozenName={frozen}
          t={(key) =>
            key === "DirectPaymentBankChoose" ? t("PayChooseSource") : t(key)
          }
        />
      )}
      {retry && (
        <p
          role="status"
          className="col-span-full text-sm text-amber-800 dark:text-amber-300"
        >
          {t("PayrollRetrySameDetails")}
        </p>
      )}
    </>
  );
}
export function PaymentSummary({
  p,
  method,
  showBank,
  bankId,
  frozen,
}: Payment) {
  return (
    <p>
      {p.t("PaymentMethod_" + method)}{" "}
      {showBank && (
        <bdi>
          {frozen ??
            p.payrollBanks?.banks.find((b) => b._id === bankId)?.name ??
            p.t("DirectPaymentBankChoose")}
        </bdi>
      )}
    </p>
  );
}
