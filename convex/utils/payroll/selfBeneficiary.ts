import { ConvexError } from "convex/values";
import type { Id } from "../../_generated/dataModel";
import { isSystemOwnerRole } from "../permissions";
import type { TenantAuthContext } from "../tenancy";

// Separation of duties for payroll actions. Moved verbatim out of convex/payroll.ts (SCRUM-1112 size split); behavior unchanged.

/**
 * Separation of duties: a non-owner with manage:payroll must not be the
 * beneficiary of their own payroll action (set their own salary, advance
 * themselves, or approve/pay a run that includes their own payslip). The owner
 * is the ultimate authority and is exempt so a one-person dealership still
 * works. Owner self-payment stays possible but is the explicit, audited actor.
 */
export function assertNotSelfBeneficiary(authCtx: TenantAuthContext, beneficiaryUserId: Id<"users">, action: string): void {
  if (isSystemOwnerRole(authCtx.role)) return;
  if (authCtx.user._id === beneficiaryUserId) {
    throw new ConvexError(
      `Only the organization owner can ${action}. Ask an owner to perform or approve this.`
    );
  }
}
