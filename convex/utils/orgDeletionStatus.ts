import { v } from "convex/values";

// Moved unchanged from convex/adminOrgs.ts (SCRUM-1054) so the size-capped admin module does not grow.
export const deletionRequestStatusValidator = v.union(
  v.literal("PENDING_REVIEW"),
  v.literal("REJECTED"),
  v.literal("APPROVED"),
  v.literal("RUNNING"),
  v.literal("COMPLETED"),
  v.literal("FAILED")
);
