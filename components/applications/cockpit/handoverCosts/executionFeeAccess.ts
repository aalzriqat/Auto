import type { ExecutionFeeForm, HandoverCostLine } from "./types";

/** What the viewer may do to the execution fee's bound line: the rights they hold and the handlers wired. */
export type ExecutionFeeAccess = Readonly<{
  /** Edit rights on an open deal. */
  canManage: boolean;
  /** `confirm:finance_disbursement` on an open deal — independent of `canManage`. */
  canReconcile: boolean;
  hasReconcile: boolean;
  hasCorrect: boolean;
  hasRemove: boolean;
}>;

export const executionFeeAccess = (
  canManage: boolean,
  canReconcile: boolean,
  handlers: Readonly<{
    onReconcile?: unknown;
    onCorrect?: unknown;
    onRemove?: unknown;
  }>,
): ExecutionFeeAccess => ({
  canManage,
  canReconcile,
  hasReconcile: handlers.onReconcile !== undefined,
  hasCorrect: handlers.onCorrect !== undefined,
  hasRemove: handlers.onRemove !== undefined,
});

/** Whether the viewer holds the right and the handler for a form, whatever the line looks like. */
export function executionFeeFormPermitted(
  form: ExecutionFeeForm,
  access: ExecutionFeeAccess,
): boolean {
  switch (form) {
    case "RECONCILE":
      return access.canReconcile && access.hasReconcile;
    case "CORRECT":
      return access.canManage && access.hasCorrect;
    case "REMOVE":
      return access.canManage && access.hasRemove;
  }
}

/**
 * Re-recording or removing a RECONCILED line undoes somebody's check, and the
 * server asks for the permission to confirm finance disbursements for it
 * (`assertMayUndoReconciliation`). Editing costs alone is not enough, so a
 * manager without it is told who can instead of being offered a refused button.
 */
export function mayUndoCheck(
  status: string,
  canConfirmDisbursements: boolean,
): boolean {
  return status !== "RECONCILED" || canConfirmDisbursements;
}

/**
 * The ONE decision on whether a section form (and the button that opens it) can
 * be offered on the bound line: permitted, and the line can still take it.
 * Only a line in the deal's own currency is compared or edited here; Reconcile
 * needs an unreconciled recorded actual, Correct a recorded actual to correct,
 * Remove any line; Correct and Remove on a RECONCILED line also need the
 * permission to undo a check. The panel's reset, the section's form branches and its
 * buttons all call this, so a form is never marked open that nothing draws.
 */
export function executionFeeFormAvailable(
  form: ExecutionFeeForm,
  line:
    | Pick<HandoverCostLine, "currency" | "status" | "actualAmountMinor">
    | undefined,
  currency: string,
  access: ExecutionFeeAccess,
): boolean {
  if (
    line === undefined ||
    line.currency !== currency ||
    !executionFeeFormPermitted(form, access)
  )
    return false;
  switch (form) {
    case "RECONCILE":
      return (
        line.actualAmountMinor !== undefined && line.status !== "RECONCILED"
      );
    case "CORRECT":
      return (
        line.actualAmountMinor !== undefined &&
        mayUndoCheck(line.status, access.canReconcile)
      );
    case "REMOVE":
      return mayUndoCheck(line.status, access.canReconcile);
  }
}
