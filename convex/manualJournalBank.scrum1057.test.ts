/**
 * NON-PILOT-CERTIFYING: opens the manual-journal doors by mocking the pilot switch off (SCRUM-1057 PR 2; the switch stays on in the shipped build).
 *
 * SCRUM-1057 PR 2, ADR D5 (bank): `bankBookBalances.ts` is unchanged. A manual journal posted through the door with its bank on
 * the bank line stays attributed to that bank (status OK, nothing unattributed), and its mirror reversal nets it to zero.
 * Evidence boundary: convex-test only (no Convex runtime limits, no OCC).
 */
import { expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import { seedManualJournalWorld } from "../test-utils/manualJournalPilotFixture";

vi.mock("./utils/pilotSwitches", async (importOriginal) => ({ ...(await importOriginal<typeof import("./utils/pilotSwitches")>()), MANUAL_JOURNALS_PILOT_DISABLED: false }));

const MODULE_GLOB = import.meta.glob("./**/*.*s");
const YEAR = new Date().getUTCFullYear();
const JOURNAL_DATE = Date.UTC(YEAR, 0, 10);
const REVERSAL_DATE = Date.UTC(YEAR, 0, 15);
const AS_OF = Date.UTC(YEAR, 11, 31);

test("a manual bank line stays attributed to its bank and its reversal nets it", async () => {
  const w = await seedManualJournalWorld(MODULE_GLOB, "bank1057");
  const accounts = await w.asPoster.query(api.chartOfAccounts.list, { orgId: w.orgId });
  const bankControl = accounts.find((a) => a.systemKey === "BANK_ACCOUNT")!;
  const other = accounts.find((a) => !a.allowManualPosting && a.systemKey !== "BANK_ACCOUNT" && a.active)!;
  const bank = await w.asOwner.mutation(api.bankAccounts.create, {
    orgId: w.orgId, name: "Bank JOD", currency: "JOD", openingBalanceMinor: 0, openingBalanceDate: Date.now(), isReconciliationTarget: true,
  });
  const { draftId } = await w.asPoster.mutation(api.financialAudit.createManualJournal, {
    orgId: w.orgId, memo: "Reason for the entry", idempotencyKey: "bank1057_a", accountingDate: JOURNAL_DATE,
    lines: [
      { accountId: bankControl._id, bankAccountId: bank, debitMinor: 7_000, creditMinor: 0, description: "Cash in" },
      { accountId: other._id, debitMinor: 0, creditMinor: 7_000, description: "Source" },
    ],
  });
  const { journalId } = await w.asReviewer.mutation(api.financialAudit.approveManualJournal, { orgId: w.orgId, draftId });
  expect(await w.asOwner.query(api.bankAccounts.getBookBalance, { orgId: w.orgId, asOf: AS_OF }))
    .toMatchObject({ status: "OK", bankAccountId: bank, balanceMinor: 7_000, unattributedLineCount: 0 });

  const { requestId } = await w.asPoster.mutation(api.manualJournalReversal.requestManualJournalReversal, {
    orgId: w.orgId, journalEntryId: journalId, reversalDate: REVERSAL_DATE, reason: "Posted to the wrong account", idempotencyKey: "bank1057_r",
  });
  await w.asReviewer.mutation(api.manualJournalReversal.approveManualJournalReversal, { orgId: w.orgId, requestId });
  expect(await w.asOwner.query(api.bankAccounts.getBookBalance, { orgId: w.orgId, asOf: AS_OF }))
    .toMatchObject({ status: "OK", bankAccountId: bank, balanceMinor: 0, unattributedLineCount: 0 });
});
