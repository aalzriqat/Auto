import type { QueryCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import { PERMISSIONS, isSystemOwnerRole } from "../../utils/permissions";
import type { TenantAuthContext } from "../../utils/tenancy";

/** What the cockpit shows of the one PENDING set-off request (SCRUM-1068 D13). */
export interface PendingForwardSetOff {
  requestId: Id<"financeCompanyForwardSetOffRequests">;
  amountMinor: number;
  currency: string;
  adviceReference: string;
  reason: string;
  requestedByName: string;
  requestedAt: number;
  /** Computed here from the viewer's identity, never by the client. */
  viewerIsRequester: boolean;
}

/**
 * SCRUM-1068 D13: the PENDING finance-company forward set-off request on this deal, or null.
 *
 * Shown only to a viewer holding exactly what the request, approve and cancel doors require
 * (CONFIRM_FINANCE_DISBURSEMENT + VIEW_FINANCE; the owner role holds everything). Everyone else gets null, which
 * says nothing about whether a request exists. The doors remain the real block; this only decides what is drawn.
 *
 * One indexed read (`by_org_application_status`, `.first()` - the request door allows one PENDING row per deal)
 * plus one `get` for the requester's name. Both reads are scoped by the application's own org.
 */
export async function readPendingForwardSetOff(
  ctx: QueryCtx,
  app: Doc<"financeApplications">,
  auth: Pick<TenantAuthContext, "user" | "role">,
): Promise<PendingForwardSetOff | null> {
  const { user, role } = auth;
  const mayAct =
    isSystemOwnerRole(role) ||
    (role.permissions.includes(PERMISSIONS.CONFIRM_FINANCE_DISBURSEMENT) &&
      role.permissions.includes(PERMISSIONS.VIEW_FINANCE));
  if (!mayAct) return null;

  const request = await ctx.db
    .query("financeCompanyForwardSetOffRequests")
    .withIndex("by_org_application_status", (q) =>
      q.eq("orgId", app.orgId).eq("applicationId", app._id).eq("status", "PENDING"),
    )
    .first();
  if (request === null) return null;

  const requester = await ctx.db.get(request.requestedBy);
  return {
    requestId: request._id,
    amountMinor: request.amountMinor,
    currency: request.currency,
    adviceReference: request.adviceReference,
    reason: request.reason,
    requestedByName: requester?.name ?? "",
    requestedAt: request.requestedAt,
    viewerIsRequester: request.requestedBy === user._id,
  };
}
