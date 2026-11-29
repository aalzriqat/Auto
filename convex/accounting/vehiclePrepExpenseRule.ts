import { SYSTEM_KEYS } from "../utils/defaultChart";
import type { RuleResult } from "./postingRules";

export interface VehiclePrepExpenseReclassifiedPayload {
  vehicleId: string;
  amountMinor: number;
  currency: string;
}

/**
 * Migration-only reclassification: a prep expense (repair/maintenance/etc.)
 * that was posted to GENERAL_EXPENSE before inventory capitalization shipped,
 * for a vehicle still in stock. Moves the net amount out of the P&L and into
 * Vehicle Inventory — unlike ruleVehicleInventoryOpeningBalance this credits
 * General Expense (reversing the original mis-posting), not Retained
 * Earnings, since the amount already has a real GL home to come out of. Only
 * safe to run for expenses in a still-open accounting period — see
 * accountingMigration.ts's backfillVehicleInventoryOpeningBalances.
 * (Moved out of postingRules.ts under SCRUM-997 to keep that file from growing; the rule is unchanged.)
 */
export function ruleVehiclePrepExpenseReclassified(p: VehiclePrepExpenseReclassifiedPayload): RuleResult {
  const dims = { vehicleId: p.vehicleId };
  return {
    lines: [
      { accountSystemKey: SYSTEM_KEYS.VEHICLE_INVENTORY, debitMinor: p.amountMinor, creditMinor: 0, description: "Prep expense reclassified to inventory", ...dims },
      { accountSystemKey: SYSTEM_KEYS.GENERAL_EXPENSE, debitMinor: 0, creditMinor: p.amountMinor, description: "Reclassified out of general expense", ...dims },
    ],
    memo: "Vehicle prep expense reclassified (migration backfill)",
    category: "ADJUSTMENT",
  };
}
