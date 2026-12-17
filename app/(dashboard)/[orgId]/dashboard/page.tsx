"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useQuery } from "convex/react";
import Link from "next/link";
import { ChartNoAxesCombined, Files } from "lucide-react";
import { useRouter } from "next/navigation";
import { api } from "@/convex/_generated/api";
import { PERMISSIONS as P } from "@/convex/utils/permissions";
import { useOrg } from "@/components/providers/OrgProvider";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { DashboardLiquidity } from "@/components/dashboard/DashboardLiquidity";
import { SalesPanel, type Period } from "@/components/dashboard/SalesPanel";
import {
  FollowUps,
  Inventory,
  Pipeline,
  Quality,
} from "@/components/dashboard/Operations";
import { Skeleton } from "@/components/ui/skeleton";
import { OptionalWidgetBoundary } from "@/components/layout/OptionalWidgetBoundary";
import { RoleGuard } from "@/components/auth/RoleGuard";
import type { Id } from "@/convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";

function Panel({ children, label }: { children: ReactNode; label: string }) {
  const { t } = useLanguage();
  const [attempt, retry] = useState(0);
  return (
    <OptionalWidgetBoundary
      widget="dashboard-panel"
      resetKey={String(attempt)}
      fallback={
        <div role="alert" className="rounded-2xl border bg-card p-6">
          {label} · {t("FigureUnavailable")}{" "}
          <button
            className="p-2 font-semibold underline"
            onClick={() => retry((n) => n + 1)}
          >
            {t("ReportTryAgain")}
          </button>
        </div>
      }
    >
      {children}
    </OptionalWidgetBoundary>
  );
}

function Loading() {
  const { t } = useLanguage();
  return (
    <div role="status">
      <span className="sr-only">{t("Loading")}</span>
      <Skeleton className="h-64 rounded-2xl motion-reduce:animate-none" />
    </div>
  );
}

type Membership = FunctionReturnType<typeof api.memberships.getMyMembership>;

function Overview({
  orgId,
  member,
}: {
  orgId: Id<"organizations">;
  member: Membership;
}) {
  const { t } = useLanguage();
  const [period, setPeriod] = useState<Period>("MONTH");
  const owner = member.isSystemOwnerRole === true;
  const can = (permission: string) =>
    owner || member.permissions?.includes(permission);
  const finance = can(P.VIEW_FINANCE);
  const sales = finance || can(P.VIEW_SALES) || can(P.VIEW_REPORTS);
  const vehicles = can(P.VIEW_VEHICLES);
  const leads = can(P.VIEW_LEADS);
  const customers = can(P.VIEW_CUSTOMERS);
  const liquidity =
    owner ||
    (member.roleName?.trim().toUpperCase() === "MANAGER" &&
      can(P.VIEW_REPORTS));
  const stats = useQuery(
    api.dashboard.stats,
    sales || vehicles || leads
      ? { orgId, timeRange: period, includePreviousPeriod: false }
      : "skip",
  );
  const today = useQuery(
    api.dashboard.todayForRole,
    finance ? { orgId } : "skip",
  );
  const aging = useQuery(
    api.vehicles.getAgingBuckets,
    vehicles ? { orgId } : "skip",
  );
  const settings = useQuery(
    api.orgSettings.get,
    sales && can(P.VIEW_SETTINGS) ? { orgId } : "skip",
  );
  const follow = finance || vehicles;

  return (
    <div className="mx-auto max-w-[1400px] space-y-4 pb-6 text-slate-950 [overflow-wrap:anywhere] dark:text-slate-50">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-bold tracking-tight rtl:tracking-normal">
          {t("Dashboard")}
        </h1>
        <div className="flex items-center gap-2 text-sm font-semibold">
          {can(P.VIEW_SALES) && (
            <Link
              prefetch={false}
              href={`/${orgId}/deals`}
              className="flex min-h-10 items-center gap-2 rounded-lg border bg-card px-3 hover:bg-muted"
            >
              <Files size={16} />
              {t("DealsTitle")}
            </Link>
          )}
          {can(P.VIEW_REPORTS) && (
            <Link
              prefetch={false}
              href={`/${orgId}/reports`}
              className="flex min-h-10 items-center gap-2 rounded-lg bg-indigo-700 px-3 text-white hover:bg-indigo-800"
            >
              <ChartNoAxesCombined size={16} />
              {t("Reports")}
            </Link>
          )}
        </div>
      </div>
      {!sales && !follow && !leads && !customers && (
        <p>{t("NoPermissionDashboard")}</p>
      )}
      <div
        className={
          sales && follow
            ? "grid gap-4 lg:grid-cols-[minmax(0,1.7fr)_minmax(300px,1fr)]"
            : "grid gap-4"
        }
      >
        {sales && (
          <SalesPanel
            stats={stats}
            currency={settings?.currency || today?.currency}
            period={period}
            onChange={setPeriod}
          />
        )}
        {follow && (
          <FollowUps
            orgId={orgId}
            finance={finance}
            vehicles={vehicles}
            today={today}
            aging={aging}
          />
        )}
      </div>
      {liquidity && (
        <Panel label={t("DashboardCashAndBankTotal")}>
          <DashboardLiquidity orgId={orgId} />
        </Panel>
      )}
      <div
        className={
          vehicles && leads ? "grid gap-4 lg:grid-cols-2" : "grid gap-4"
        }
      >
        {vehicles && <Inventory orgId={orgId} stats={stats} aging={aging} />}
        {leads && <Pipeline orgId={orgId} stats={stats} />}
      </div>
      {(customers || vehicles) && (
        <Panel label={t("DashboardRecords")}>
          <Quality
            orgId={orgId}
            customers={customers}
            standalone={!sales && !vehicles && !leads}
            vehicles={vehicles}
          />
        </Panel>
      )}
    </div>
  );
}

function Workspace({ orgId }: { orgId: Id<"organizations"> }) {
  const { t } = useLanguage();
  const router = useRouter();
  const member = useQuery(api.memberships.getMyMembership, { orgId });
  const role = member?.roleName?.toUpperCase();
  const destination =
    role === "SALES" || role === "SALESPERSON"
      ? "sales"
      : role === "RECEPTION"
        ? "leads"
        : role === "ACCOUNTANT" || role === "SENIOR_ACCOUNTANT"
          ? "accounting"
          : null;
  useEffect(() => {
    if (destination) router.replace("/" + orgId + "/" + destination);
  }, [destination, orgId, router]);
  if (member === undefined || destination) return <Loading />;
  if (!member) return <p>{t("NoPermissionDashboard")}</p>;
  return (
    <RoleGuard permissions={[]}>
      <Overview orgId={orgId} member={member} />
    </RoleGuard>
  );
}

export default function DashboardPage() {
  const { activeOrgId } = useOrg();
  const { t } = useLanguage();
  return activeOrgId ? (
    <Panel key={activeOrgId} label={t("Dashboard")}>
      <Workspace orgId={activeOrgId} />
    </Panel>
  ) : (
    <Loading />
  );
}
