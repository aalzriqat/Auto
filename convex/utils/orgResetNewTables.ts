import type { ResetTable } from "./orgFinancialReset/resetTables";

// Moved out of convex/orgFinancialReset.ts (SCRUM-963 size ceiling); unchanged.
export const NEW_RESET_TABLES = [
  "vehicleCommitmentClaims", "commitmentRoots", "depositApplications", "financeCompanyForwards",
  "financeCompanyForwardSlices", "financeCompanyForwardSetOffRequests", "vehicles", "vehicleLandedCosts", "vehicleCostCorrections",
  "consignedSaleCorrections", "vehicleSupplierReceivables", "vehicleSupplierPayables", "vehiclePriceHistory",
  "vehicleOwnershipConversions", "vehicleReservations", "vehicleStatusRequests", "vehicleEdits", "test_drives",
  "workOrders", "vehicleValuations", "depositRequests", "depositVehicleHolds", "socialPosts", "profitApprovalRequests",
] as const satisfies readonly ResetTable[];
