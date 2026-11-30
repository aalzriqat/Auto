import type { Id } from "@/convex/_generated/dataModel";
import { formatExactMinorAmount, moneyDisplayLabel } from "@/lib/moneyDisplay";

/** The approval letter as stored on the application (`manualApproval`): G, the company's name and S. */
export type ManualLetter = Readonly<{
  approvedAmountMinor: number;
  financierName: string;
  dealerSendsMinor: number;
}>;

/** The deal's canonical denomination (`denominationOf`), never a default. */
export type ManualLetterDenomination = Readonly<{ code: string; scale: number }>;

/**
 * SCRUM-1067: everything the approval-letter card and dialog need for a deal financed by a company that is not set up
 * ("Other"). Assembled by the container from the economics read; present exactly when the application is manual.
 */
export type ManualFinanceWiring = Readonly<{
  orgId: Id<"organizations">;
  applicationId: Id<"financeApplications">;
  /** The stored letter; null when this caller's read carries none. */
  letter: ManualLetter | null;
  /** The rail says a letter is on record, whether or not this caller may read its figures. */
  letterRecorded: boolean;
  /** The quote's sale price the server measures the gap against; null when withheld from this caller. */
  salePriceMinor: number | null;
  denomination: ManualLetterDenomination | null;
  status: string;
  /** Closed, cancelled, rejected or finalized. */
  closed: boolean;
  /** The vehicle has been handed over (`vehicleHandoverAt`): G and the name are sealed. */
  handedOver: boolean;
  /** `approve:finance_application`, the permission `recordManualFinanceApproval` requires. */
  canEnterLetter: boolean;
  /** The caller is the deal's own salesperson, whom the server refuses. */
  isOwnDeal: boolean;
}>;

/** What the dialog does: enter a first letter, re-enter it before handover, or correct S alone after handover. */
export type ManualLetterMode = "ENTER" | "CORRECT" | "DEALER_SENDS_ONLY";

const ACTION_KEY: Record<ManualLetterMode, string> = {
  ENTER: "EnterApprovalLetterAction",
  CORRECT: "CorrectApprovalLetterAction",
  DEALER_SENDS_ONLY: "CorrectDealerSendsAction",
};

/**
 * Whether the letter can be entered or corrected by this caller and, when not, why. ONE predicate and one reason
 * shared by the card, the focus row and the completed-stage correction, as `decisionActionAvailability` is for a
 * configured company, so the three can never disagree. It mirrors the refusals of `recordManualFinanceApproval` in the
 * order the operator can act on them; the server checks every one again.
 *
 * The salesperson is told before the permission: whether or not they hold it, another user enters the letter, and
 * saying "you need the permission" to someone the server would refuse anyway names the wrong obstacle.
 */
export function manualLetterAvailability(manual: ManualFinanceWiring): Readonly<{
  mode: ManualLetterMode;
  actionKey: string;
  reasonKey?: string;
}> {
  let mode: ManualLetterMode = "CORRECT";
  if (manual.letter === null) mode = "ENTER";
  else if (manual.handedOver) mode = "DEALER_SENDS_ONLY";

  let reasonKey: string | undefined;
  if (manual.closed) reasonKey = "FinanceDecisionClosed";
  else if (manual.status !== "APPROVED") reasonKey = "ManualLetterNeedsApprovedApplication";
  else if (manual.isOwnDeal) reasonKey = "ManualLetterNotOwnDeal";
  else if (!manual.canEnterLetter) reasonKey = "ManualLetterNeedsApprover";
  else if (manual.handedOver && manual.letter === null) reasonKey = "ManualLetterSealedByHandover";
  else if (manual.denomination === null) reasonKey = "ManualLetterCurrencyUnreadable";

  return { mode, actionKey: ACTION_KEY[mode], reasonKey };
}

/** The focus row's step while the rail waits on the letter (`NoApprovalLetter`): the same action and reason as the card. */
export function nextManualLetterStep(manual: ManualFinanceWiring): {
  actionKey: string;
  opens: "RECORD_MANUAL_LETTER";
  unavailableReasonKey?: string;
} {
  const availability = manualLetterAvailability(manual);
  return {
    actionKey: availability.actionKey,
    opens: "RECORD_MANUAL_LETTER",
    unavailableReasonKey: availability.reasonKey,
  };
}

/**
 * The correction offered on the completed approved-purchase stage of a manual deal: the letter before handover, S alone
 * after it. Never the configured company's reopen or delivered-approval correction, which the server refuses here.
 */
export function manualLetterCorrections(
  stage: string,
  manual: ManualFinanceWiring,
  onOpen: () => void,
): readonly Readonly<{ labelKey: string; onOpen: () => void }>[] {
  if (stage !== "APPROVED_PURCHASE" || manual.letter === null) return [];
  const availability = manualLetterAvailability(manual);
  return availability.reasonKey === undefined ? [{ labelKey: availability.actionKey, onOpen }] : [];
}

/** Identifies the letter a dialog was opened on; any change to it, by anyone, is a different letter. */
export function manualLetterIdentity(manual: ManualFinanceWiring): string {
  const letter = manual.letter;
  return letter === null
    ? `${manual.applicationId}|none`
    : `${manual.applicationId}|${letter.approvedAmountMinor}|${letter.financierName}|${letter.dealerSendsMinor}`;
}

/** A stored minor amount as plain major-unit text the amount field parses back exactly (no grouping, no rounding). */
export function minorToMajorText(minor: number, scale: number): string {
  if (!Number.isSafeInteger(minor) || minor < 0) return "";
  if (scale === 0) return String(minor);
  const digits = String(minor).padStart(scale + 1, "0");
  const fraction = digits.slice(-scale).replace(/0+$/, "");
  const whole = digits.slice(0, -scale);
  return fraction === "" ? whole : `${whole}.${fraction}`;
}

/** An exact amount in the deal's own denomination, with its label. No denomination, no figure. */
export function formatLetterMinor(
  minor: number,
  denomination: ManualLetterDenomination | null,
  locale: "en" | "ar",
): string {
  if (denomination === null) return "—";
  return `${formatExactMinorAmount(minor, denomination.code)} ${moneyDisplayLabel(denomination.code, locale)}`;
}
