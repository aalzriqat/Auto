"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Wallet, Landmark, Banknote, ChevronDown } from "lucide-react";
import Link from "next/link";
import type { FunctionReturnType } from "convex/server";
import { usePaginatedQuery, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { Skeleton } from "@/components/ui/skeleton";
import { usePermissions } from "@/hooks/use-permissions";
import { formatExactMinorAmount, moneyDisplayLabel } from "@/lib/moneyDisplay";

const BANK_PAGE_SIZE = 12;
type DashboardBank = FunctionReturnType<
  typeof api.dashboardLiquidity.bankInventory
>["page"][number];

function DashboardBankRows({
  orgId,
  asOf,
  banks,
  verifiedBalances,
  inactiveLabel,
  amount,
}: {
  orgId: Id<"organizations">;
  asOf: number;
  banks: DashboardBank[];
  verifiedBalances: ReadonlyMap<Id<"bankAccounts">, number>;
  inactiveLabel: string;
  amount: (minor: number | null, currency: string) => ReactNode;
}) {
  const bankIds = banks
    .filter((bank) => !verifiedBalances.has(bank.id))
    .map((bank) => bank.id);
  const extraBalances = useQuery(
    api.dashboardLiquidity.bankBalancesForPage,
    bankIds.length ? { orgId, asOf, bankIds } : "skip",
  );
  const balancesById = new Map(
    extraBalances?.map((bank) => [bank.id, bank.balanceMinor]),
  );
  return banks.map((bank) => (
    <li
      key={bank.id}
      className="flex flex-wrap items-baseline justify-between gap-x-3 py-2"
    >
      <span className="min-w-0 break-words">
        {bank.name} <bdi className="text-muted-foreground">{bank.currency}</bdi>
        {!bank.active && (
          <span className="ms-2 text-muted-foreground">{inactiveLabel}</span>
        )}
      </span>
      <span className="font-medium tabular-nums">
        {!verifiedBalances.has(bank.id) && extraBalances === undefined ? (
          <Skeleton className="h-4 w-16" />
        ) : (
          amount(
            verifiedBalances.get(bank.id) ?? balancesById.get(bank.id) ?? null,
            bank.currency,
          )
        )}
      </span>
    </li>
  ));
}

export function DashboardLiquidity({ orgId }: { orgId: Id<"organizations"> }) {
  const { t, locale } = useLanguage();
  const [asOf, setAsOf] = useState(() => Date.now());
  useEffect(() => {
    const interval = window.setInterval(() => setAsOf(Date.now()), 60_000);
    return () => window.clearInterval(interval);
  }, []);
  const banks = usePaginatedQuery(
    api.dashboardLiquidity.bankInventory,
    { orgId },
    { initialNumItems: BANK_PAGE_SIZE },
  );
  const data = useQuery(api.dashboardLiquidity.liquidity, { orgId, asOf });
  const { canManageFinance } = usePermissions();

  if (data === undefined)
    return <Skeleton className="h-32 w-full rounded-2xl" />;
  if (data === null) return null;

  const byBank = new Map(
    data.banks?.map((bank) => [bank.id, bank.balanceMinor]),
  );
  const bankPages = Array.from(
    { length: Math.ceil((banks.results ?? []).length / BANK_PAGE_SIZE) },
    (_, index) => {
      const start = index * BANK_PAGE_SIZE;
      return banks.results.slice(start, start + BANK_PAGE_SIZE);
    },
  );
  const unavailable = t("FigureUnavailable");
  const amount = (minor: number | null, currency: string) =>
    !currency ? (
      <bdi>{unavailable}</bdi>
    ) : minor == null || !Number.isFinite(minor) ? (
      <bdi>
        {unavailable} · {moneyDisplayLabel(currency, locale)}
      </bdi>
    ) : (
      <bdi dir="ltr" className="inline-block max-w-full overflow-x-auto whitespace-nowrap align-bottom">
        {formatExactMinorAmount(minor, currency, "fixed")}
        {"\u00a0"}
        {moneyDisplayLabel(currency, locale)}
      </bdi>
    );

  const heading =
    "flex items-center gap-2 text-sm font-medium text-slate-600 dark:text-slate-300";
  const figures = "mt-1 text-xl font-semibold tabular-nums @min-[960px]:text-2xl";
  return (
    <div className="@container rounded-2xl border bg-card shadow-xs">
      <div className="grid divide-y @min-[840px]:grid-cols-3 @min-[840px]:divide-x @min-[840px]:divide-y-0">
        <section className="min-w-0 p-4 sm:px-6">
          <h2 className={heading}>
            <Wallet
              size={18}
              className="text-indigo-500 dark:text-indigo-300"
            />
            {t("DashboardCashAndBankTotal")}
          </h2>
          {data.cashAndBankTotals?.length ? (
            <ul className={figures}>
              {data.cashAndBankTotals.map((row) => (
                <li key={row.currency}>
                  {amount(row.balanceMinor, row.currency)}
                </li>
              ))}
            </ul>
          ) : (
            <p>{unavailable}</p>
          )}
        </section>
        <section className="min-w-0 p-4 sm:px-6">
          <h2 className={heading}>
            <Banknote size={18} className="text-teal-600 dark:text-teal-300" />
            {t("DashboardCashOnHand")}
          </h2>
          {data.cash?.length ? (
            <ul className={figures}>
              {data.cash.map((row) => (
                <li key={row.currency}>
                  {amount(row.balanceMinor, row.currency)}
                </li>
              ))}
            </ul>
          ) : (
            <p>{unavailable}</p>
          )}
        </section>
        <dl className="min-w-0 p-4 sm:px-6">
          <dt className={heading}>
            <Landmark size={18} className="text-blue-600 dark:text-blue-300" />
            {t("DashboardBankTotal")}
          </dt>
          <dd className={figures}>
            {data.bankTotals?.length
              ? data.bankTotals.map((row) => (
                  <div key={row.currency}>
                    {amount(row.balanceMinor, row.currency)}
                  </div>
                ))
              : unavailable}
          </dd>
        </dl>
      </div>
      <section className="relative border-t px-4 text-sm sm:px-6">
        <details className="group">
          <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 font-medium hover:underline">
            <ChevronDown size={16} className="group-open:rotate-180" />
            {t("DashboardBankAccounts")}
          </summary>
          <div className="border-t pb-3">
            {banks.status === "LoadingFirstPage" ? (
              <Skeleton className="mt-2 h-12 w-full" />
            ) : banks.results?.length ? (
              <ul className="mt-1 divide-y text-sm">
                {bankPages.map((page) => (
                  <DashboardBankRows
                    key={page[0].id}
                    orgId={orgId}
                    asOf={asOf}
                    banks={page}
                    verifiedBalances={byBank}
                    inactiveLabel={t("DashboardBankInactive")}
                    amount={amount}
                  />
                ))}
              </ul>
            ) : (
              banks.status === "Exhausted" && (
                <p className="mt-2">{t("DashboardNoBankAccounts")}</p>
              )
            )}
            {(banks.status === "CanLoadMore" ||
              banks.status === "LoadingMore") && (
              <button
                type="button"
                className="mt-2 text-sm font-medium underline"
                disabled={banks.status === "LoadingMore"}
                onClick={() => banks.loadMore(BANK_PAGE_SIZE)}
              >
                {t("DashboardLoadMoreBanks")}
              </button>
            )}
          </div>
        </details>
        {canManageFinance && (
          <Link
            className="absolute end-4 top-0 flex min-h-12 items-center text-sm font-medium text-indigo-700 hover:underline sm:end-6 dark:text-indigo-300"
            href={`/${orgId}/accounting?section=cash#bank-transfers`}
          >
            {t("BankTransfers")}
          </Link>
        )}
      </section>
    </div>
  );
}
