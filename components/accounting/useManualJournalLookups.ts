"use client";

import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { usePermissions } from "@/hooks/use-permissions";

// bankAccounts.list requires this permission (PERMISSIONS.VIEW_FINANCE in convex/utils/permissions.ts); components may not import convex/utils.
const VIEW_FINANCE_PERMISSION = "view:finance";

/**
 * The chart of accounts and the bank accounts the manual journal screen reads (SCRUM-1057 D8).
 * Every account is returned (`activeAccounts` is the subset the form offers): whether a manual line is allowed on it is the server's rule, and the screen only warns.
 * The bank list needs finance viewing; a role without it gets `canViewBanks: false` instead of a query that throws.
 */
export function useManualJournalLookups(orgId: Id<"organizations"> | null | undefined) {
  const { isOwner, isLoading, hasPermission } = usePermissions();
  const canViewBanks = !isLoading && (isOwner || hasPermission(VIEW_FINANCE_PERMISSION));

  const accounts = useQuery(api.chartOfAccounts.list, orgId ? { orgId } : "skip");
  const banks = useQuery(api.bankAccounts.list, orgId && canViewBanks ? { orgId } : "skip");
  // The organization's real currency from the narrow query that reads it the way the server resolves a journal
  // (manualJournalCurrency.getManualJournalOrgCurrency, SCRUM-1143, view:finance). useCurrency / orgSettings.get need
  // view:settings and would leave a finance role guessing JOD, and dashboard.todayForRole also scans receivables and
  // cheques. A forbidden query throws in useQuery, so it is skipped without view:finance (the same gate as the bank
  // list). Unknown (loading, or no view:finance) stays null: the screen fails closed instead of guessing.
  const orgCurrencyValue = useQuery(api.manualJournalCurrency.getManualJournalOrgCurrency, orgId && canViewBanks ? { orgId } : "skip");
  const orgCurrency = typeof orgCurrencyValue === "string" && orgCurrencyValue ? orgCurrencyValue : null;
  return {
    // Every account, so a draft that names an account retired since can still be read; the form offers only the active ones.
    accounts: accounts ?? [],
    activeAccounts: (accounts ?? []).filter((a) => a.active),
    accountsLoading: accounts === undefined,
    banks: banks ?? [],
    banksLoading: canViewBanks && banks === undefined,
    canViewBanks,
    // True while the permission check itself is loading: the bank list is not requested yet.
    permissionsLoading: isLoading,
    orgCurrency,
    orgCurrencyLoading: canViewBanks && orgCurrencyValue === undefined,
  };
}
