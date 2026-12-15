import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { MoneySurfaceErrorBoundary } from "@/components/accounting/MoneySurfaceErrorBoundary";
import { LockKeyhole, type LucideIcon } from "lucide-react";
import { useState } from "react";
import {
  CalendarDays,
  ArrowRight,
  ChevronRight,
  ClipboardCheck,
  Coins,
  Landmark,
  Check,
} from "lucide-react";
import { OverviewPanel, IconTile } from "@/components/ui/OverviewPanel";
import { TableCell, TableRow } from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import {
  Money,
  payrollPrimary,
  period,
  RunBadge,
  State,
  MobileLabel,
  Ledger,
} from "./PayrollUI";
import type { Payroll, Run } from "./usePayroll";

function featured(p: Payroll, runs: Run[]) {
  return (
    runs.find((r) => r._id === p.uncertainRun) ??
    runs.find((r) => r.status === "NEEDS_REAPPROVAL") ??
    runs.find((r) => r.status === "APPROVED") ??
    runs.find((r) => r.status === "DRAFT") ??
    runs[0]
  );
}
function Spotlight({ p, r }: { p: Payroll; r: Run }) {
  const { t } = p,
    stage = r.status === "PAID" ? 2 : r.status === "APPROVED" ? 1 : 0;
  return (
    <OverviewPanel featured className="justify-between gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <CalendarDays size={19} />
          {period(p, r)}
        </h2>
        <span className="rounded-full bg-white/15 px-3 py-1 text-sm">
          {t("PayrollStatus_" + r.status)}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-x-7 gap-y-2">
        <div>
          <p className="text-sm text-indigo-100">{t("PayNet")}</p>
          <p className="text-2xl font-bold tracking-tight sm:text-3xl lg:text-[2rem]">
            <Money p={p} currency={r.currency} value={r.totalNet} />
          </p>
        </div>
        <div className="border-s border-white/25 ps-5">
          <p className="text-sm text-indigo-100">{t("PayGross")}</p>
          <p className="text-lg font-semibold">
            <Money p={p} currency={r.currency} value={r.totalGross} />
          </p>
        </div>
      </div>
      {r.status === "NEEDS_REAPPROVAL" ? (
        <p className="text-sm text-amber-100">
          {r.reapprovalReason || t("PayrollNeedsReapproval")}
        </p>
      ) : (
        r.status !== "CANCELLED" && (
          <ol className="flex items-center text-xs font-medium sm:text-sm">
            {["DRAFT", "APPROVED", "PAID"].map((s, i) => (
              <li
                key={s}
                aria-current={stage === i ? "step" : undefined}
                className={
                  "flex items-center gap-1.5 " +
                  (i ? " flex-1" : "") +
                  (i > stage ? " text-indigo-200" : "")
                }
              >
                {i > 0 && (
                  <span
                    className={
                      "mx-1 h-px flex-1 " +
                      (i <= stage ? "bg-teal-300" : "bg-white/25")
                    }
                  />
                )}
                <span
                  className={
                    "grid size-4 place-items-center rounded-full " +
                    (i <= stage
                      ? "bg-teal-300 text-slate-900"
                      : "border border-white/40")
                  }
                >
                  {i <= stage && <Check size={12} strokeWidth={3} />}
                </span>
                {t("PayrollStatus_" + s)}
              </li>
            ))}
          </ol>
        )
      )}
      <Button
        data-open-run
        onClick={() => p.setOpenRun(r._id)}
        className={
          stage === 2 || r.status === "CANCELLED"
            ? "self-start rounded-lg border border-white/40 bg-transparent text-white hover:bg-white/10"
            : payrollPrimary + " self-start ring-1 ring-white/60"
        }
      >
        {t(
          p.uncertainRun === r._id
            ? "PayRetry"
            : !p.canManage || stage === 2 || r.status === "CANCELLED"
              ? "Payslips"
              : stage === 1
                ? "PayRelease"
                : "PayReview",
        )}
        <ArrowRight className="rtl:rotate-180" />
      </Button>
    </OverviewPanel>
  );
}

function Task({
  label,
  icon,
  count,
  click,
  color,
  truncated,
}: {
  label: string;
  icon: LucideIcon;
  count?: number;
  click: () => void;
  color: string;
  truncated?: boolean;
}) {
  return (
    <button
      type="button"
      className="group flex min-h-[68px] w-full items-center gap-3 rounded py-2 text-start text-sm font-medium enabled:hover:text-primary disabled:font-normal disabled:text-slate-500 dark:disabled:text-slate-400 disabled:[&>strong]:font-normal disabled:[&>span:first-child]:grayscale"
      disabled={!count}
      onClick={click}
    >
      <IconTile icon={icon} color={color} />
      <span className="me-auto">{label}</span>
      <strong className="text-lg tabular-nums">
        <bdi dir="ltr">
          {count ?? "—"}
          {truncated && "+"}
        </bdi>
      </strong>
      <ChevronRight
        size={16}
        className="text-muted-foreground group-disabled:invisible rtl:rotate-180"
      />
    </button>
  );
}
function HeldTask({ p, click }: { p: Payroll; click: () => void }) {
  const data = useQuery(
    api.commissionHolds.listHeldCommissions,
    p.activeOrgId ? { orgId: p.activeOrgId } : "skip",
  );
  return (
    <Task
      label={p.t("PayHeld")}
      icon={LockKeyhole}
      color="bg-indigo-500/10 text-indigo-700 dark:text-indigo-300"
      count={data?.held?.length}
      truncated={data?.truncated}
      click={click}
    />
  );
}
export function RunOverview({
  p,
  onAdvances,
  onHeld,
  onCreate,
  onTeam,
}: {
  p: Payroll;
  onAdvances: () => void;
  onHeld: () => void;
  onCreate: () => void;
  onTeam: () => void;
}) {
  const { t } = p,
    [filter, setFilter] = useState("");
  if (!p.runs)
    return (
      <OverviewPanel>
        <State text={t("Loading")} />
      </OverviewPanel>
    );
  const runs = p.runs,
    r = featured(p, runs);
  const others = runs.filter((x) => x._id !== r?._id);
  const pending = others.filter(
      (x) => x.status === "DRAFT" || x.status === "NEEDS_REAPPROVAL",
    ),
    approved = others.filter((x) => x.status === "APPROVED");
  const tasks = [
    {
      label: "PayPending",
      icon: ClipboardCheck,
      color: "bg-amber-500/10 text-amber-800 dark:text-amber-300",
      count: pending.length,
      click: () => p.setOpenRun(pending[0]._id),
    },
    {
      label: "PayAwaiting",
      icon: Landmark,
      color: "bg-indigo-500/10 text-indigo-700 dark:text-indigo-300",
      count: approved.length,
      click: () => p.setOpenRun(approved[0]._id),
    },
    {
      label: "PayOutstanding",
      icon: Coins,
      color: "bg-teal-500/10 text-teal-800 dark:text-teal-300",
      count: p.advances?.filter((a) => a.status === "OUTSTANDING").length,
      click: onAdvances,
    },
  ];
  const visible = runs.filter((x) => !filter || x.status === filter);
  return (
    <div className="space-y-4">
      <div className="grid gap-4 xl:grid-cols-[1.65fr_1fr]">
        {r ? (
          <Spotlight p={p} r={r} />
        ) : (
          <OverviewPanel featured className="items-start justify-center">
            <CalendarDays className="text-teal-300" />
            <h2 className="text-xl font-semibold">
              {t(p.compensation?.length ? "PayReady" : "PayEmpty")}
            </h2>
            <p className="text-sm text-indigo-100">{t("PayEmptyHelp")}</p>
            <Button
              className={payrollPrimary + " ring-1 ring-white/60"}
              onClick={
                p.canManage && p.compensation?.length ? onCreate : onTeam
              }
            >
              {t(
                p.canManage && p.compensation?.length
                  ? "PayNew"
                  : "MonthlySalaries",
              )}
              <ArrowRight className="rtl:rotate-180" />
            </Button>
          </OverviewPanel>
        )}
        <OverviewPanel>
          <h2 className="mb-2 text-lg font-semibold">{t("PayTasks")}</h2>
          <ul className="divide-y">
            {tasks
              .filter(
                (task) =>
                  task.count ||
                  task.label === "PayOutstanding" ||
                  (task.label === "PayAwaiting" &&
                    !pending.length &&
                    r?.status !== "APPROVED") ||
                  (task.label === "PayPending" &&
                    !approved.length &&
                    r?.status === "APPROVED"),
              )
              .map(({ label, icon, color, count, click }) => (
                <li key={label}>
                  <Task
                    label={t(label)}
                    icon={icon}
                    count={count}
                    click={click}
                    color={color}
                  />
                </li>
              ))}
            <li>
              <MoneySurfaceErrorBoundary
                fallback={<p role="alert">{t("PayError")}</p>}
              >
                <HeldTask p={p} click={onHeld} />
              </MoneySurfaceErrorBoundary>
            </li>
          </ul>
        </OverviewPanel>
      </div>
      <OverviewPanel>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">{t("PayHistory")}</h2>
          {r && (
            <select
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              aria-label={t("PayFilter")}
              className="h-9 rounded-lg border bg-card px-2 text-sm"
            >
              <option value="">{t("PayAll")}</option>
              {[
                "DRAFT",
                "APPROVED",
                "NEEDS_REAPPROVAL",
                "PAID",
                "CANCELLED",
              ].map((s) => (
                <option value={s} key={s}>
                  {t("PayrollStatus_" + s)}
                </option>
              ))}
            </select>
          )}
        </div>
        {!visible.length ? (
          <State text={t(r ? "PayNothing" : "NoPayrollRuns")} />
        ) : (
          <Ledger
            title={t("PayHistory")}
            columns={["Period", "Gross", "Net", "Status", "Actions"].map(t)}
          >
            {visible.map((row) => (
              <TableRow key={row._id}>
                <TableCell className="font-medium">{period(p, row)}</TableCell>
                <TableCell className="max-md:!text-start">
                  <MobileLabel text={t("Gross")} />
                  <Money p={p} currency={row.currency} value={row.totalGross} />
                </TableCell>
                <TableCell className="font-semibold">
                  <MobileLabel text={t("Net")} />
                  <Money p={p} currency={row.currency} value={row.totalNet} />
                </TableCell>
                <TableCell className="max-md:col-start-2 max-md:row-start-1">
                  <RunBadge status={row.status} />
                  {row.status === "NEEDS_REAPPROVAL" &&
                    row.reapprovalReason && (
                      <p className="ms-auto max-w-52 text-xs text-muted-foreground">
                        {row.reapprovalReason}
                      </p>
                    )}
                </TableCell>
                <TableCell className="max-md:col-span-2">
                  <Button
                    variant="ghost"
                    className="rounded-lg text-primary dark:text-indigo-300 max-md:w-full max-md:bg-primary/5"
                    aria-label={
                      t("View") +
                      " " +
                      period(p, row) +
                      " " +
                      t("PayrollStatus_" + row.status)
                    }
                    onClick={() => p.setOpenRun(row._id)}
                  >
                    {t("View")}
                    <ChevronRight className="rtl:rotate-180" />
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </Ledger>
        )}
      </OverviewPanel>
    </div>
  );
}
