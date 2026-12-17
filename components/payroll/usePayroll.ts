"use client";

import { useState } from "react";
import { useQuery, useMutation, usePaginatedQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { useOrg } from "@/components/providers/OrgProvider";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { useCurrency } from "@/hooks/useCurrency";
import { toast } from "@/components/ui/sonner";
import { useCommandIdentity } from "@/hooks/useCommandIdentity";
import { getLocalizedErrorMessage, isConvexError } from "@/lib/errors";
export const METHODS = ["CASH", "BANK_TRANSFER", "CHEQUE", "CARD"] as const;
export type PayrollMethod = (typeof METHODS)[number];
export const recoveryUsesBank = (method: PayrollMethod) =>
  method === "BANK_TRANSFER" || method === "CARD";

export function usePayroll() {
  const { activeOrgId } = useOrg();
  const { t, locale } = useLanguage();
  const { code } = useCurrency();

  const myPermissions = useQuery(
    api.memberships.getMyMembership,
    activeOrgId ? { orgId: activeOrgId } : "skip",
  )?.permissions;
  const canManage = myPermissions?.includes("manage:payroll") ?? false;

  const { results: members, status: memberStatus } = usePaginatedQuery(
    api.memberships.list,
    activeOrgId ? { orgId: activeOrgId } : "skip",
    { initialNumItems: 100 },
  );
  const compensation = useQuery(
    api.payroll.listCompensation,
    activeOrgId ? { orgId: activeOrgId } : "skip",
  );
  const advances = useQuery(
    api.payroll.listAdvances,
    activeOrgId ? { orgId: activeOrgId } : "skip",
  );
  const runs = useQuery(
    api.payroll.listRuns,
    activeOrgId ? { orgId: activeOrgId } : "skip",
  );
  const payrollBanks = useQuery(
    api.payroll.listPayrollBankOptions,
    activeOrgId && canManage ? { orgId: activeOrgId } : "skip",
  );

  const setCompensation = useMutation(api.payroll.setCompensation);
  const recordAdvance = useMutation(api.payroll.recordAdvance);
  const commandId = useCommandIdentity();
  const recoverAdvance = useMutation(api.payroll.recoverAdvance);
  const createRun = useMutation(api.payroll.createRun);
  const approveRun = useMutation(api.payroll.approveRun);
  const payRun = useMutation(api.payroll.payRun);
  const cancelRun = useMutation(api.payroll.cancelRun);

  const [salaryDrafts, setSalaryDrafts] = useState<Record<string, string>>({});
  const [advUser, setAdvUser] = useState("");
  const [advAmount, setAdvAmount] = useState("");
  const [advMethod, setAdvMethod] = useState<(typeof METHODS)[number]>("CASH");
  const [advBankId, setAdvBankId] = useState("");
  const [uncertainAdvance, setUncertainAdvance] = useState(false);
  const [uncertainAdvanceBankName, setUncertainAdvanceBankName] = useState<
    string | null
  >(null);
  // Locks the "Record advance" button while a disbursement is in flight.
  const [submittingAdvance, setSubmittingAdvance] = useState(false);
  // How the money actually moved — advance recoveries and payroll payments hit
  // different GL cash accounts depending on the method, so neither is hardcoded.
  // Per-advance so changing one row's method never silently changes another's.
  const [recoverMethods, setRecoverMethods] = useState<
    Record<string, (typeof METHODS)[number]>
  >({});
  const [recoverBankIds, setRecoverBankIds] = useState<Record<string, string>>(
    {},
  );
  const [uncertainRecoveries, setUncertainRecoveries] = useState<Set<string>>(
    new Set(),
  );
  const [uncertainRecoveryBankNames, setUncertainRecoveryBankNames] = useState<
    Record<string, string>
  >({});
  // Per-advance partial repayment amount (blank = recover the full balance).
  const [recoverAmounts, setRecoverAmounts] = useState<Record<string, string>>(
    {},
  );
  // Advances with a repayment in flight — the row's button is disabled so a
  // double-click can't book a second partial recovery against the re-read balance.
  const [recoveringIds, setRecoveringIds] = useState<Set<string>>(new Set());
  const [payMethods, setPayMethods] = useState<Record<string, PayrollMethod>>(
    {},
  );
  const [payBankIds, setPayBankIds] = useState<Record<string, string>>({});
  const [uncertainRun, setUncertainRun] = useState<string | null>(null);
  const [uncertainRunBankName, setUncertainRunBankName] = useState<
    string | null
  >(null);
  const [runYear, setRunYear] = useState(String(new Date().getFullYear()));
  const [runMonth, setRunMonth] = useState(String(new Date().getMonth() + 1));
  const [openRun, setOpenRun] = useState<Id<"payrollRuns"> | null>(null);

  const salaryByUser = new Map<Id<"users">, number>(
    (compensation ?? []).map((c) => [c.userId, c.monthlySalary]),
  );
  const bankIsOffered = (id: string) =>
    !!id &&
    !!payrollBanks &&
    !payrollBanks.truncated &&
    payrollBanks.banks.some((bank) => bank._id === id);

  // Clear a frozen payment only when the server reports a changed status.
  // Missing or loading rows are not evidence that the retry has resolved.
  const pending = uncertainRun && runs?.find((run) => run._id === uncertainRun);
  if (pending && pending.status !== "APPROVED") {
    setUncertainRun(null);
    setUncertainRunBankName(null);
  }

  async function saveSalary(userId: string) {
    if (!activeOrgId) return;
    const value = Number.parseFloat(salaryDrafts[userId]);
    if (Number.isNaN(value) || value < 0) return;
    try {
      await setCompensation({
        orgId: activeOrgId,
        userId: userId as Id<"users">,
        monthlySalary: value,
      });
      toast.success(t("Saved"));
      setSalaryDrafts((d) => {
        const n = { ...d };
        delete n[userId];
        return n;
      });
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  }

  async function submitAdvance() {
    if (!activeOrgId || !advUser || submittingAdvance) return;
    if (
      advMethod !== "CASH" &&
      !uncertainAdvance &&
      !bankIsOffered(advBankId)
    ) {
      toast.error(t("DirectPaymentBankRequired"));
      return;
    }
    const value = Number.parseFloat(advAmount);
    if (Number.isNaN(value) || value <= 0) return;
    // Issuing an advance disburses cash. SCRUM-57: the identity is held for
    // THIS intent across retries — a fresh key per attempt would have made a
    // lost response into a second disbursement, which the in-flight lock cannot
    // prevent because it only guards concurrent clicks within one mount.
    const intent = `record-advance:${advUser}`;
    const idempotencyKey = commandId.for(intent);
    setSubmittingAdvance(true);
    try {
      await recordAdvance({
        orgId: activeOrgId,
        userId: advUser as Id<"users">,
        amount: value,
        method: advMethod,
        bankAccountId:
          advMethod === "CASH" ? undefined : (advBankId as Id<"bankAccounts">),
        idempotencyKey,
      });
      commandId.retire(intent);
      setUncertainAdvance(false);
      setUncertainAdvanceBankName(null);
      toast.success(t("AdvanceRecorded"));
      setAdvUser("");
      setAdvAmount("");
      setAdvBankId("");
      return true;
    } catch (e) {
      if (isConvexError(e)) {
        commandId.retire(intent);
        setUncertainAdvance(false);
        setUncertainAdvanceBankName(null);
      } else {
        setUncertainAdvance(true);
        setUncertainAdvanceBankName(
          payrollBanks?.banks.find((bank) => bank._id === advBankId)?.name ??
            advBankId,
        );
      }
      toast.error(getLocalizedErrorMessage(e, t));
    } finally {
      setSubmittingAdvance(false);
    }
  }

  async function doRecover(advanceId: string) {
    if (!activeOrgId || recoveringIds.has(advanceId)) return;
    const raw = (recoverAmounts[advanceId] ?? "").trim();
    // Blank = recover the full outstanding balance. A NON-blank entry must be a
    // valid positive number — an invalid/zero/negative value is a mistake and
    // must be rejected, NOT silently coerced into a full repayment.
    let amount: number | undefined;
    if (raw !== "") {
      const parsed = Number.parseFloat(raw);
      if (Number.isNaN(parsed) || parsed <= 0) {
        toast.error(t("InvalidRepaymentAmount"));
        return;
      }
      amount = parsed;
    }
    const method = recoverMethods[advanceId] ?? "CASH";
    const bankId = recoverBankIds[advanceId] ?? "";
    if (
      recoveryUsesBank(method) &&
      !uncertainRecoveries.has(advanceId) &&
      !bankIsOffered(bankId)
    ) {
      toast.error(t("DirectPaymentBankRequired"));
      return;
    }
    // SCRUM-57: held for THIS repayment intent across retries, and retired on
    // success so a later genuine repayment of the same advance is a new
    // command. A fresh key per attempt deduped nothing after a lost response.
    const intent = `recover-advance:${advanceId}`;
    const idempotencyKey = commandId.for(intent);
    setRecoveringIds((s) => new Set(s).add(advanceId));
    try {
      await recoverAdvance({
        orgId: activeOrgId,
        advanceId: advanceId as Id<"employeeAdvances">,
        method,
        amount,
        bankAccountId: recoveryUsesBank(method)
          ? (bankId as Id<"bankAccounts">)
          : undefined,
        idempotencyKey,
      });
      commandId.retire(intent);
      setUncertainRecoveries((current) => {
        const next = new Set(current);
        next.delete(advanceId);
        return next;
      });
      setUncertainRecoveryBankNames((current) => {
        const next = { ...current };
        delete next[advanceId];
        return next;
      });
      toast.success(t("AdvanceRecovered"));
      setRecoverAmounts((m) => {
        const n = { ...m };
        delete n[advanceId];
        return n;
      });
      setRecoverBankIds((m) => {
        const n = { ...m };
        delete n[advanceId];
        return n;
      });
      return true;
    } catch (e) {
      if (isConvexError(e)) {
        commandId.retire(intent);
        setUncertainRecoveries((current) => {
          const next = new Set(current);
          next.delete(advanceId);
          return next;
        });
        setUncertainRecoveryBankNames((current) => {
          const next = { ...current };
          delete next[advanceId];
          return next;
        });
      } else {
        setUncertainRecoveries((current) => new Set(current).add(advanceId));
        setUncertainRecoveryBankNames((current) => ({
          ...current,
          [advanceId]:
            payrollBanks?.banks.find((bank) => bank._id === bankId)?.name ??
            bankId,
        }));
      }
      toast.error(getLocalizedErrorMessage(e, t));
    } finally {
      setRecoveringIds((s) => {
        const n = new Set(s);
        n.delete(advanceId);
        return n;
      });
    }
  }

  async function doAction(fn: () => Promise<unknown>, ok: string) {
    try {
      await fn();
      toast.success(t(ok));
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  }

  async function payRunHandler(runId: Id<"payrollRuns">) {
    if (!activeOrgId) return;
    const method = payMethods[runId] ?? "BANK_TRANSFER";
    const bankId = payBankIds[runId] ?? "";
    if (method !== "CASH" && uncertainRun !== runId && !bankIsOffered(bankId)) {
      toast.error(t("DirectPaymentBankRequired"));
      return;
    }
    try {
      const res = await payRun({
        orgId: activeOrgId,
        runId,
        method,
        bankAccountId:
          method === "CASH" ? undefined : (bankId as Id<"bankAccounts">),
      });
      setUncertainRun(null);
      setUncertainRunBankName(null);
      // Payment recomputes from live state; if a payslip drifted from the
      // approved amount the run is sent back for re-approval instead of paying.
      if (res?.status === "NEEDS_REAPPROVAL") {
        toast.error(t("PayrollNeedsReapproval"));
      } else {
        toast.success(t("PayrollRunPaid"));
      }
    } catch (e) {
      if (isConvexError(e)) {
        setUncertainRun(null);
        setUncertainRunBankName(null);
      } else {
        setUncertainRun(runId);
        setUncertainRunBankName(
          payrollBanks?.banks.find((bank) => bank._id === bankId)?.name ??
            bankId,
        );
      }
      toast.error(getLocalizedErrorMessage(e, t));
    }
  }

  const runItems = useQuery(
    api.payroll.listRunItems,
    activeOrgId && openRun ? { orgId: activeOrgId, runId: openRun } : "skip",
  );
  return {
    activeOrgId,
    t,
    locale,
    code,
    canManage,
    canOpenSale: myPermissions?.includes("view:sales") ?? false,
    members,
    memberStatus,
    compensation,
    advances,
    runs,
    payrollBanks,
    bankIsOffered,
    runItems,
    salaryDrafts,
    setSalaryDrafts,
    salaryByUser,
    saveSalary,
    advUser,
    setAdvUser,
    advAmount,
    setAdvAmount,
    advMethod,
    setAdvMethod,
    advBankId,
    setAdvBankId,
    uncertainAdvance,
    uncertainAdvanceBankName,
    submittingAdvance,
    submitAdvance,
    recoverMethods,
    setRecoverMethods,
    recoverBankIds,
    setRecoverBankIds,
    uncertainRecoveries,
    uncertainRecoveryBankNames,
    recoverAmounts,
    setRecoverAmounts,
    recoveringIds,
    doRecover,
    payMethods,
    setPayMethods,
    payBankIds,
    setPayBankIds,
    uncertainRun,
    uncertainRunBankName,
    runYear,
    setRunYear,
    runMonth,
    setRunMonth,
    openRun,
    setOpenRun,
    payRunHandler,
    create: () =>
      doAction(
        () =>
          createRun({
            orgId: activeOrgId!,
            periodYear: Number.parseInt(runYear, 10),
            periodMonth: Number.parseInt(runMonth, 10),
          }),
        "PayrollRunCreated",
      ),
    approve: (runId: Id<"payrollRuns">) =>
      doAction(
        () => approveRun({ orgId: activeOrgId!, runId }),
        "PayrollRunApproved",
      ),
    cancel: (runId: Id<"payrollRuns">) =>
      doAction(
        () => cancelRun({ orgId: activeOrgId!, runId }),
        "PayrollRunCancelled",
      ),
  };
}
export type Payroll = ReturnType<typeof usePayroll>;
export type Run = NonNullable<Payroll["runs"]>[number];
export type Advance = NonNullable<Payroll["advances"]>[number];
