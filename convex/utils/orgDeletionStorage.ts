import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import type { DeletedCounts } from "./orgDeletionCounts";

// Storage helpers moved out of convex/adminOrgs.ts (SCRUM-963 size ceiling); unchanged.
export async function deleteStorageIds(ctx: MutationCtx, storageIds: Id<"_storage">[]) {
  let deletedCount = 0;
  const uniqueIds = Array.from(new Set(storageIds.map((id) => id.toString())));
  for (const storageIdString of uniqueIds) {
    const storageId = storageIdString as Id<"_storage">;
    const metadata = await ctx.db.system.get("_storage", storageId);
    if (!metadata) {
      continue;
    }
    await ctx.storage.delete(storageId);
    deletedCount += 1;
  }
  return deletedCount;
}

export function addStorageCount(counts: DeletedCounts, deletedStorageCount: number) {
  if (deletedStorageCount > 0) {
    counts._storage = (counts._storage ?? 0) + deletedStorageCount;
  }
}
