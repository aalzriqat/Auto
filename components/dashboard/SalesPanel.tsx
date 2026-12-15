import { useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  type XAxisTickContentProps,
} from "recharts";
import { CalendarDays, ChartColumn, Table2 } from "lucide-react";
import type { FunctionReturnType } from "convex/server";
import type { api } from "@/convex/_generated/api";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { formatMoneyDisplay, moneyDisplayLabel } from "@/lib/moneyDisplay";
import { Skeleton } from "@/components/ui/skeleton";

export type Stats = FunctionReturnType<typeof api.dashboard.stats>;
const periods = {
  DAY: "DashDay",
  MONTH: "DashMonth",
  YEAR: "DashYear",
  ALL_TIME: "AllTime",
};
export type Period = keyof typeof periods;

// The API returns category labels, not timestamps. Translate known tokens
// without parsing a date, changing the time zone, or filling missing days.
const arabicMonths: Record<string, string> = {
  Jan: "يناير",
  Feb: "فبراير",
  Mar: "مارس",
  Apr: "أبريل",
  May: "مايو",
  Jun: "يونيو",
  Jul: "يوليو",
  Aug: "أغسطس",
  Sep: "سبتمبر",
  Oct: "أكتوبر",
  Nov: "نوفمبر",
  Dec: "ديسمبر",
};
function arabicPeriod(name: string) {
  const [month, value] = name.split(" ");
  if (arabicMonths[month] && value)
    return value.length === 4
      ? arabicMonths[month] + " " + value
      : value + " " + arabicMonths[month];
  return name.replace(/ AM$/, " ص").replace(/ PM$/, " م");
}

// Keep the same labelled categories at every width. Stagger whole dates
// on narrow cards, anchoring each label to its own bar center.
function periodTick({ x, y, payload, index }: XAxisTickContentProps) {
  return (
    <text
      x={x}
      y={y}
      dy={12}
      fill="#e0e7ff"
      textAnchor="middle"
      fontSize={12}
      className={
        index % 2
          ? "text-[11px] translate-y-4 @[560px]:translate-y-0 @[560px]:text-xs"
          : "text-[11px] @[560px]:text-xs"
      }
    >
      {String(payload.value)}
    </text>
  );
}
const axisFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const largeAxisFormat = new Intl.NumberFormat("en-US", { notation: "compact" });
function scaleLabel(value: number) {
  return (Math.abs(value) >= 100000 ? largeAxisFormat : axisFormat).format(
    value,
  );
}

export function SalesPanel({
  stats,
  currency,
  period,
  onChange,
}: {
  stats: Stats | undefined;
  currency?: string;
  period: Period;
  onChange: (value: Period) => void;
}) {
  const { t, locale, isRtl } = useLanguage();
  const [table, setTable] = useState(false);
  const points = (stats?.salesTrend ?? []).map((point) =>
    isRtl && point?.name ? { ...point, name: arabicPeriod(point.name) } : point,
  );
  const capped =
    stats?.salesVolumeThisMonth === null ||
    stats?.salesThisMonth === null ||
    points.some((p) => p?.Revenue === null);
  const gross = stats?.salesVolumeBasis === "GROSS_TRANSACTION_VALUE";
  const basis = gross ? t("GrossTransactionValue") : t("Revenue");
  const valid =
    currency &&
    (gross || stats?.salesVolumeBasis === "ACCOUNTING_TURNOVER") &&
    !capped &&
    Number.isFinite(stats?.salesVolumeThisMonth);
  const unavailable = t("FigureUnavailable");
  const money = (n: unknown) =>
    currency && typeof n === "number" && Number.isFinite(n)
      ? formatMoneyDisplay(n, currency, locale)
      : unavailable;
  const partial = stats?.truncated?.turnover;
  const chart =
    valid &&
    points.length > 0 &&
    points.every((p) => p?.name && Number.isFinite(p.Revenue));
  // Reserve room for adjacent labels when a period has fewer bars.
  const tickCount = Math.min(
    points.length,
    8,
    Math.max(4, Math.ceil(points.length / 2)),
  );
  const edge = period === "MONTH" || period === "DAY" ? 19 : 27;
  const dates = chart
    ? Array.from(
        { length: tickCount },
        (_, i) =>
          points[
            Math.round((i * (points.length - 1)) / Math.max(1, tickCount - 1))
          ].name,
      )
    : [];
  return (
    <section className="relative flex min-w-0 flex-col gap-4 rounded-2xl bg-linear-to-br from-[#182343] via-[#202c60] to-[#373887] p-4 text-white shadow-sm sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">{t("SalesOverview")}</h2>
        <label className="flex items-center gap-1 rounded-lg border border-white/25 bg-white/10 px-2 text-sm">
          <CalendarDays size={16} aria-hidden />
          <select
            aria-label={t("SelectTimeRange")}
            className="min-h-10 cursor-pointer bg-transparent font-medium focus-visible:outline-2"
            value={period}
            onChange={(e) => onChange(e.target.value as Period)}
          >
            {Object.entries(periods).map(([id, key]) => (
              <option key={id} className="bg-slate-950 text-white" value={id}>
                {t(key)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {stats === undefined ? (
        <Skeleton
          role="status"
          aria-label={t("Loading")}
          className="h-52 bg-white/10"
        />
      ) : (
        <>
          <dl
            aria-live="polite"
            className="flex flex-wrap gap-x-6 gap-y-2 sm:gap-x-10"
          >
            <div>
              <dt className="text-sm text-indigo-100">{basis}</dt>
              <dd className="mt-1 text-2xl font-bold tracking-tight tabular-nums sm:text-4xl">
                <bdi dir="ltr">
                  {valid ? money(stats?.salesVolumeThisMonth) : unavailable}
                  {valid && partial ? "+" : ""}
                </bdi>
              </dd>
            </div>
            <div className="border-s border-white/20 ps-5 sm:ps-8">
              <dt className="text-sm text-indigo-100">{t("VehiclesSold")}</dt>
              <dd className="mt-1 text-2xl font-bold tabular-nums sm:text-4xl">
                {capped ? unavailable : (stats?.salesThisMonth ?? unavailable)}
              </dd>
            </div>
          </dl>
          {capped || partial ? (
            <p role="status" className="text-sm text-amber-200">
              {t(capped ? "FiguresUnavailableExplain" : "PartialTotalExplain")}
            </p>
          ) : null}
          {chart ? (
            <div className="mt-auto">
              {table ? (
                <div tabIndex={0} className="max-h-40 overflow-auto">
                  <table className="w-full text-start text-sm">
                    <thead>
                      <tr>
                        <th className="text-start">{t("DashPeriod")}</th>
                        <th className="text-end">{basis}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {points.map((p) => (
                        <tr key={p.name} className="border-t border-white/15">
                          <th
                            scope="row"
                            className="py-1 text-start font-normal"
                          >
                            <bdi>{p.name}</bdi>
                          </th>
                          <td className="text-end">
                            <bdi dir="ltr">{money(p.Revenue)}</bdi>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div dir="ltr" className="@container h-[136px]">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={points}
                      barCategoryGap="3%"
                      margin={{
                        left: isRtl ? edge : 0,
                        right: isRtl ? 0 : edge,
                        top: 8,
                        bottom: 0,
                      }}
                      title={basis}
                    >
                      <defs>
                        <linearGradient
                          id="dashboard-bars"
                          x1="0"
                          y1="0"
                          x2="0"
                          y2="1"
                        >
                          <stop stopColor="#75f6de" />
                          <stop offset="1" stopColor="#59b8ed" />
                        </linearGradient>
                      </defs>
                      <CartesianGrid
                        vertical={false}
                        syncWithTicks
                        stroke="#ffffff30"
                        strokeDasharray="3 5"
                      />
                      <YAxis
                        width={45}
                        orientation={isRtl ? "right" : "left"}
                        tickCount={3}
                        tickFormatter={scaleLabel}
                        tick={{ fill: "#e0e7ff", fontSize: 11 }}
                        tickLine={false}
                        axisLine={false}
                      />
                      <XAxis
                        reversed={isRtl}
                        dataKey="name"
                        tick={periodTick}
                        height={38}
                        tickSize={0}
                        ticks={dates}
                        tickLine={false}
                        axisLine={false}
                        interval={0}
                        tickMargin={3}
                      />
                      <Tooltip
                        cursor={{ fill: "#ffffff12" }}
                        content={({ active, payload, label }) =>
                          active && payload?.length ? (
                            <div className="rounded-lg bg-white px-3 py-2 text-sm text-slate-900 shadow">
                              <bdi>{label}</bdi>
                              <br />
                              <strong>{money(payload[0]?.value)}</strong>
                            </div>
                          ) : null
                        }
                      />
                      <Bar
                        dataKey="Revenue"
                        name={basis}
                        maxBarSize={32}
                        radius={[4, 4, 0, 0]}
                        fill="url(#dashboard-bars)"
                        isAnimationActive={false}
                      />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
              <div className="flex items-center justify-between gap-2 text-sm text-indigo-100">
                <span>
                  {basis} · {moneyDisplayLabel(currency ?? "", locale)}
                </span>
                <button
                  type="button"
                  className="mt-1 flex min-h-9 items-center gap-2 rounded text-sm text-indigo-100 hover:underline"
                  onClick={() => setTable(!table)}
                >
                  {table ? <ChartColumn size={16} /> : <Table2 size={16} />}
                  {t(table ? "DashChart" : "DashTable")}
                </button>
              </div>
            </div>
          ) : (
            !capped && (
              <p className="my-auto py-6 text-sm text-indigo-100">
                {valid && stats?.salesThisMonth === 0
                  ? t("NoSalesFoundPeriod")
                  : unavailable}
              </p>
            )
          )}
        </>
      )}
    </section>
  );
}
