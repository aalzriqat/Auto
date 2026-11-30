import type { Id } from "../_generated/dataModel";

/**
 * SCRUM-1057 (Seat 2 B3): the one place a caller-supplied manual-journal draft id becomes the canonical id. Convex's
 * `normalizeId` can accept more than one spelling of the same document id, so a caller that proves "the id I sent is a
 * draft" must also prove "the id I sent IS the canonical one" before using the spelling as a key. A module of its own so a
 * test can stand in a second spelling for the hook's call only.
 */
export function canonicalManualJournalDraftId(
  ctx: { db: { normalizeId: (table: "manualJournalDrafts", id: string) => Id<"manualJournalDrafts"> | null } },
  raw: string,
): Id<"manualJournalDrafts"> | null {
  return ctx.db.normalizeId("manualJournalDrafts", raw);
}
