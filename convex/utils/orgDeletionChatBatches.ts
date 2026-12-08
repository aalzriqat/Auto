import type { MutationCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { countDeletedRows, type DeletedCounts } from "./orgDeletionCounts";

// SCRUM-1068 PURE MOVE (bodies unchanged apart from the export keywords): the two chat batch steps of the organization
// deletion, moved out of adminOrgs.ts to make room under that file's size ceiling for the set-off request table.
export const ORG_DELETION_BATCH_SIZE = 50;
export async function deleteDmConversationBatch(ctx: MutationCtx, orgId: Id<"organizations">) {
  const conversation = await ctx.db
    .query("dmConversations")
    .withIndex("by_org", (q) => q.eq("orgId", orgId))
    .first();
  if (!conversation) {
    return {};
  }

  const counts: DeletedCounts = {};
  let remaining = ORG_DELETION_BATCH_SIZE;

  const messages = await ctx.db
    .query("dmMessages")
    .withIndex("by_conversation", (q) => q.eq("conversationId", conversation._id))
    .take(remaining);
  for (const message of messages) {
    await ctx.db.delete(message._id);
  }
  if (messages.length > 0) {
    counts.dmMessages = messages.length;
    remaining -= messages.length;
  }

  if (remaining > 0) {
    const participantStates = await ctx.db
      .query("dmParticipantState")
      .withIndex("by_conversation_user", (q) => q.eq("conversationId", conversation._id))
      .take(remaining);
    for (const state of participantStates) {
      await ctx.db.delete(state._id);
    }
    if (participantStates.length > 0) {
      counts.dmParticipantState = participantStates.length;
    }
  }

  if (countDeletedRows(counts) > 0) {
    return counts;
  }

  await ctx.db.delete(conversation._id);
  return { dmConversations: 1 };
}

export async function deleteLiveChatThreadBatch(ctx: MutationCtx, orgId: Id<"organizations">) {
  const thread = await ctx.db
    .query("liveChatThreads")
    .withIndex("by_org", (q) => q.eq("orgId", orgId))
    .first();
  if (!thread) {
    return {};
  }

  const counts: DeletedCounts = {};
  let remaining = ORG_DELETION_BATCH_SIZE;

  const messages = await ctx.db
    .query("liveChatMessages")
    .withIndex("by_thread", (q) => q.eq("threadId", thread._id))
    .take(remaining);
  for (const message of messages) {
    await ctx.db.delete(message._id);
  }
  if (messages.length > 0) {
    counts.liveChatMessages = messages.length;
    remaining -= messages.length;
  }

  if (remaining > 0) {
    const presenceRows = await ctx.db
      .query("liveChatPresence")
      .withIndex("by_thread_side", (q) => q.eq("threadId", thread._id))
      .take(remaining);
    for (const presence of presenceRows) {
      await ctx.db.delete(presence._id);
    }
    if (presenceRows.length > 0) {
      counts.liveChatPresence = presenceRows.length;
    }
  }

  if (countDeletedRows(counts) > 0) {
    return counts;
  }

  await ctx.db.delete(thread._id);
  return { liveChatThreads: 1 };
}
