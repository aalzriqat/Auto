"use client";

import { useRef, useState, type ReactNode } from "react";
import { useQuery } from "convex/react";
import { Printer } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { useOrgSettings } from "@/hooks/useOrgSettings";
import {
  DocumentLetterhead,
  type OrgBranding,
} from "@/components/print/DocumentLetterhead";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Money, period, State } from "./PayrollUI";
import type { Payroll, Run } from "./usePayroll";

type Item = NonNullable<Payroll["runItems"]>[number];
type Props = { p: Payroll; run: Run; item?: Item };

// Mounted only inside the guarded run review. No independent URL or employee lookup.
export function PayslipButton({ p, run, item }: Props) {
  const label = item
    ? p.t("SlipPrint") + " · " + item.userName
    : p.t("SlipAll");
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="h-8 shrink-0 px-2 text-primary dark:text-indigo-300"
          title={label}
          aria-label={label}
          data-payslip={item?._id ?? "all"}
        >
          <Printer aria-hidden />
          {!item && label}
        </Button>
      </DialogTrigger>
      <DialogContent className="payslip-preview flex max-h-[94dvh] w-[96vw] max-w-3xl flex-col gap-0 overflow-hidden p-0">
        <Preview p={p} run={run} item={item} />
      </DialogContent>
    </Dialog>
  );
}

function Preview({ p, run, item }: Props) {
  const { activeOrgId, t } = p;
  const settings = useOrgSettings();
  const logoUrl = useQuery(
    api.orgSettings.getLogoUrl,
    activeOrgId ? { orgId: activeOrgId } : "skip",
  );
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const pages = useRef<HTMLDivElement>(null);
  const rows = item
    ? p.runItems?.filter((i) => i._id === item._id)
    : p.runItems;
  const valid =
    activeOrgId &&
    run.orgId === activeOrgId &&
    run._id === p.openRun &&
    (!settings || settings.orgId === activeOrgId) &&
    rows?.length &&
    rows.every((i) => i.orgId === activeOrgId && i.runId === run._id);
  const loading =
    settings === undefined ||
    logoUrl === undefined ||
    p.memberStatus === "LoadingFirstPage" ||
    (run.status === "PAID" &&
      run.paidBankAccountId &&
      p.canManage &&
      !p.payrollBanks);
  const phone =
    settings?.dealershipPhones?.find(Boolean) || settings?.dealershipPhone;
  const branding = {
    legalName: settings?.legalCompanyName,
    name: settings?.dealershipName,
    logoUrl,
    address: settings?.dealershipAddress,
    phone: phone ? "\u2066" + phone + "\u2069" : undefined,
  };
  async function print() {
    const root = pages.current;
    if (!root || busy) return;
    setFailed(false);
    setBusy(true);
    try {
      await document.fonts.ready;
      await Promise.all(
        Array.from(root.querySelectorAll("img"), (img) => img.decode()),
      );
      if (
        root.isConnected &&
        root.closest('[role="dialog"]')?.getAttribute("data-state") === "open"
      )
        window.print();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="payslip-toolbar border-b p-4 pe-10">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <DialogTitle className="font-bold">
            {t(item ? "SlipTitle" : "Payslips")}
          </DialogTitle>
          <Button disabled={!valid || !!loading || busy} onClick={print}>
            <Printer />
            {t("SlipAction")}
          </Button>
        </div>
        <DialogDescription className="mt-1 text-sm text-muted-foreground">
          {t("SlipHint")}
        </DialogDescription>
        {failed && (
          <p role="alert" className="text-destructive">
            {t("SlipError")}
          </p>
        )}
      </div>
      {!valid || loading ? (
        <State text={t(valid ? "Loading" : "PayUnavailable")} />
      ) : (
        <div
          ref={pages}
          className="payslip-pages min-h-0 space-y-4 overflow-auto bg-slate-200 p-2 sm:p-4"
          tabIndex={0}
        >
          <style>{printStyles}</style>
          {rows.map((row) => (
            <Payslip
              key={row._id}
              p={p}
              run={run}
              item={row}
              branding={branding}
            />
          ))}
        </div>
      )}
    </>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-slate-600">{label}</dt>
      <dd className="mt-1 font-semibold">{children}</dd>
    </div>
  );
}

function Payslip({
  p,
  run,
  item,
  branding,
}: Required<Props> & { branding: OrgBranding }) {
  const { t } = p;
  const paid = run.status === "PAID";
  const role = p.members.find((m) => m.userId === item.userId)?.roleName;
  const bank = p.payrollBanks?.banks.find(
    (b) => b._id === run.paidBankAccountId,
  );
  const lines = [
    [t("Salary"), item.baseSalary],
    [t("Commission"), item.commission],
    ...(item.openingCommission
      ? [
          [
            t("SlipOpening"),
            item.openingCommission,
            false,
            false,
            true,
          ] as const,
        ]
      : []),
    [t("SlipOther"), item.otherEarningsMinor, true],
    [t("SlipGross"), item.gross],
    [t("AdvanceDeduction"), item.advanceDeduction, false, true],
    [t("SlipDeductions"), item.otherDeductionMinor, true, true],
  ] as const;
  return (
    <article className="payslip-page bg-white p-4 text-sm text-slate-900 [overflow-wrap:anywhere] sm:p-9">
      <DocumentLetterhead variant="legal" orgBranding={branding} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <header>
          <h2 className="text-2xl font-bold">{t("SlipTitle")}</h2>
          <p className="text-base text-slate-600">{period(p, run)}</p>
        </header>
        <div
          className={
            "rounded-md border-2 px-4 py-1 text-center font-bold " +
            (paid
              ? "border-teal-800 text-teal-800"
              : "border-rose-800 text-rose-800")
          }
        >
          {!paid && <p className="text-base">{t("SlipUnpaid")}</p>}
          {t("PayrollStatus_" + run.status)}
        </div>
      </div>
      <dl className="my-5 grid grid-cols-2 gap-4 border-y border-slate-300 py-4 sm:grid-cols-[1fr_1fr_1.4fr]">
        <Field label={t("SlipEmployee")}>
          <bdi>{item.userName}</bdi>
        </Field>
        <Field label={t("SlipRole")}>
          <bdi>{role && role !== "UNKNOWN" ? role : t("SlipUnknown")}</bdi>
        </Field>
        <div className="max-sm:col-span-2">
          <Field label={t("SlipRef")}>
            <bdi dir="ltr" className="text-xs">
              {run.periodYear}-{String(run.periodMonth).padStart(2, "0")} ·{" "}
              {run._id.slice(-8)}
            </bdi>
          </Field>
        </div>
      </dl>
      <table className="w-full" aria-label={t("SlipTitle")}>
        <tbody>
          {lines.map(([label, value, minor, deduction, included]) => (
            <tr
              key={label}
              className={
                "border-b border-slate-200 " +
                (included
                  ? "text-xs text-slate-600"
                  : label === t("SlipGross")
                    ? "bg-slate-50 font-bold"
                    : "")
              }
            >
              <th
                scope="row"
                className={
                  "py-3 text-start font-[inherit] " +
                  (included ? "ps-6" : "ps-2")
                }
              >
                {label}
              </th>
              <td className="pe-2 text-end">
                <bdi dir="ltr" className="inline-block [unicode-bidi:isolate]">
                  <Money
                    p={p}
                    value={value}
                    currency={item.currency}
                    minor={minor}
                    deduction={deduction}
                  />
                </bdi>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="flex flex-wrap items-center justify-between gap-2 border-y-2 border-indigo-900 bg-indigo-50 px-2 py-4 text-lg font-bold text-indigo-950">
        {t("SlipNet")}
        <Money p={p} value={item.net} currency={item.currency} />
      </div>
      {paid ? (
        <dl className="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-3">
          <Field label={t("PaymentMethodLabel")}>
            {run.paidMethod
              ? t("PaymentMethod_" + run.paidMethod)
              : t("SlipUnknown")}
          </Field>
          <Field label={t("SlipAccount")}>
            <bdi>
              {run.paidMethod === "CASH"
                ? t("PayCashSource")
                : bank?.name || t("SlipUnknown")}
            </bdi>
          </Field>
          <Field label={t("SlipDate")}>
            {run.paidAt
              ? new Intl.DateTimeFormat(p.locale === "ar" ? "ar-JO" : "en-GB", {
                  dateStyle: "long",
                  numberingSystem: "latn",
                }).format(run.paidAt)
              : t("SlipUnknown")}
          </Field>
        </dl>
      ) : (
        <p className="mt-6 font-semibold text-rose-800">{t("SlipWarning")}</p>
      )}
      <footer className="mt-8 border-t border-slate-300 pt-3 text-xs text-slate-600">
        {t("SlipPrivate")}
      </footer>
    </article>
  );
}

// Radix portals the dialog directly under body. Exclude the application and the
// underlying review from pagination, including when printing via the keyboard.
const printStyles = `
@page { size: A4 portrait; margin: 14mm 16mm; }
@media print {
 body > :not(.payslip-preview), .payslip-toolbar, .payslip-preview > button {display:none!important}
 html,body,.payslip-preview,.payslip-pages {
  display:block!important;position:static!important;transform:none!important;translate:none!important;
  width:100%!important;height:auto!important;max-width:none!important;max-height:none!important;
  overflow:visible!important;margin:0!important;padding:0!important;border:0!important;
  background:white!important;box-shadow:none!important;animation:none!important;opacity:1!important;
  color-scheme:light!important;
 }
 .payslip-page {break-inside:avoid; margin:0!important; padding:0!important}
 .payslip-page + .payslip-page {break-before:page}
}
`;
