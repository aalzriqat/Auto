import { AppErrorCode } from "./errors";
import { FORWARD_UNSETTLED, type ForwardProof, type ForwardState } from "./financeCompanyForward";

/**
 * The finalize and transfer GATE refusals of the forward proof (SCRUM-411 P2-01), split out of financeCompanyForward.ts under
 * the SCRUM-426 size ratchet (SCRUM-968 PR 2). Pure functions of a proof: no reads, no writes. financeCompanyForward.ts
 * re-exports every name here, so each existing importer is unchanged.
 */

/**
 * The FINALIZE gate (SCRUM-411 P2-01). The deposit and the contribution are paid
 * to the finance company BEFORE the deal is finalized, so finalize refuses until
 * the CURRENT amount is on the books against the plan it is about to freeze.
 * `proof` is `deriveForwardState(ctx, app, { dueMinor, fingerprint })`. No amounts.
 */
export function forwardFinalizeRefusal(proof: ForwardProof): ForwardGateRefusal | null {
  const block = forwardFinalizeBlock(proof);
  return block === null ? null : forwardGateRefusal(block, "FINALIZE");
}

/**
 * Why finalize cannot proceed on this proof, as a code: the one derivation
 * behind `forwardFinalizeRefusal`'s sentence AND the cockpit's pre-finalize
 * status, so the screen names exactly the refusal the server will make.
 * STALE: a payment is on the books but against other figures than the plan
 * finalize would freeze now. `null` when nothing blocks finalize.
 */
export type ForwardFinalizeBlock =
  | "UNPAID"
  | "STALE"
  | "POSTING_PENDING"
  | "POSTING_FAILED"
  | "REVERSAL_PENDING"
  | "NEEDS_REPAIR";

export function forwardFinalizeBlock(proof: ForwardProof): ForwardFinalizeBlock | null {
  if (proof.state === "NOT_DUE" || proof.state === "SETTLED") return null;
  const unsettled = proof.versions.some((version) => FORWARD_UNSETTLED.has(version.state));
  if (proof.state === "NEEDS_REPAIR" && !unsettled && proof.versions.some((version) => version.state === "ON_BOOKS")) {
    return "STALE";
  }
  return proof.state === "DUE" ? "UNPAID" : proof.state;
}

/** Which caller is being refused: the sale (`finalizeDeal`) or the finance company's transfer. */
export type ForwardGate = "FINALIZE" | "TRANSFER";

/** A coded gate refusal: thrown with `throwAppError(code, message)`; the EN dictionary entry `ServerError_<code>` equals `message`. */
export type ForwardGateRefusal = { code: AppErrorCode; message: string };

const FORWARD_GATE_TAIL: Readonly<Record<ForwardGate, string>> = {
  FINALIZE: "before finalizing.",
  TRANSFER: "before the transfer can be confirmed.",
};

/** The accountant-owned states: the sentence, the action, and one code per gate. No amounts. */
const FORWARD_GATE_ACCOUNTANT: Readonly<
  Record<"POSTING_PENDING" | "POSTING_FAILED" | "REVERSAL_PENDING" | "NEEDS_REPAIR", { text: string; codes: Record<ForwardGate, AppErrorCode> }>
> = {
  POSTING_PENDING: {
    text: "The payment to the finance company is recorded but not yet posted to the books. An accountant must post it",
    codes: { FINALIZE: AppErrorCode.FORWARD_FINALIZE_POSTING_PENDING, TRANSFER: AppErrorCode.FORWARD_TRANSFER_POSTING_PENDING },
  },
  POSTING_FAILED: {
    text: "The payment to the finance company failed to post to the books. An accountant must resolve it",
    codes: { FINALIZE: AppErrorCode.FORWARD_FINALIZE_POSTING_FAILED, TRANSFER: AppErrorCode.FORWARD_TRANSFER_POSTING_FAILED },
  },
  REVERSAL_PENDING: {
    text: "The payment to the finance company is being reversed and the reversal is not yet posted. An accountant must post it",
    codes: { FINALIZE: AppErrorCode.FORWARD_FINALIZE_REVERSAL_PENDING, TRANSFER: AppErrorCode.FORWARD_TRANSFER_REVERSAL_PENDING },
  },
  NEEDS_REPAIR: {
    text: "The record of the payment to the finance company does not match the books. An accountant must review it",
    codes: { FINALIZE: AppErrorCode.FORWARD_FINALIZE_NEEDS_REPAIR, TRANSFER: AppErrorCode.FORWARD_TRANSFER_NEEDS_REPAIR },
  },
};

/**
 * The refusal a forward gate makes for a block, for ONE gate. Never echoes H or C
 * (finance tier). STALE is a finalize-only judgment (a payment against other
 * figures than the plan about to be frozen); the transfer gate has no plan to
 * compare, so there it is the books-mismatch refusal.
 */
export function forwardGateRefusal(block: ForwardFinalizeBlock, gate: ForwardGate): ForwardGateRefusal {
  if (block === "UNPAID") {
    return gate === "FINALIZE"
      ? {
          code: AppErrorCode.FORWARD_FINALIZE_UNPAID,
          message:
            "The deposit and contribution owed to the finance company have not been paid yet. A manager or accountant records the payment to the finance company before finalizing.",
        }
      : {
          code: AppErrorCode.FORWARD_TRANSFER_UNPAID,
          message:
            "The deposit and contribution owed to the finance company have not been paid yet. A manager or accountant records that payment before the transfer can be confirmed.",
        };
  }
  if (block === "STALE" && gate === "FINALIZE") {
    return {
      code: AppErrorCode.FORWARD_FINALIZE_STALE,
      message:
        "The payment to the finance company was recorded against different figures than this deal has now (the approved amount, the deposit or the contribution changed since). A manager or accountant takes that payment back and records it again before finalizing.",
    };
  }
  const entry = FORWARD_GATE_ACCOUNTANT[block === "STALE" ? "NEEDS_REPAIR" : block];
  return { code: entry.codes[gate], message: `${entry.text} ${FORWARD_GATE_TAIL[gate]}` };
}

/** The transfer gate's refusal for a proof state, or null when the payment is settled (or nothing is owed). */
export function forwardTransferRefusal(state: ForwardState): ForwardGateRefusal | null {
  if (state === "NOT_DUE" || state === "SETTLED") return null;
  return forwardGateRefusal(state === "DUE" ? "UNPAID" : state, "TRANSFER");
}
