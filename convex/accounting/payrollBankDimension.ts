import { SYSTEM_KEYS, type SystemKey } from "../utils/defaultChart";

/** A payroll posting names a physical bank account exactly when it posts to the bank control account. Moved out of postingRules.ts under the file-size ratchet (SCRUM-1019); unchanged. */
export function assertPayrollBankDimension(cashKey: SystemKey, bankAccountId: string | undefined): void {
  if (cashKey === SYSTEM_KEYS.BANK_ACCOUNT && !bankAccountId) {
    throw new Error("A physical bank account is required for a payroll bank posting.");
  }
  if (cashKey !== SYSTEM_KEYS.BANK_ACCOUNT && bankAccountId) {
    throw new Error("A non-bank payroll posting cannot name a bank account.");
  }
}
