import { v } from "convex/values";
import { query } from "./_generated/server";
import { PERMISSIONS } from "./utils/permissions";
import { requireTenantAuth } from "./utils/tenancy";
import { resolveManualJournalDefaultCurrency } from "./utils/manualJournalValidation";

/**
 * SCRUM-1143: the currency an unrestricted manual journal posts in, for the journal screen. Replaces reading
 * `dashboard.todayForRole`, which also scans receivables and cheques and can exceed Convex read limits on a large
 * history. One indexed row through the same helper the create/approve path uses (`resolveManualJournalDefaultCurrency`),
 * so the screen and the server cannot disagree. VIEW_FINANCE, so a finance user without view:settings can read it.
 * A refusal throws (house pattern of the manual journal queries); no money, audit or schema effect.
 */
export const getManualJournalOrgCurrency = query({
  args: { orgId: v.id("organizations") },
  returns: v.string(),
  handler: async (ctx, args) => {
    await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.VIEW_FINANCE]);
    return await resolveManualJournalDefaultCurrency(ctx, args.orgId);
  },
});
