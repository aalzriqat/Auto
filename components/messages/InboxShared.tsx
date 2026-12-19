"use client";
import { useEffect, useState, type ReactNode } from "react";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { MoneySurfaceErrorBoundary } from "@/components/accounting/MoneySurfaceErrorBoundary";
import { Button } from "@/components/ui/button";
import { leadDate } from "@/components/leads/leadDates";

export function InboxBoundary({
  children,
  floating = false,
}: {
  children: ReactNode;
  floating?: boolean;
}) {
  const [attempt, retry] = useState(0);
  const { t } = useLanguage();
  return (
    <MoneySurfaceErrorBoundary
      key={attempt}
      fallback={
        <div
          role="alert"
          className={
            "flex flex-wrap items-center justify-center gap-3 rounded-xl border bg-card p-5 text-sm " +
            (floating ? "fixed z-50 top-20 end-3 shadow-xl" : "")
          }
        >
          {t("ChatInboxLoadFailed")}
          <Button variant="outline" onClick={() => retry(attempt + 1)}>
            {t("QueueRetry")}
          </Button>
        </div>
      }
    >
      {children}
    </MoneySurfaceErrorBoundary>
  );
}
export function InboxLoading() {
  const { t } = useLanguage();
  return (
    <div role="status" className="space-y-3 p-4">
      <span className="sr-only">{t("Loading")}</span>
      {[1, 2, 3].map((k) => (
        <div
          key={k}
          className="h-16 rounded-xl bg-muted motion-safe:animate-pulse"
        />
      ))}
    </div>
  );
}
const clocks = {
  ar: new Intl.RelativeTimeFormat("ar-JO-u-nu-latn", { style: "short" }),
  en: new Intl.RelativeTimeFormat("en", { style: "short" }),
};
export function useInboxTime() {
  const { locale, t } = useLanguage();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(id);
  }, []);
  return function inboxTime(stamp: number, waiting = false) {
    if (!Number.isFinite(stamp)) return null;
    const mins = Math.floor((now - stamp) / 60000);
    const relative = clocks[locale === "ar" ? "ar" : "en"];
    return (
      <time
        dateTime={new Date(stamp).toISOString()}
        title={leadDate(stamp, locale, true)}
        className={
          waiting
            ? "inline-flex flex-wrap items-center gap-x-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium tabular-nums " +
              (mins >= 240
                ? "bg-red-500/10 text-red-800 dark:text-red-300"
                : mins >= 60
                  ? "bg-amber-500/15 text-amber-900 dark:text-amber-200"
                  : "bg-muted text-muted-foreground")
            : "whitespace-nowrap tabular-nums"
        }
      >
        {waiting && t("InboxLatest")}{" "}
        <span className="whitespace-nowrap">
          {mins < 1
            ? t("InboxNow")
            : mins < 60
              ? relative.format(-mins, "minute")
              : mins < 1440
                ? relative.format(-Math.floor(mins / 60), "hour")
                : mins < 10080
                  ? relative.format(-Math.floor(mins / 1440), "day")
                  : leadDate(stamp, locale)}
        </span>
      </time>
    );
  };
}
