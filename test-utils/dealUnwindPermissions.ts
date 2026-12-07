/**
 * The permission sets the paid-deal unwind suites seed their actors with (SCRUM-693 / 713 / 724).
 */
import { DEFAULT_ROLE_TEMPLATES } from "../convex/utils/permissions";

export const ALL_PERMS = [
  "create:sales", "view:sales", "edit:sales",
  "view:vehicles", "create:vehicles", "edit:vehicles",
  "view:customers", "create:customers",
  "approve:requests",
  "view:finance_applications", "create:finance_application",
  "review:finance_application", "approve:finance_application",
  "manage:supplier_settlement", "cancel:closed_deal", "confirm:finance_disbursement",
  "verify:finance_documents", "register:vehicle_handover",
  "register:expected_payment",
  "manage:finance", "view:finance",
  "view:commissions", "manage:commissions",
  "view:reports", "manage:settings",
];
/** SALES: no cancel, no disbursement, no finance view. */
export const SALES_PERMS = ALL_PERMS.filter(
  (p) => !["manage:supplier_settlement", "cancel:closed_deal", "confirm:finance_disbursement", "view:finance", "manage:finance"].includes(p)
);
/** Can refund (disbursement + finance view) but not cancel a closed deal. */
export const CASHIER_PERMS = ALL_PERMS.filter((p) => p !== "cancel:closed_deal");
/** The seeded MANAGER role template exactly as shipped: no VIEW_FINANCE (SCRUM-713). */
export const TEMPLATE_MANAGER_PERMS = DEFAULT_ROLE_TEMPLATES.find((r) => r.name === "MANAGER")!.permissions as string[];
