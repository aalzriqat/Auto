import type { MutationCtx } from "../_generated/server";
import { requireManualJournalPosting } from "./manualJournalProof";
import { MANUAL_JOURNAL_EVENT } from "../utils/manualJournalPayload";
import { EXPENSE_PREPAID_EVENT, requireExpensePrepaidPosting } from "./openingExpenseCorrection";
import { LATE_BANK_OPENING_EVENT, requireLateBankOpeningPosting } from "./lateBankOpening";
import { OPENING_CLAIM_CORRECTION_EVENT, requireOpeningClaimCorrectionPosting } from "./openingSupplierClaimCorrection";
import { POST_CUTOVER_EVENT, requirePostCutoverCorrectionPosting } from "./postCutoverCorrection";
import { SCRUM1083_CLOSE_EVENT } from "../utils/scrum1083CloseEntryPayload";
import { requireCloseEntryPosting } from "./scrum1083CloseEntry";
import { ESTAR_RETIRED_EVENT, requireEstarRetiredPosting } from "./scrum1082EstarRetired";
import { OPENING_PAYABLE_INCREASE_EVENT } from "../utils/openingPayableIncreasePayload";
import { requireOpeningPayableIncreasePosting } from "./openingPayableIncrease";
import { PREPAID_RECLASS_EVENT, requirePrepaidReclassPosting } from "./prepaidReclassification";
import { PRE_SYSTEM_EVENT, requirePreSystemPosting } from "./preSystemRecognition";
import { PRE_SYSTEM_UNDO_EVENT, requirePreSystemUndoPosting } from "./preSystemUndo";
import { requireTreasuryPosting, TREASURY_TRANSFER_EVENT } from "./treasuryTransfer";

type HookCommand =
  & Parameters<typeof requirePreSystemPosting>[1]
  & Parameters<typeof requireExpensePrepaidPosting>[1]
  & Parameters<typeof requirePreSystemUndoPosting>[1]
  & Parameters<typeof requireTreasuryPosting>[1]
  & Parameters<typeof requireLateBankOpeningPosting>[1]
  & Parameters<typeof requirePrepaidReclassPosting>[1]
  & Parameters<typeof requirePostCutoverCorrectionPosting>[1]
  & Parameters<typeof requireOpeningClaimCorrectionPosting>[1]
  & Parameters<typeof requireManualJournalPosting>[1]
  & Parameters<typeof requireCloseEntryPosting>[1]
  & Parameters<typeof requireEstarRetiredPosting>[1]
  & Parameters<typeof requireOpeningPayableIncreasePosting>[1]
  & { eventType: string };

/**
 * Event-type proofs the posting engine runs after the replay check and before the rule. Each one re-derives what the
 * event may carry from stored records, so no caller, internal or public, chooses the figures of these events.
 */
export async function requireEventPosting(ctx: MutationCtx, cmd: HookCommand): Promise<void> {
  if (cmd.eventType === TREASURY_TRANSFER_EVENT) await requireTreasuryPosting(ctx, cmd);
  if (cmd.eventType === LATE_BANK_OPENING_EVENT) await requireLateBankOpeningPosting(ctx, cmd);
  if (cmd.eventType === PREPAID_RECLASS_EVENT) await requirePrepaidReclassPosting(ctx, cmd);
  if (cmd.eventType === PRE_SYSTEM_EVENT) await requirePreSystemPosting(ctx, cmd);
  if (cmd.eventType === EXPENSE_PREPAID_EVENT) await requireExpensePrepaidPosting(ctx, cmd);
  if (cmd.eventType === PRE_SYSTEM_UNDO_EVENT) await requirePreSystemUndoPosting(ctx, cmd);
  if (cmd.eventType === POST_CUTOVER_EVENT) await requirePostCutoverCorrectionPosting(ctx, cmd);
  if (cmd.eventType === OPENING_CLAIM_CORRECTION_EVENT) await requireOpeningClaimCorrectionPosting(ctx, cmd);
  if (cmd.eventType === MANUAL_JOURNAL_EVENT) await requireManualJournalPosting(ctx, cmd);
  if (cmd.eventType === SCRUM1083_CLOSE_EVENT) await requireCloseEntryPosting(ctx, cmd);
  if (cmd.eventType === ESTAR_RETIRED_EVENT) await requireEstarRetiredPosting(ctx, cmd);
  if (cmd.eventType === OPENING_PAYABLE_INCREASE_EVENT) await requireOpeningPayableIncreasePosting(ctx, cmd);
}
