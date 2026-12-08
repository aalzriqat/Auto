import type { QueryCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import { isSystemOwnerRole } from "../../utils/permissions";
import { NEEDS_SET_OFF_PERMS } from "../../utils/financeSetOffRead";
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
  /** Computed here: may act, is not the requester, and is not in a support (impersonation) session - the approve door's own refusals. */
  viewerMayApprove: boolean;
}

/**
 * SCRUM-1068 D13: the PENDING finance-company forward set-off request on this deal, or null.
 *
 * Shown only to a viewer holding exactly what the request, approve and cancel doors require
 * (NEEDS_SET_OFF_PERMS; the owner role is exempt, as in requireTenantAuth). Everyone else gets null, which
 * says nothing about whether a request exists. The doors remain the real block; this only decides what is drawn.
 *
 * One indexed read (`by_org_application_status`, `.first()` - the request door allows one PENDING row per deal)
 * plus one `get` for the requester's name (a `users` row is not org-scoped; only the name is read).
 *
 * `viewerMayApprove` repeats the approve door's own refusals: the requester, and a support session (`membership.impersonationGrantId`).
 * The object is NOT hidden in a support session; only that flag changes.
 */
export async function readPendingForwardSetOff(
  ctx: QueryCtx,
  app: Doc<"financeApplications">,
  auth: Pick<TenantAuthContext, "user" | "role">,
): Promise<PendingForwardSetOff | null> {
  const { user, role } = auth;
  const mayAct = isSystemOwnerRole(role) || NEEDS_SET_OFF_PERMS.every((permission) => role.permissions.includes(permission));
  if (!mayAct) return null;

  const request = await ctx.db
    .query("financeCompanyForwardSetOffRequests")
    .withIndex("by_org_application_status", (q) =>
      q.eq("orgId", app.orgId).eq("applicationId", app._id).eq("status", "PENDING"),
    )
    .first();
  if (request === null) return null;

  const requester = await ctx.db.get(request.requestedBy);
  const viewerIsRequester = request.requestedBy === user._id;
  // The same membership row `requireTenantAuth` loaded for this viewer (one indexed read); the approve door refuses a support session on it.
  const membership = await ctx.db
    .query("memberships")
    .withIndex("by_org_user", (q) => q.eq("orgId", app.orgId).eq("userId", user._id))
    .unique();
  return {
    requestId: request._id,
    amountMinor: request.amountMinor,
    currency: request.currency,
    adviceReference: request.adviceReference,
    reason: request.reason,
    requestedByName: requester?.name ?? "",
    requestedAt: request.requestedAt,
    viewerIsRequester,
    viewerMayApprove: !viewerIsRequester && membership !== null && !membership.impersonationGrantId,
  };
}
