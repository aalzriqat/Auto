import { formatMoneyDisplay } from "@/lib/moneyDisplay";
import Link from "next/link";
import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  ArrowRight,
  CalendarCheck,
  CarFront,
  CircleAlert,
  ReceiptText,
  UsersRound,
  ChevronRight,
} from "lucide-react";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { Skeleton } from "@/components/ui/skeleton";
import type { Stats } from "./SalesPanel";

type Org = { orgId: Id<"organizations"> };
type Stock = {
  aging: FunctionReturnType<typeof api.vehicles.getAgingBuckets> | undefined;
};
type Summary = Org & { stats: Stats | undefined };
const panel = "min-w-0 rounded-2xl border bg-card p-4 shadow-xs sm:p-6";
const muted = "text-sm text-slate-600 dark:text-slate-300";

export function FollowUps({
  today,
  aging,
  finance,
  vehicles,
  orgId,
}: Org &
  Stock & {
    today: FunctionReturnType<typeof api.dashboard.todayForRole> | undefined;
    finance: boolean;
    vehicles: boolean;
  }) {
  const { t, locale } = useLanguage();
  const currency = today?.currency;
  const rows = [
    {
      show: finance,
      label: "DashLate",
      icon: CircleAlert,
      color: "bg-rose-500/10 text-rose-700 dark:text-rose-300",
      count: today?.overdueReceivables?.count,
      amount: today?.overdueReceivables?.amount,
    },
    {
      show: finance,
      label: "DashDue",
      icon: CalendarCheck,
      color: "bg-amber-500/15 text-amber-800 dark:text-amber-300",
      count: today?.collectionsDueToday?.count,
      amount: today?.collectionsDueToday?.amount,
    },
    {
      show: finance,
      label: "DashCheques",
      icon: ReceiptText,
      color: "bg-indigo-500/10 text-indigo-700 dark:text-indigo-300",
      count: today?.chequesDueThisWeek?.count,
      amount: today?.chequesDueThisWeek?.amount,
    },
    {
      show: vehicles,
      label: "DashOld",
      icon: CarFront,
      color: "bg-teal-500/10 text-teal-700 dark:text-teal-300",
      count: aging?.find((a) => a?.bucket === "90+")?.count,
      stock: true,
    },
  ];
  return (
    <section className={panel}>
      <h2 className="mb-3 text-lg font-semibold">{t("DashWatch")}</h2>
      <ul className="divide-y">
        {rows
          .filter((r) => r.show)
          .map(({ stock, label, icon: Icon, color, count, amount }) => (
            <li key={label}>
              <Link
                prefetch={false}
                href={
                  "/" +
                  orgId +
                  (stock ? "/vehicles" : "/accounting?section=receivables")
                }
                className="group flex min-h-16 items-center gap-3 rounded py-2"
              >
                <span className={"rounded-xl p-2.5 " + color}>
                  <Icon size={19} aria-hidden />
                </span>
                <span className="me-auto min-w-0 text-sm font-medium group-hover:underline">
                  {t(label)}
                  {!today?.truncated &&
                    currency &&
                    typeof amount === "number" &&
                    Number.isFinite(amount) && (
                      <span className="block text-sm font-normal tabular-nums text-slate-600 dark:text-slate-300">
                        <bdi
                          dir="ltr"
                          className="inline-block max-w-full overflow-x-auto text-nowrap align-bottom"
                        >
                          {formatMoneyDisplay(amount, currency, locale)}
                        </bdi>
                      </span>
                    )}
                </span>
                {(stock ? aging : today) === undefined ? (
                  <Skeleton className="size-6" />
                ) : (
                  <strong className="text-xl tabular-nums">
                    {!stock && today?.truncated ? "—" : (count ?? "—")}
                  </strong>
                )}
                <ChevronRight
                  className="shrink-0 text-slate-500 rtl:rotate-180"
                  size={16}
                  aria-hidden
                />
              </Link>
            </li>
          ))}
      </ul>
      {finance && today?.truncated && (
        <p className={muted}>{t("DashLimited")}</p>
      )}
    </section>
  );
}

function Jump({ href, label }: { href: string; label: string }) {
  return (
    <Link
      prefetch={false}
      className="inline-flex min-h-10 shrink-0 items-center gap-2 rounded text-sm font-semibold text-indigo-700 hover:underline dark:text-indigo-300"
      href={href}
    >
      {label}
      <ArrowRight size={16} className="rtl:rotate-180" />
    </Link>
  );
}

export function Inventory({ orgId, stats, aging }: Summary & Stock) {
  const { t } = useLanguage();
  const buckets = aging?.filter(Boolean) ?? [];
  const keys = Object.keys(ageColor);
  const complete =
    buckets.length === keys.length &&
    keys.every((key) =>
      buckets.some(
        (b) =>
          b.bucket === key && Number.isSafeInteger(b.count) && b.count >= 0,
      ),
    );
  const total = complete ? buckets.reduce((sum, b) => sum + b.count, 0) : null;
  // Both reads count live AVAILABLE vehicles. The histogram includes the
  // sourced stock that dashboard.stats excludes. Hide an inconsistent split.
  const owned = stats?.availableVehicles;
  const sourced =
    total !== null &&
    typeof owned === "number" &&
    Number.isSafeInteger(owned) &&
    owned >= 0 &&
    owned <= total
      ? total - owned
      : null;
  return (
    <section className={panel}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <CarFront size={21} />
          {t("DashOwnedStock")}
        </h2>
        <Jump href={"/" + orgId + "/vehicles"} label={t("Vehicles")} />
      </div>
      {stats === undefined ? (
        <Skeleton className="my-3 h-12" />
      ) : (
        <div className="my-3 flex flex-wrap items-baseline gap-x-5 gap-y-1">
          <strong className="text-3xl">{stats?.activeVehicles ?? "—"}</strong>
          <span className={muted}>
            {t("Available")} <b>{stats?.availableVehicles ?? "—"}</b>
          </span>
          <span className={muted}>
            {t("Reserved")} <b>{stats?.reservedVehicles ?? "—"}</b>
          </span>
        </div>
      )}
      <h3 className="mt-5 flex flex-wrap items-baseline justify-between gap-1 border-t pt-4 text-sm font-semibold">
        {t("DashAge")}
        {total !== null && (
          <span className="whitespace-nowrap text-indigo-700 dark:text-indigo-300">
            {total} {t(total === 1 ? "DashOneVehicle" : "DashVehicleCount")}
          </span>
        )}
      </h3>
      <p className={muted}>
        {sourced === null ? (
          t("DashIncludes")
        ) : (
          <>
            <span className="whitespace-nowrap">
              <b>{owned}</b> {t("DashAvailableOwned")}
            </span>
            {" · "}
            <span className="whitespace-nowrap">
              <b>{sourced}</b> {t("DashAvailableSourced")}
            </span>
          </>
        )}
      </p>
      {aging === undefined ? (
        <Skeleton className="mt-4 h-16" />
      ) : !complete ? (
        <p>{t("FigureUnavailable")}</p>
      ) : (
        <>
          <div
            aria-hidden
            className="mt-5 flex h-3 gap-1 overflow-hidden rounded-full"
          >
            {buckets.map((b) => (
              <span
                key={b.bucket}
                style={{ flex: b.count }}
                className={ageColor[b.bucket]}
              />
            ))}
          </div>
          <dl className="mt-4 grid grid-cols-4 gap-1">
            {buckets.map((b) => (
              <div key={b.bucket}>
                <dt className="flex items-center gap-1.5 text-sm">
                  <span
                    className={"size-2 rounded-full " + ageColor[b.bucket]}
                  />
                  <bdi dir="ltr">{b.bucket === "90+" ? "91+" : b.bucket}</bdi>
                </dt>
                <dd className="mt-1 text-xl font-semibold">{b.count ?? "—"}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
    </section>
  );
}

const ageColor = {
  "0-30": "bg-teal-500",
  "31-60": "bg-indigo-500",
  "61-90": "bg-amber-500",
  "90+": "bg-rose-500",
};
const stages = {
  NEW: "StageNew",
  CONTACTED: "StageContacted",
  INTERESTED: "Interested",
  TEST_DRIVE: "StageTestDrive",
  NEGOTIATION: "StageNegotiation",
  RESERVED: "Reserved",
} as const;
export function Pipeline({ orgId, stats }: Summary) {
  const { t } = useLanguage();
  const counts = stats?.leadsByStage;
  return (
    <section className={panel}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex min-w-0 items-center gap-1.5 text-base font-semibold rtl:max-sm:text-[15px] sm:gap-2 sm:text-lg">
          <UsersRound
            size={20}
            className="hidden shrink-0 min-[370px]:block rtl:max-sm:hidden"
          />
          {t("ActiveLeads")}{" "}
          <span className="shrink-0 whitespace-nowrap rounded-md bg-indigo-500/10 px-1.5 text-sm sm:px-2 sm:text-base text-indigo-700 dark:text-indigo-300">
            {stats?.activeLeads ?? "—"}
          </span>
        </h2>
        <Jump href={"/" + orgId + "/leads"} label={t("DashLeadsLink")} />
      </div>
      {stats === undefined ? (
        <Skeleton className="mt-3 h-40" />
      ) : stats?.activeLeads === 0 ? (
        <p className="py-6">{t("NoActiveLeads")}</p>
      ) : !counts ? (
        <p>{t("FigureUnavailable")}</p>
      ) : (
        <dl className="mt-3 grid grid-cols-[auto_1fr_auto] items-center gap-x-4 gap-y-3 text-sm">
          {(Object.keys(stages) as (keyof typeof stages)[]).map((key) => (
            <div key={key} className="contents">
              <dt>{t(stages[key])}</dt>
              <dd className="col-span-2 grid grid-cols-subgrid items-center font-semibold tabular-nums">
                <div
                  aria-hidden
                  className="h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800"
                >
                  <div
                    className="h-full rounded-full bg-indigo-500 dark:bg-indigo-400"
                    style={{
                      width:
                        stats?.activeLeads && counts[key] != null
                          ? (100 * counts[key]) / stats.activeLeads + "%"
                          : "0%",
                    }}
                  />
                </div>
                <span className="text-end">{counts[key] ?? "—"}</span>
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

export function Quality({
  orgId,
  vehicles,
  customers,
  standalone,
}: Org & { vehicles: boolean; customers: boolean; standalone: boolean }) {
  const { t } = useLanguage();
  const data = useQuery(api.dashboard.dataQualityStats, { orgId });
  if (data === undefined) return <Skeleton className="h-16" />;
  const rows = [
    {
      label: "CustomersMissingPhone",
      value: customers && data?.customersMissingPhone,
      path: "customers",
    },
    {
      label: "CustomersMissingEmail",
      value: customers && data?.customersMissingEmail,
      path: "customers",
    },
    {
      label: "VehiclesVinWarning",
      value: vehicles && data?.vehiclesWithVinWarning,
      path: "vehicles",
    },
  ].filter((row) => row.value);
  if (!rows.length)
    return standalone ? (
      <Jump href={`/${orgId}/customers`} label={t("Customers")} />
    ) : null;
  return (
    <section className="grid items-center gap-x-6 gap-y-1 md:grid-cols-3 rounded-2xl border bg-card px-5 py-3">
      <h2 className="col-span-full font-semibold">{t("DashboardRecords")}</h2>
      {rows.map(({ label, value, path }) => (
        <Link
          prefetch={false}
          key={label}
          href={"/" + orgId + "/" + path}
          className="flex min-h-10 items-center gap-2 text-sm hover:underline"
        >
          <strong className="rounded-md bg-amber-500/15 px-2 py-1 text-amber-800 dark:text-amber-300">
            {value}
          </strong>
          {t(label)}
        </Link>
      ))}
    </section>
  );
}
