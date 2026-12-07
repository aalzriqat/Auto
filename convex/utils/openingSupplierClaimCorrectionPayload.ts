import { z } from "zod";

/**
 * SCRUM-1019: the identity and the payload of the opening supplier-claim correction event. A leaf module (no app
 * imports) so the rule, the engine hook, the reversal refusal, the readers and the one-time registry read one
 * definition without an import cycle.
 *
 * The payload carries everything the rule and the readers need, so none of them depends on the one-time registry:
 * the item id, the direction, the claim row's recovery id, the opening draft and row key (the row's own control account
 * is resolved through them, never named here), the reduction and how it is split between Retained Earnings and Opening
 * Balance Suspense. The `sourceId` of the event is the recovery id, so there is one correction per row.
 */
export const OPENING_CLAIM_CORRECTION_EVENT = "OPENING_SUPPLIER_CLAIM_CORRECTED";
/** A name only: no table of this name exists. */
export const OPENING_CLAIM_CORRECTION_SOURCE = "openingSupplierClaimCorrections";
export const OPENING_CLAIM_APPLY_VERSION = 1;
export const OPENING_CLAIM_UNDO_VERSION = 2;

export type ClaimCorrectionDirection = "apply" | "undo";

/** One key per recovery and direction: the database itself refuses a second posting of either. */
export function openingClaimCorrectionKey(recoveryId: string, direction: ClaimCorrectionDirection): string {
  return `opening_supplier_claim_correction_${recoveryId}_${direction}`;
}

export function openingClaimCorrectionVersion(direction: ClaimCorrectionDirection): number {
  return direction === "apply" ? OPENING_CLAIM_APPLY_VERSION : OPENING_CLAIM_UNDO_VERSION;
}

export type SuspenseSide = "DEBIT" | "CREDIT";

/** The figures of one correction: what leaves the claim row, and how it is split. The reduction is credited to the row's control account. */
export interface ClaimParts {
  reductionMinor: number;
  retainedEarningsMinor: number;
  suspenseMinor: number;
  /** The side of the APPLY on which Opening Balance Suspense is posted; the undo mirrors it. */
  suspenseSide: SuspenseSide;
}

/**
 * The ONE balance rule (payload schema, rule, engine hook, proof, registry self-check and door all use it). Retained Earnings is
 * always debited. A DEBIT suspense part is debited with it, so the two add up to the reduction; a CREDIT suspense part is
 * credited beside the control account, so Retained Earnings carries the reduction plus that part. A zero part has no line and
 * is stated as DEBIT, so there is one way to write it. Null when the parts balance, else the reason.
 */
export function claimPartsProblem(parts: ClaimParts): string | null {
  if (parts.suspenseMinor === 0 && parts.suspenseSide !== "DEBIT") return "A zero suspense part is stated as a debit.";
  const balanced = parts.suspenseSide === "DEBIT"
    ? parts.retainedEarningsMinor + parts.suspenseMinor === parts.reductionMinor
    : parts.retainedEarningsMinor === parts.reductionMinor + parts.suspenseMinor;
  return balanced ? null : "The parts do not balance against the reduction.";
}

export type ClaimLegKind = "RETAINED" | "SUSPENSE" | "CONTROL";
export interface ClaimLeg { kind: ClaimLegKind; debitMinor: number; creditMinor: number }

/** The journal legs of one correction (zero parts have none). An undo is the exact mirror: each leg swaps its sides. Pure. */
export function claimCorrectionLegs(parts: ClaimParts, direction: ClaimCorrectionDirection): ClaimLeg[] {
  const legs: ClaimLeg[] = [];
  if (parts.retainedEarningsMinor > 0) legs.push({ kind: "RETAINED", debitMinor: parts.retainedEarningsMinor, creditMinor: 0 });
  if (parts.suspenseMinor > 0) {
    const debit = parts.suspenseSide === "DEBIT";
    legs.push({ kind: "SUSPENSE", debitMinor: debit ? parts.suspenseMinor : 0, creditMinor: debit ? 0 : parts.suspenseMinor });
  }
  legs.push({ kind: "CONTROL", debitMinor: 0, creditMinor: parts.reductionMinor });
  return direction === "apply" ? legs : legs.map((leg) => ({ ...leg, debitMinor: leg.creditMinor, creditMinor: leg.debitMinor }));
}

const whole = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export const openingClaimCorrectionPayloadSchema = z.object({
  itemId: z.string().min(1).max(40),
  direction: z.enum(["apply", "undo"]),
  recoveryId: z.string().min(1),
  openingDraftId: z.string().min(1),
  openingRowKey: z.string().min(1),
  reductionMinor: whole.refine((value) => value > 0, "The reduction must be positive."),
  retainedEarningsMinor: whole,
  suspenseMinor: whole,
  suspenseSide: z.enum(["DEBIT", "CREDIT"]),
}).strict().refine((p) => claimPartsProblem(p) === null, { message: "The parts must balance against the reduction." });

export type OpeningClaimCorrectionPayload = z.infer<typeof openingClaimCorrectionPayloadSchema>;

/** Null when the value is not a well-formed correction payload; callers refuse and say nothing more. */
export function parseOpeningClaimCorrectionPayload(value: unknown): OpeningClaimCorrectionPayload | null {
  const parsed = openingClaimCorrectionPayloadSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
