/**
 * SCRUM-968 PR 2 (round 2): the two READ-ONLY queries the cash-balance screens need. They write nothing and judge nothing
 * themselves: the money is `applicationCashTerms` (the same shared terms function the request, the decision, the handover and
 * the completion use), the request rule is `cashBalanceRequestVerdict` (the function `requestBalanceApproval` calls), and the
 * validity is `approvalVerdict`. A screen therefore cannot offer what the server refuses, and cannot show a number the server
 * did not compute. Neither shows a cost price or any figure the deal cockpit does not already show.
 *
 * Precedent: `listRetainedCreditRefundApprovalQueue` (retainedCreditRefunds.ts), a narrow paginated approver inbox with a
 * capped page and the caller's own-request flag; and `dealCockpit` (applications.ts) for the deal viewer's permission.
 *
 * `Date.now()` is frozen inside a query, so every verdict here is display-only: the mutations re-judge at their own time.
 */
import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { query, type QueryCtx } from "./_generated/server";
import { applicationCashTerms, approvalVerdict } from "./utils/cashBalanceApproval";
import { cashBalanceRequestVerdict } from "./utils/cashBalanceRequestEligibility";
import { getOrgTimeZone } from "./utils/orgBusinessDay";
import { isSystemOwnerRole, PERMISSIONS } from "./utils/permissions";
import { isCashBalanceApprovalDisabled } from "./utils/saleDebtContainment";
import { requireTenantAuth } from "./utils/tenancy";

const QUEUE_DEFAULT_PAGE = 25;
const QUEUE_MAX_PAGE = 50;
const LIVE_READ_LIMIT = 50;

const termsFields = {
  currency: v.string(),
  invoiceMinor: v.number(),
  appliedMinor: v.number(),
  balanceMinor: v.number(),
};
const statusValidator = v.union(
  v.literal("PENDING"), v.literal("APPROVED"), v.literal("REJECTED"),
  v.literal("CANCELLED"), v.literal("SUPERSEDED"), v.literal("CONSUMED")
);
const validityValidator = v.union(
  v.literal("VALID"), v.literal("TERMS_CHANGED"), v.literal("DATE_CHANGED"), v.literal("PROMISE_EXPIRED"), v.literal("NOT_CASH")
);

const approvalRowValidator = v.object({
  approvalId: v.id("cashSaleBalanceApprovals"),
  status: statusValidator,
  ...termsFields,
  promisedDate: v.number(),
  reason: v.string(),
  requestedByName: v.union(v.string(), v.null()),
  requestedAt: v.number(),
  decidedByName: v.union(v.string(), v.null()),
  decidedAt: v.union(v.number(), v.null()),
  decisionNotes: v.union(v.string(), v.null()),
  selfApprovedAsOwner: v.boolean(),
  validity: v.union(validityValidator, v.null()),
});

const applicationViewValidator = v.object({
  applicationId: v.id("financeApplications"),
  approvalAvailable: v.boolean(),
  handedOver: v.boolean(),
  terms: v.union(v.object(termsFields), v.null()),
  promisedDate: v.union(v.number(), v.null()),
  canRequest: v.boolean(),
  canCancel: v.boolean(),
  latest: v.union(approvalRowValidator, v.null()),
});

type ApprovalRowView = typeof approvalRowValidator.type;
type ApplicationView = typeof applicationViewValidator.type;

async function userName(ctx: QueryCtx, orgId: Id<"organizations">, userId: Id<"users"> | undefined): Promise<string | null> {
  if (userId === undefined) return null;
  const user = await ctx.db.get(userId);
  if (!user) return null;
  // Only a member of this organisation is named; a stray reference to another tenant's user shows no name.
  const membership = await ctx.db
    .query("memberships")
    .withIndex("by_org_user", (q) => q.eq("orgId", orgId).eq("userId", userId))
    .first();
  return membership ? (user.name ?? null) : null;
}

/** The newest approval of an application across every status (display only: one bounded read per status). */
async function latestApproval(ctx: QueryCtx, orgId: Id<"organizations">, applicationId: Id<"financeApplications">) {
  const rows: Doc<"cashSaleBalanceApprovals">[] = [];
  for (const status of ["PENDING", "APPROVED", "REJECTED", "CANCELLED", "SUPERSEDED", "CONSUMED"] as const) {
    rows.push(...(await ctx.db
      .query("cashSaleBalanceApprovals")
      .withIndex("by_org_application_status", (q) => q.eq("orgId", orgId).eq("applicationId", applicationId).eq("status", status))
      .order("desc")
      .take(status === "PENDING" || status === "APPROVED" ? LIVE_READ_LIMIT : 1)));
  }
  const live = rows.filter((row) => row.status === "PENDING" || row.status === "APPROVED");
  const latest = rows.reduce<Doc<"cashSaleBalanceApprovals"> | null>(
    (best, row) => (best === null || row.requestedAt > best.requestedAt ? row : best), null);
  return { latest, liveCount: live.length };
}

/**
 * One cash application's server-computed balance terms, its latest balance approval with the verdict of whether it still
 * covers the deal, and what the caller may do now. `null` when the application is not in the caller's organisation.
 * Authorized like `dealCockpit` (view:sales); the request and cancel flags additionally follow the doors' own permissions.
 */
export const cashBalanceApplicationView = query({
  args: { orgId: v.id("organizations"), applicationId: v.id("financeApplications") },
  returns: v.union(v.null(), applicationViewValidator),
  handler: async (ctx, args): Promise<ApplicationView | null> => {
    const { user, membership, role } = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.VIEW_SALES]);
    const app = await ctx.db.get(args.applicationId);
    if (!app || app.orgId !== args.orgId) return null;
    const now = Date.now();
    const approvalAvailable = !isCashBalanceApprovalDisabled();
    const handedOver = app.vehicleHandoverAt !== undefined;
    const cashTerms = await applicationCashTerms(ctx, app);
    const { latest, liveCount } = await latestApproval(ctx, args.orgId, app._id);
    const timeZone = await getOrgTimeZone(ctx, args.orgId);
    const verdict = cashBalanceRequestVerdict({ app, terms: cashTerms, now, liveApprovalCount: liveCount, timeZone });
    const impersonated = membership.impersonationGrantId !== undefined;

    // requireTenantAuth admits the system owner without the listed permission, so the screen must too (utils/tenancy.ts).
    const canRequest =
      approvalAvailable && !impersonated && verdict.ok &&
      (isSystemOwnerRole(role) || role.permissions.includes(PERMISSIONS.CREATE_FINANCE_APPLICATION));
    // The requester withdraws their own request; an approver or the owner may withdraw any; never after handover.
    const mayCancelRole =
      latest !== null && (user._id === latest.requestedBy || isSystemOwnerRole(role) || role.permissions.includes(PERMISSIONS.APPROVE_REQUESTS));
    const canCancel =
      latest !== null && (latest.status === "PENDING" || latest.status === "APPROVED") && !handedOver && !impersonated && mayCancelRole;

    let latestView: ApprovalRowView | null = null;
    if (latest !== null) {
      let validity: ApprovalRowView["validity"] = null;
      if (latest.status === "PENDING" || latest.status === "APPROVED") {
        // A PENDING row is judged as the decision would judge it, so the screen can say "terms changed" before an approver tries.
        const judged = approvalVerdict({ ...latest, status: "APPROVED" }, app, cashTerms, now, timeZone);
        validity = judged.valid ? "VALID" : judged.reason === "NOT_APPROVED" ? null : judged.reason;
      }
      latestView = {
        approvalId: latest._id,
        status: latest.status,
        currency: latest.currency,
        invoiceMinor: latest.invoiceMinor,
        appliedMinor: latest.appliedMinor,
        balanceMinor: latest.balanceMinor,
        promisedDate: latest.promisedDate,
        reason: latest.reason,
        requestedByName: await userName(ctx, args.orgId, latest.requestedBy),
        requestedAt: latest.requestedAt,
        decidedByName: await userName(ctx, args.orgId, latest.decidedBy),
        decidedAt: latest.decidedAt ?? null,
        decisionNotes: latest.decisionNotes ?? null,
        selfApprovedAsOwner: latest.selfApprovedAsOwner === true,
        validity,
      };
    }

    return {
      applicationId: app._id,
      approvalAvailable,
      handedOver,
      terms: cashTerms.kind === "CASH"
        ? { currency: cashTerms.currency, invoiceMinor: cashTerms.invoiceMinor, appliedMinor: cashTerms.appliedMinor, balanceMinor: cashTerms.balanceMinor }
        : null,
      promisedDate: app.expectedPaymentDate ?? null,
      canRequest,
      canCancel,
      latest: latestView,
    };
  },
});

const pendingRowValidator = v.object({
  approvalId: v.id("cashSaleBalanceApprovals"),
  ...termsFields,
  customerName: v.union(v.string(), v.null()),
  vehicleLabel: v.union(v.string(), v.null()),
  promisedDate: v.number(),
  reason: v.string(),
  requestedByName: v.union(v.string(), v.null()),
  requestedAt: v.number(),
  decisionMode: v.union(v.literal("MAY_DECIDE"), v.literal("OWNER_SELF"), v.literal("OWN_REQUEST"), v.literal("SESSION_REFUSED")),
  approvalAvailable: v.boolean(),
});

/**
 * The approver's inbox: PENDING balance approvals of the organisation, newest first, cursor-paginated so every request is
 * reachable. Authorized on approve:requests (a default manager holds it without view:finance). Each row carries the terms as
 * requested (the approver judges what was asked; the decision re-checks them live) and the caller's decision mode:
 * MAY_DECIDE when the caller is neither requester nor salesperson, OWNER_SELF when the system owner is either (his own
 * approval is recorded as such), OWN_REQUEST when anyone else is (the server refuses it). SESSION_REFUSED on every row of an
 * impersonated session: `decideBalanceApproval` refuses it whoever the requester is.
 */
export const listCashBalancePendingApprovals = query({
  args: { orgId: v.id("organizations"), paginationOpts: paginationOptsValidator },
  returns: v.object({
    page: v.array(pendingRowValidator),
    isDone: v.boolean(),
    continueCursor: v.string(),
    splitCursor: v.optional(v.union(v.string(), v.null())),
    pageStatus: v.optional(v.union(v.literal("SplitRecommended"), v.literal("SplitRequired"), v.null())),
  }),
  handler: async (ctx, args) => {
    const { user, membership, role } = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.APPROVE_REQUESTS]);
    const impersonated = membership.impersonationGrantId !== undefined;
    const requested = Number.isNaN(args.paginationOpts.numItems) ? QUEUE_DEFAULT_PAGE : Math.floor(args.paginationOpts.numItems);
    const numItems = Math.min(Math.max(1, requested), QUEUE_MAX_PAGE);
    const result = await ctx.db
      .query("cashSaleBalanceApprovals")
      .withIndex("by_org_status", (q) => q.eq("orgId", args.orgId).eq("status", "PENDING"))
      .order("desc")
      .paginate({ ...args.paginationOpts, numItems });
    const approvalAvailable = !isCashBalanceApprovalDisabled();
    const isOwner = isSystemOwnerRole(role);
    const page = await Promise.all(result.page.map(async (row) => {
      const [app, customer, vehicle] = await Promise.all([
        ctx.db.get(row.applicationId), ctx.db.get(row.customerId), ctx.db.get(row.vehicleId),
      ]);
      const isOwn = user._id === row.requestedBy || (app !== null && app.orgId === args.orgId && user._id === app.salespersonId);
      return {
        approvalId: row._id,
        currency: row.currency,
        invoiceMinor: row.invoiceMinor,
        appliedMinor: row.appliedMinor,
        balanceMinor: row.balanceMinor,
        customerName: customer && customer.orgId === args.orgId ? `${customer.firstName} ${customer.lastName}`.trim() : null,
        vehicleLabel: vehicle && vehicle.orgId === args.orgId ? `${vehicle.year} ${vehicle.make} ${vehicle.model}`.trim() : null,
        promisedDate: row.promisedDate,
        reason: row.reason,
        requestedByName: await userName(ctx, args.orgId, row.requestedBy),
        requestedAt: row.requestedAt,
        decisionMode: impersonated
          ? ("SESSION_REFUSED" as const)
          : !isOwn ? ("MAY_DECIDE" as const) : isOwner ? ("OWNER_SELF" as const) : ("OWN_REQUEST" as const),
        approvalAvailable,
      };
    }));
    return { ...result, page };
  },
});
