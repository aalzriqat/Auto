import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { requirePlanFeature } from "./subscriptionFeatures";

/**
 * SCRUM-1057 D7: the six manual-journal doors (create, approve and reject a draft; request, approve and dismiss a reversal) need the accounting plan feature and refuse
 * a support (impersonation) session, as the other money doors do. Call it right after authentication.
 */
export async function requireManualJournalDoor(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  membership: Pick<Doc<"memberships">, "impersonationGrantId">,
): Promise<void> {
  if (membership.impersonationGrantId) throw new ConvexError("Use your own finance account to handle manual journals.");
  await requirePlanFeature(ctx, orgId, "accounting");
}
