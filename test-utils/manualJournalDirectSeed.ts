import type { Id } from "../convex/_generated/dataModel";
import { incrementAccountSnapshot } from "../convex/accounting/accountSnapshots";
import type { seedManualJournalWorld } from "./manualJournalPilotFixture";

type SeededWorld = Pick<Awaited<ReturnType<typeof seedManualJournalWorld>>, "t" | "orgId" | "posterId">;
export type SeedLeg = { accountId: Id<"chartOfAccounts">; side: "DEBIT" | "CREDIT"; amount?: number; currency?: string };

let counter = 0;
const nextKey = () => `direct1057_${(counter += 1)}`;

/**
 * A manual journal written straight to the tables with the provenance the door writes: its MANUAL_JOURNAL_POSTED event points at
 * it and it points at the event; its lines carry the part 3a mark and its snapshot rows the manual amount, as the posting engine
 * writes them. Used because the manual-journal pilot switch is on in the shipped build and because the door
 * cannot produce some shapes (several currencies, two lines on one account). Test-only.
 */
export async function seedManualJournal(w: SeededWorld, legs: SeedLeg[], date: number) {
  return w.t.run(async (ctx) => {
    const period = (await ctx.db.query("accountingPeriods").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).collect())[0];
    const eventId = await ctx.db.insert("accountingEvents", {
      orgId: w.orgId, eventType: "MANUAL_JOURNAL_POSTED", sourceType: "manual", sourceId: nextKey(), eventVersion: 1, idempotencyKey: `seed_${nextKey()}`,
      occurredAt: date, accountingDate: date, currency: "JOD", payload: {}, status: "POSTED", createdBy: w.posterId, createdAt: Date.now(),
    });
    const journalId = await ctx.db.insert("journalEntries", {
      orgId: w.orgId, accountingEventId: eventId, periodId: period._id, journalNumber: `SEED-${nextKey()}`, accountingDate: date, sourceType: "manual", sourceId: nextKey(),
      category: "MANUAL", memo: "seeded manual journal", status: "POSTED", currency: "JOD", postedBy: w.posterId, postedAt: Date.now(), createdAt: Date.now(),
    });
    await ctx.db.patch(eventId, { journalEntryId: journalId });
    for (const [i, leg] of legs.entries()) {
      const amount = leg.amount ?? 5_000;
      const currency = leg.currency ?? "JOD";
      const [debitMinor, creditMinor] = leg.side === "DEBIT" ? [amount, 0] : [0, amount];
      await ctx.db.insert("journalLines", { orgId: w.orgId, journalEntryId: journalId, lineNumber: i + 1, accountId: leg.accountId, debitMinor, creditMinor, currency, scale: currency === "JOD" ? 3 : 2, accountingDate: date, manualJournal: true });
      await incrementAccountSnapshot(ctx, { orgId: w.orgId, accountId: leg.accountId, currency, periodId: period._id, debitMinor, creditMinor, manual: true });
    }
    return journalId;
  });
}
