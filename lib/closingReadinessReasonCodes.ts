/**
 * The closed vocabulary of closing-readiness reasons (SCRUM-414).
 *
 * `applications.getClosingReadiness` and a refused `finalizeDeal` name WHY a
 * deal is not ready with one of these codes plus its params; the deal screen
 * translates the code (`ClosingReason_<CODE>` in `lib/i18n/domains/sales.ts`)
 * and fills the params. The server never authors Arabic, and the client never
 * translates the server's English: the English sentence still travels as a
 * diagnostic.
 *
 * ONE list, shared by the server and the dictionary test, so a code the
 * server can emit cannot ship without both translations — each with exactly
 * the placeholders declared for it here.
 */

/** The accounting conditions a financed deal must meet before it can be finalized. */
export const CLOSING_READINESS_CHECK_KEYS = [
  // SCRUM-495: the deal is in a mode the dealership no longer operates.
  "DEAL_MODE_RETIRED",
  "REMITTANCE_KNOWN",
  "CONFIGURED_FEES_RECORDED",
  "CUSTODY_ON_LEDGER",
  "CUSTODY_SETTLED",
  "COSTS_CLOSABLE",
  "HANDOVER_COSTS_PAID",
  "FIRST_PAYMENT_RECORDED",
  "FIRST_PAYMENT_RECEIVED",
  "LEGAL_INVOICE_RECORDED",
  // SCRUM-420: the financing figures are not flagged for reconciliation review. Appended after LEGAL_INVOICE_RECORDED.
  "FINANCING_RECONCILED",
  // SCRUM-766 PR-B: what the customer agreed to pay the finance company is confirmed paid. Appended after FINANCING_RECONCILED.
  "CUSTOMER_FINANCE_COMPANY_PAYMENT_CONFIRMED",
  // SCRUM-411 (plan v3): the handover date the sale is recognised on falls in an open accounting period. Appended after the SCRUM-766 check.
  "RECOGNITION_PERIOD_OPEN",
  // SCRUM-968: a cash deal that closes with an unpaid balance carries a valid balance approval. Appended after the SCRUM-411 check.
  "CUSTOMER_BALANCE_COVERED",
] as const;

export type ClosingReadinessCheckKey = (typeof CLOSING_READINESS_CHECK_KEYS)[number];

/** Every code the evaluator can state, with the names of the params its translation is filled with. */
export const CLOSING_READINESS_REASON_PARAMS = {
  // DEAL_MODE_RETIRED (SCRUM-495): a LEASE or in-house instalment deal cannot be finalized.
  DEAL_MODE_RETIRED: [],
  // REMITTANCE_KNOWN
  REMITTANCE_APPROVAL_MISSING: [],
  REMITTANCE_UNKNOWN: [],
  // The one bounded read of the deal's cost lines and custody records.
  DEAL_ROWS_TOO_MANY_COST_LINES: ["max"],
  DEAL_ROWS_TOO_MANY_CUSTODY_RECORDS: ["max"],
  // CONFIGURED_FEES_RECORDED
  CONFIGURED_FEES_POLICY_OVER_CAPACITY: ["templateCount", "max"],
  CONFIGURED_FEES_MISSING: ["count"],
  // CUSTODY_ON_LEDGER — deliberately coarse: the ledger proof has many
  // refusals whose detail (keys, versions, outbox errors) stays in the diagnostic.
  CUSTODY_NOT_ON_LEDGER: [],
  CUSTODY_LEDGER_UNVERIFIABLE: [],
  // CUSTODY_SETTLED
  CUSTODY_OPEN: [],
  CUSTODY_NO_LONGER_BALANCES: [],
  CUSTODY_CURRENCY_MISMATCH: ["lineCurrency", "custodyCurrency"],
  CUSTODY_AMOUNT_UNREADABLE: [],
  // COSTS_CLOSABLE
  COSTS_NONE: [],
  CASH_CLOSEOUT_REQUIRED: [],
  CASH_CLOSEOUT_ZERO_ONLY: [],
  CASH_COST_PAYMENT_UNVERIFIED: [],
  COSTS_FOREIGN_CURRENCY: ["count", "currency"],
  COSTS_AMOUNT_UNREADABLE: [],
  COSTS_AWAITING_ACTUAL: ["count"],
  COSTS_AWAITING_RECONCILIATION: ["count"],
  COSTS_NOT_RECONCILED: [],
  COSTS_TREATMENT_UNMAPPED: ["feeLabel", "treatment"],
  // HANDOVER_COSTS_PAID (SCRUM-443) — every dealer-borne handover cost is
  // either charged to the employee custody that paid it or paid directly by
  // the dealership. Which lines is served beside the reason (`feeIds`).
  HANDOVER_COSTS_NO_ACTUAL: ["count"],
  HANDOVER_COSTS_UNPAID: ["count"],
  HANDOVER_COSTS_CONFLICT: ["count"],
  // A REAL dealer-borne cost no supported source can pay (SCRUM-443 v6): its
  // treatment posts nowhere, or it is withheld from a settlement no configured
  // plan recognises. It would reach no ledger account, so it blocks closing.
  HANDOVER_COSTS_UNSUPPORTED_TREATMENT: ["count"],
  HANDOVER_COSTS_DEDUCTION_NOT_RECOGNISED: ["count"],
  // The same two blocked states, but on a line recorded from the finance
  // company's LEGACY fee template: nothing on the deal can correct it, so the
  // reason sends the user to an accountant, never to "remove and add again"
  // (SCRUM-443 v7).
  HANDOVER_COSTS_LEGACY_TEMPLATE_REVIEW: ["count"],
  // A direct payment is recorded on the line but is not (yet) on the ledger:
  // its posting is queued (no open accounting period), failed, or an earlier
  // version's reversal has not landed.
  HANDOVER_DIRECT_NOT_ON_LEDGER: ["count"],
  // A direct payment that was TAKEN BACK on its line (removed, set to zero,
  // replaced) is still on the ledger: its reversal is waiting for an accounting
  // period to open. The row no longer says it was paid; the ledger does.
  HANDOVER_DIRECT_REVERSAL_PENDING: ["count"],
  // The ledger could not be read completely, so "on the books" cannot be proven.
  HANDOVER_DIRECT_LEDGER_UNVERIFIABLE: [],
  // FIRST_PAYMENT_RECORDED
  FIRST_PAYMENT_MISSING: [],
  FIRST_PAYMENT_PROOF_MISSING: [],
  FIRST_PAYMENT_PROOF_UNAVAILABLE: [],
  // SCRUM-629 F-22: the finance company's approval is not on file yet.
  FIRST_PAYMENT_INPUTS_PENDING: [],
  // LEGAL_INVOICE_RECORDED
  LEGAL_INVOICE_MISSING: [],
  LEGAL_INVOICE_UNUSABLE: [],
  LEGAL_INVOICE_WRONG_RECIPIENT: [],
  // SCRUM-411: a recorded (optional) invoice that does not describe this deal.
  LEGAL_INVOICE_AMOUNT_MISMATCH: [],
  LEGAL_INVOICE_WRONG_ISSUER: [],
  // RECOGNITION_PERIOD_OPEN (SCRUM-411): the sale is recognised on the handover date.
  RECOGNITION_HANDOVER_PENDING: [],
  RECOGNITION_PERIOD_NOT_OPEN: [],
  // SCRUM-455: a cash deal's recorded handover is not a real past instant (fractional, negative or in the future).
  RECOGNITION_HANDOVER_INVALID: [],
  // FINANCING_RECONCILED (SCRUM-420): the deal's financing figures are flagged for a reconciliation review.
  FINANCING_RECONCILIATION_FLAGGED: [],
  // CUSTOMER_FINANCE_COMPANY_PAYMENT_CONFIRMED (SCRUM-766 PR-B): part of what the customer agreed to pay the finance company has no confirmed payment behind it.
  CUSTOMER_FINANCE_COMPANY_PAYMENT_UNCONFIRMED: [],
  // ... and a confirmed payment that belongs to an agreement since withdrawn is on file with nothing accounting for it.
  CUSTOMER_FINANCE_COMPANY_PAYMENT_SUPERSEDED: [],
  // SCRUM-613: a deal whose approval pays the dealership more than the approved value (an excess) that the
  // posting leg cannot post; stated by `approvalExcessLeg.ts`, before any write, by the readiness read and every door.
  EXCESS_SHAPE_UNSUPPORTED: [],
  EXCESS_FIRST_PAYMENT_UNPROVEN: [],
  EXCESS_EXCEEDS_HELD_DEPOSIT: [],
  EXCESS_DIRECT_EXCEEDS_UNFUNDED: [],
  // CUSTOMER_BALANCE_COVERED (SCRUM-968): the cash deal has an unpaid balance and no valid, unconsumed approval covers it.
  CUSTOMER_BALANCE_NOT_COVERED: [],
  // ... and the car has already left, so the payment can no longer be recorded as a deposit (SCRUM-968 PR 2, A5).
  CUSTOMER_BALANCE_NOT_COVERED_AFTER_HANDOVER: [],
  // A check refused for a reason the evaluator does not classify.
  CHECK_REFUSED: [],
  // No verdict could be formed (`getClosingReadiness.unavailableReason`).
  READINESS_CURRENCY_DRIFT: ["recordedCurrency", "orgCurrency"],
  READINESS_INPUTS_UNAVAILABLE: [],
  // `finalizeDeal` refused with no unmet check named.
  NOT_READY: [],
} as const satisfies Record<string, readonly string[]>;

/** A code the evaluator states (as opposed to one the redaction substitutes). */
export type StatedClosingReadinessReasonCode = keyof typeof CLOSING_READINESS_REASON_PARAMS;

/**
 * Below the finance tier: the verdict is served, the detail and every param
 * are not. One per check, plus one for a verdict that could not be formed.
 */
export const WITHHELD_CLOSING_READINESS_REASON_CODES = [
  ...CLOSING_READINESS_CHECK_KEYS.map((key) => `WITHHELD_${key}` as const),
  "WITHHELD_UNAVAILABLE",
] as const;

export type WithheldClosingReadinessReasonCode = (typeof WITHHELD_CLOSING_READINESS_REASON_CODES)[number];

export type ClosingReadinessReasonCode = StatedClosingReadinessReasonCode | WithheldClosingReadinessReasonCode;

export const CLOSING_READINESS_REASON_CODES: readonly ClosingReadinessReasonCode[] = [
  ...(Object.keys(CLOSING_READINESS_REASON_PARAMS) as StatedClosingReadinessReasonCode[]),
  ...WITHHELD_CLOSING_READINESS_REASON_CODES,
];

/** The withheld code standing in for one check's reason. */
export function withheldReasonCode<K extends ClosingReadinessCheckKey>(key: K): `WITHHELD_${K}` {
  return `WITHHELD_${key}`;
}

/** The param names a code's translation is filled with (none for a withheld code). */
export function closingReasonParamNames(code: ClosingReadinessReasonCode): readonly string[] {
  return code in CLOSING_READINESS_REASON_PARAMS
    ? CLOSING_READINESS_REASON_PARAMS[code as StatedClosingReadinessReasonCode]
    : [];
}

/** Values interpolated into a translated reason. Never money for a caller below the finance tier. */
export type ClosingReadinessReasonParams = Record<string, string | number>;

/**
 * A readiness reason as the server states it: the code the screen translates,
 * its params, and the English sentence kept as the diagnostic. Structurally an
 * `AppErrorData` (`convex/utils/errors.ts`) plus `params`, so a refused
 * finalize throws it as-is.
 */
export type ClosingReadinessReason = {
  code: ClosingReadinessReasonCode;
  params?: ClosingReadinessReasonParams;
  message: string;
};

type ParamNamesOf<C extends ClosingReadinessReasonCode> = C extends StatedClosingReadinessReasonCode
  ? (typeof CLOSING_READINESS_REASON_PARAMS)[C][number]
  : never;

/** The params argument `reasonOf` requires for `C`: exactly its declared names, or nothing. */
type ParamsArgOf<C extends ClosingReadinessReasonCode> = [ParamNamesOf<C>] extends [never]
  ? []
  : [params: Record<ParamNamesOf<C>, string | number>];

/** A coded readiness reason with its English diagnostic; params only where the code declares them. */
export function reasonOf<C extends ClosingReadinessReasonCode>(
  code: C,
  message: string,
  ...[params]: ParamsArgOf<C>
): ClosingReadinessReason {
  return params === undefined ? { code, message } : { code, params, message };
}

/**
 * The English that stands in the `reason` field for a withheld reason. The
 * screen always translates the WITHHELD_* code; this is only the diagnostic,
 * and deliberately says nothing about the deal.
 */
export const WITHHELD_READINESS_REASON_FALLBACK = "Detail withheld: finance access is required to see it.";

/**
 * THE redaction of a readiness reason (SCRUM-117, SCRUM-414) — one pure
 * function for every door that states one: `getClosingReadiness` and a refused
 * `finalizeDeal` alike. Below the finance tier a reason becomes `withheldCode`
 * with NO params and none of the evaluator's text: a param can be a currency
 * or an amount, so it is withheld with the sentence it fills. The screen
 * translates the WITHHELD code; the English left in `message` is a fixed
 * sentence that says nothing about the deal.
 */
export function redactClosingReason(
  reason: ClosingReadinessReason,
  mayReadMoney: boolean,
  withheldCode: WithheldClosingReadinessReasonCode
): ClosingReadinessReason;
export function redactClosingReason(
  reason: ClosingReadinessReason | null,
  mayReadMoney: boolean,
  withheldCode: WithheldClosingReadinessReasonCode
): ClosingReadinessReason | null;
export function redactClosingReason(
  reason: ClosingReadinessReason | null,
  mayReadMoney: boolean,
  withheldCode: WithheldClosingReadinessReasonCode
): ClosingReadinessReason | null {
  if (reason === null || mayReadMoney) return reason;
  return { code: withheldCode, message: WITHHELD_READINESS_REASON_FALLBACK };
}

/**
 * A refusal tagged with the check that refused, or `null` when no single check
 * is named (no verdict could be formed). The key picks the WITHHELD code a
 * caller below the finance tier is given instead.
 */
export type TaggedClosingRefusal = {
  key: ClosingReadinessCheckKey | null;
  reason: ClosingReadinessReason;
};

/** The reason a caller may be told for `refusal`: stated in full, or its WITHHELD code. */
export function redactClosingRefusal(refusal: TaggedClosingRefusal, mayReadMoney: boolean): ClosingReadinessReason {
  return redactClosingReason(
    refusal.reason,
    mayReadMoney,
    refusal.key === null ? "WITHHELD_UNAVAILABLE" : withheldReasonCode(refusal.key)
  );
}

const KNOWN = new Set<string>(CLOSING_READINESS_REASON_CODES);

export function isClosingReadinessReasonCode(value: unknown): value is ClosingReadinessReasonCode {
  return typeof value === "string" && KNOWN.has(value);
}

/** The dictionary key a code is translated under. */
export function closingReasonMessageKey(code: ClosingReadinessReasonCode): `ClosingReason_${ClosingReadinessReasonCode}` {
  return `ClosingReason_${code}`;
}

/**
 * The coded reason a refused `finalizeDeal` carries in its `ConvexError.data`,
 * or null when the error is anything else (an older server's plain string, a
 * transport failure, an unknown code).
 */
export function closingReadinessRefusalOf(data: unknown): ClosingReadinessReason | null {
  if (typeof data !== "object" || data === null) return null;
  const { code, message, params } = data as { code?: unknown; message?: unknown; params?: unknown };
  if (!isClosingReadinessReasonCode(code) || typeof message !== "string") return null;
  if (params === undefined) return { code, message };
  if (typeof params !== "object" || params === null) return null;
  return { code, message, params: params as ClosingReadinessReasonParams };
}
