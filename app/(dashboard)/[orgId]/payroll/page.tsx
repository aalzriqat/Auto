"use client";
import { useState } from "react";
import {
  CalendarDays,
  Plus,
  HandCoins,
  UsersRound,
  LockKeyhole,
} from "lucide-react";
import { RoleGuard } from "@/components/auth/RoleGuard";
import { MoneySurfaceErrorBoundary } from "@/components/accounting/MoneySurfaceErrorBoundary";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { useOrg } from "@/components/providers/OrgProvider";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { HeldCommissionsSection } from "@/components/payroll/HeldCommissionsPanel";
import { usePayroll } from "@/components/payroll/usePayroll";
import { payrollPrimary } from "@/components/payroll/PayrollUI";
import { RunOverview } from "@/components/payroll/RunOverview";
import { RunReview, CreateRun } from "@/components/payroll/RunReview";
import { Salaries, Advances, IssueAdvance } from "@/components/payroll/Team";

export default function PayrollPage() {
  const { t } = useLanguage(),
    { activeOrgId } = useOrg();
  return (
    <RoleGuard permissions={["view:payroll"]}>
      <MoneySurfaceErrorBoundary
        key={activeOrgId}
        fallback={
          <p
            role="alert"
            className="rounded-xl border bg-card p-5 text-destructive"
          >
            {t("PayError")}
          </p>
        }
      >
        <PayrollContent />
      </MoneySurfaceErrorBoundary>
    </RoleGuard>
  );
}

const tabs = [
  ["PayRuns", CalendarDays],
  ["PayAdvances", HandCoins],
  ["PayTeam", UsersRound],
  ["PayHeld", LockKeyhole],
] as const;

function PayrollContent() {
  const p = usePayroll(),
    { t, canManage } = p;
  const [tab, setTab] = useState("PayRuns"),
    [modal, setModal] = useState("");
  const close = () => setModal("");
  const today = new Date();
  const currentOpen = p.runs?.some(
    (run) =>
      run.periodMonth === today.getMonth() + 1 &&
      run.periodYear === today.getFullYear() &&
      run.status !== "CANCELLED" &&
      run.status !== "PAID",
  );
  const createInHero =
    tab === "PayRuns" && p.runs?.length === 0 && !!p.compensation?.length;
  const readyForRun =
    tab === "PayRuns" &&
    p.runs &&
    (p.runs.length > 0 || !!p.compensation?.length) &&
    p.runs.every((run) => run.status === "CANCELLED" || run.status === "PAID");
  return (
    <div className="mx-auto max-w-[1400px] space-y-4 pb-6 text-slate-950 [overflow-wrap:anywhere] dark:text-slate-50">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold tracking-tight rtl:tracking-normal">
          {t("Payroll")}
        </h1>
        {canManage && (
          <div className="flex flex-wrap gap-2 max-sm:[&_button]:px-2.5 max-sm:[&_button]:text-xs">
            <Button
              data-new-advance
              variant={tab === "PayAdvances" ? "default" : "outline"}
              className="h-10 rounded-xl"
              onClick={() => setModal("advance")}
            >
              <HandCoins />
              {t(p.uncertainAdvance ? "PayRetry" : "RecordAdvance")}
            </Button>
            {!createInHero && (
              <div className="flex items-center gap-2">
                {currentOpen && (
                  <span
                    id="open-period"
                    className="hidden text-xs text-muted-foreground md:inline"
                  >
                    {t("PayMonthOpen")}
                  </span>
                )}
                <Button
                  aria-label={t("PayNew")}
                  aria-describedby={currentOpen ? "open-period" : undefined}
                  variant={readyForRun ? "default" : "outline"}
                  className={
                    readyForRun ? payrollPrimary + " h-10" : "h-10 rounded-xl"
                  }
                  onClick={() => setModal("create")}
                >
                  <Plus className="max-sm:hidden" />
                  <span>
                    {t("PayNew")}
                    {currentOpen && (
                      <span className="block text-[10px] leading-3 text-muted-foreground md:hidden">
                        {t("PayOpenShort")}
                      </span>
                    )}
                  </span>
                </Button>
              </div>
            )}
          </div>
        )}
      </header>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList
          aria-label={t("Payroll")}
          className="mb-2 flex h-auto w-full justify-start gap-2 rounded-none border-b bg-transparent p-0 max-sm:grid max-sm:grid-cols-4 max-sm:gap-0"
        >
          {tabs.map(([key, Icon]) => (
            <TabsTrigger
              aria-label={t(key)}
              value={key}
              key={key}
              className="min-h-12 gap-2 whitespace-normal rounded-none border-b-2 border-transparent px-3 py-2 text-center text-slate-600 data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:text-primary data-[state=active]:shadow-none max-sm:justify-start max-sm:flex-col max-sm:gap-1 max-sm:self-stretch max-sm:px-0.5 max-sm:text-xs dark:text-slate-300 dark:data-[state=active]:text-indigo-300"
            >
              <Icon size={17} />
              <span className="hidden sm:inline">{t(key)}</span>
              <span aria-hidden className="sm:hidden">
                {t(
                  key === "PayHeld"
                    ? "PayHeldShort"
                    : key === "PayTeam"
                      ? "PayTeamShort"
                      : key,
                )}
              </span>
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="PayRuns">
          <RunOverview
            onCreate={() => setModal("create")}
            p={p}
            onAdvances={() => setTab("PayAdvances")}
            onHeld={() => setTab("PayHeld")}
            onTeam={() => setTab("PayTeam")}
          />
        </TabsContent>
        <TabsContent value="PayAdvances">
          <Advances p={p} />
        </TabsContent>
        <TabsContent value="PayTeam">
          <Salaries p={p} />
        </TabsContent>
        <TabsContent value="PayHeld">
          {p.activeOrgId && (
            <HeldCommissionsSection
              orgId={p.activeOrgId}
              canOpenSale={p.canOpenSale}
            />
          )}
        </TabsContent>
      </Tabs>
      {p.openRun && <RunReview p={p} />}
      {canManage && modal === "advance" && <IssueAdvance p={p} close={close} />}
      {canManage && modal === "create" && (
        <CreateRun currentOpen={currentOpen} p={p} close={close} />
      )}
    </div>
  );
}
