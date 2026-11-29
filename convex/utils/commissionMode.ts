/**
 * The commission mode an organization actually runs under.
 *
 * SCRUM-778 c23819 (ruling 6 of SCRUM-760 c23812, 2026-10-28): an unset
 * mode means MANUAL. Automatic commissions require an explicit stored AUTO opt-in made
 * through `orgSettings.setCommissionMode`, which is audited and is the only
 * writer of the mode. Every reader, backend and screen, resolves the mode here
 * so the ledger and the page showing it cannot disagree about an unset setting.
 * Resolving at read time means old organizations need no settings migration
 * and existing commission amounts are left untouched.
 *
 * Scope: the SALE commission (`orgSettings.commissionMode`). Purchase and
 * execution commissions (SCRUM-783) are separate settings.
 */
export type CommissionMode = "AUTO_TIERS" | "AUTO_MEMBER" | "MANUAL";

export const DEFAULT_COMMISSION_MODE: CommissionMode = "MANUAL";

export function effectiveCommissionMode(
  settings: { commissionMode?: CommissionMode } | null | undefined
): CommissionMode {
  return settings?.commissionMode ?? DEFAULT_COMMISSION_MODE;
}

export function isAutoCommissionMode(mode: CommissionMode): boolean {
  return mode === "AUTO_MEMBER" || mode === "AUTO_TIERS";
}
