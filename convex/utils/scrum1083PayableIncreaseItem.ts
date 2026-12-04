import type { Id } from "../_generated/dataModel";
import type { OpeningPayableIncreasePayload } from "./openingPayableIncreasePayload";
import { SCRUM1083_ORG_ID, SCRUM1083_PAYABLE_INCREASE } from "./scrum1083Targets";

/**
 * SCRUM-1083 (ONE-TIME, removable): the reviewed item of the opening-payable increase (E9). The permanent engine hook
 * imports `payableIncreaseItemFor` only, so removing this module makes the hook refuse every posting of the event type.
 */
export interface PayableIncreaseItem {
  itemId: string;
  payableId: string;
  openingDraftId: string;
  openingRowKey: string;
  baseAmountMinor: number;
  increaseMinor: number;
  accountingDate: number;
}

export const payableIncreaseItems = (): ReadonlyArray<PayableIncreaseItem> => [SCRUM1083_PAYABLE_INCREASE];

/** The registered item a posting payload names, or null: wrong organisation or any difference. */
export function payableIncreaseItemFor(orgId: Id<"organizations">, payload: OpeningPayableIncreasePayload): PayableIncreaseItem | null {
  if (String(orgId) !== SCRUM1083_ORG_ID) return null;
  const item = payableIncreaseItems().find((candidate) => candidate.itemId === payload.itemId);
  if (item === undefined || item.payableId !== payload.payableId || item.openingDraftId !== payload.openingDraftId ||
      item.openingRowKey !== payload.openingRowKey || item.increaseMinor !== payload.increaseMinor) return null;
  return item;
}
