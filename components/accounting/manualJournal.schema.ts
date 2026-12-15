import * as z from "zod";

/** Message keys the form schema reports; the form translates them (a validation message is user-facing text). */
export interface ManualJournalSchemaMessages {
  accountRequired: string;
  amountPositive: string;
  memoRequired: string;
  dateRequired: string;
  minLines: string;
}

/**
 * The manual journal form schema (SCRUM-1057 D8). The screen validates only what it needs to build a request; every
 * money and period rule is the server's.
 *  - the memo is the reason: non-empty after trimming, and the screen sends the trimmed text;
 *  - the accounting date has no default and no cap at today (the period check is the server's);
 *  - only a line on the bank control account names a bank, and the screen asks for it so the user is not refused later.
 */
export function createManualJournalSchema(messages: ManualJournalSchemaMessages) {
  const line = z.object({
    id: z.string(),
    accountId: z.string().min(1, messages.accountRequired),
    side: z.enum(["DEBIT", "CREDIT"]),
    // The typed text: parsed exactly by manualJournalAmount.ts (no number coercion, so no floating point).
    amount: z.string(),
    bankAccountId: z.string().optional(),
  });
  return z.object({
    memo: z.string().trim().min(1, messages.memoRequired),
    accountingDate: z.string().min(1, messages.dateRequired),
    lines: z.array(line).min(2, messages.minLines),
  });
}

export type ManualJournalSchema = ReturnType<typeof createManualJournalSchema>;
export type ManualJournalFormValues = z.infer<ManualJournalSchema>;
export type ManualJournalLineValues = ManualJournalFormValues["lines"][number];
