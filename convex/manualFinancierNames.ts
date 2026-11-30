import { v } from "convex/values";
import { query } from "./_generated/server";
import { PERMISSIONS } from "./utils/permissions";
import { requireTenantAuth } from "./utils/tenancy";
import { listManualFinancierNames } from "./utils/manualFinanceLetter";

/**
 * SCRUM-1067 - the finance names this organisation has already typed on an approval letter, one
 * per company, so the next letter offers them instead of a new spelling. The organisation and the
 * permission (approve:finance_application, the permission that enters the letter) come from the
 * session; the read is index-scoped and bounded.
 */
export const suggestManualFinancierNames = query({
  args: { orgId: v.id("organizations") },
  returns: v.array(v.string()),
  handler: async (ctx, args) => {
    await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.APPROVE_FINANCE_APPLICATION]);
    return await listManualFinancierNames(ctx, args.orgId);
  },
});
