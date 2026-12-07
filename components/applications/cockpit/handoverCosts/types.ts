import type { Doc, Id } from "@/convex/_generated/dataModel";
import type {
  HandoverFeeType,
  HandoverTreatment,
  HandoverPayee,
  DirectPaymentMethodChoice,
} from "./constants";

/** A stopped deal: the server refuses new custody cash and direct payments on both (`dealAcceptsNewCustodyCash`). */
export type DealStopped = "CANCELLED" | "REJECTED" | null;

/** The forms the execution-fee section opens on its bound line; the panel owns which one is open. */
export type ExecutionFeeForm = "RECONCILE" | "CORRECT" | "REMOVE";

/**
 * The server's field-length limits (`convex/utils/feeDocLimits`), handed down by
 * the panel — the one module that imports them — to the forms that cap an input.
 */
export type FeeInputLimits = Readonly<{
  description: number;
  receiptReference: number;
  reconciliationNotes: number;
  voidReason: number;
  directPaymentReference: number;
}>;

/** The fee-type union the server validates — the row carries it as such, so no cast is needed to send it back. */
export type ServedFeeType = Doc<"financeDealFees">["feeType"];

/**
 * An open custody record a new cost may be charged to in the same command
 * (SCRUM-439). The container offers only the records the server would accept
 * from THIS caller: open, on the ledger, in the deal's currency, held by
 * somebody other than the operator, to a caller who may post custody.
 */
export type HandoverCustodyPayer = Readonly<{
  custodyId: Id<"financeDealCustody">;
  holderName: string;
}>;

/**
 * Where a new handover cost's cash comes from — always an employee's custody
 * (owner ruling 2026-09-28, SCRUM-439):
 *   CHARGE  — this caller may charge a record directly; the cost is written
 *             as the employee's and charged to the chosen record together.
 *   PENDING — custody is open on the deal but this caller may not charge it
 *             (no custody authority, or they hold the cash themselves): the
 *             cost is written as paid by the employee and waits under
 *             "Charge a cost" for somebody who may.
 *   NONE    — no custody is open yet. The cost is still written as the
 *             employee's (never the dealership's), and the form says to hand
 *             the cash over and charge it from "Charge a cost". Not a locked
 *             door: a deal with no handover costs at all records its zero line
 *             here, and an employee-paid line posts exactly as a dealer-borne
 *             one does until it is charged (`feeSummary`, `dealOverview`).
 */
export type HandoverCostSource =
  | Readonly<{ kind: "CHARGE"; payers: ReadonlyArray<HandoverCustodyPayer> }>
  | Readonly<{ kind: "PENDING" }>
  | Readonly<{ kind: "NONE" }>
  /** The caller may charge custody, but the read naming them has not answered. */
  | Readonly<{ kind: "LOADING" }>;

/** One cost line as `listDealCosts` serves it, with the server-derived status. */
export type HandoverCostLine = {
  _id: string;
  feeType: string;
  /**
   * The denomination the row was RECORDED in. Every figure on the line is
   * spelled in this, never in the deal's current denomination. Since
   * SCRUM-319 the first cost fixes the deal's currency and the org lock
   * counts these rows, so a live deal's lines agree with it; a line that
   * does not is a legacy/raw-edited record and is shown as such.
   */
  currency: string;
  description?: string;
  estimatedAmountMinor?: number;
  actualAmountMinor?: number;
  paidBy: string;
  paidTo: string;
  status: string;
  paidAt?: number;
  receiptReference?: string;
  /**
   * How many times the actual and its evidence were re-recorded (SCRUM-834);
   * absent on a payload that predates it, read as 0. A reconcile form pins it
   * with the amount, because a same-amount re-record changes the evidence only.
   */
  actualEvidenceRevision?: number;
  /**
   * Who paid this cost and whether it is on the books (SCRUM-443), as the
   * server derives it from `convex/utils/handoverCostPayment` — the module the
   * closing check reads, so this screen cannot disagree with the verdict.
   * Absent on a payload that predates it: the line then shows no payment row.
   */
  handoverPayment?: HandoverPaymentView;
  /** Where the line came from: the finance company's (legacy) fee template, or typed in by hand. Served with the row. */
  source?: "COMPANY_TEMPLATE" | "MANUAL";
  /** Whether a direct dealership payment would be accepted on this line right now. */
  directPaymentEligible?: boolean;
  /** The live direct payment, when there is one. */
  directPayment?: {
    method: string;
    amountMinor: number;
    paidAt: number;
    reference?: string;
  };
};

export type HandoverPaymentView =
  | "NOT_HANDOVER_LINE"
  | "NO_ACTUAL"
  | "ZERO_ACTUAL"
  | "PAID_CUSTODY"
  | "PAID_DIRECT"
  | "UNPAID"
  | "UNSUPPORTED_TREATMENT"
  | "DEDUCTION_NOT_RECOGNISED"
  | "CONFLICT";

/** The banks offered for a direct payment; `undefined` while loading. */
export type DirectPaymentBankOptions =
  | {
      banks: ReadonlyArray<{
        _id: Id<"bankAccounts">;
        name: string;
        currency: string;
      }>;
      truncated: boolean;
    }
  | undefined;

export type DirectHandoverPayment = {
  /** Names THIS attempt — minted when the form opened, so a retry after a lost response replays it. */
  intentId: string;
  method: DirectPaymentMethodChoice;
  /** The physical bank, for a bank method only — frozen with the attempt like every other field. */
  bankAccountId?: Id<"bankAccounts">;
  paidAt: number;
  reference: string | undefined;
  /**
   * The amount, in minor units, the operator SAW on the form when they chose to
   * pay (the line's rendered actual). The server pays the line's actual only
   * while it is still exactly this, so an edit between render and submit is
   * refused rather than paid at a figure nobody approved.
   */
  expectedAmountMinor: number;
};

export type HandoverCostsSummary = {
  lineCount: number;
  estimatedTotalMinor: number;
  actualTotalMinor: number;
  linesAwaitingActual: number;
  linesAwaitingReconciliation: number;
};

/**
 * Why the server withheld the totals. `listDealCosts` serves `summary: null`
 * together with this whenever the lines do not all share the deal's currency
 * — a sum across denominations is not a number, so none is served, and this
 * section says why instead of showing one. `UNSAFE_AMOUNT` is the other way a
 * total is not a number: a line carrying an amount nobody can read.
 */
export type HandoverCostsSummaryUnavailable = {
  reason: "MIXED_DENOMINATION" | "UNSAFE_AMOUNT";
  dealCurrency: string;
  lineCurrencies: ReadonlyArray<string>;
};

/**
 * One fee the finance company's FROZEN policy configures, as `listDealCosts`
 * derives it from the application's own rule snapshot (owner product
 * correction, #scrum-215 2026-09-12 21:05). Read-only: the expectation is the
 * company's, never typed here, and `actual` is EXACTLY the line
 * `recordTemplateFeeActual` wrote against this position — nothing is matched
 * by name.
 */
export type ExpectedHandoverRow = {
  templateIndex: number;
  feeType: ServedFeeType;
  description: string | undefined;
  /** The frozen estimate, or null with `expectedAmountReason` when the stored value is not a readable figure. */
  expectedAmountMinor: number | null;
  expectedAmountReason: "UNSAFE_AMOUNT" | null;
  /** Another configured fee shares this one's type and description. */
  duplicateIdentity: boolean;
  actual: {
    feeId: string;
    actualAmountMinor: number | undefined;
    currency: string;
    status: string;
  } | null;
};

export type HandoverExpectedCosts = {
  source: "COMPANY_RULE_SNAPSHOT" | "NO_SNAPSHOT" | "NO_TEMPLATES";
  currency: string;
  rows: ReadonlyArray<ExpectedHandoverRow>;
  /** Sum of the configured expectations; null when nothing is configured, or with `expectedTotalReason` when it cannot be read. */
  expectedTotalMinor: number | null;
  expectedTotalReason: "UNSAFE_AMOUNT" | null;
  /** Recorded actuals over every live line; null over mixed denomination. */
  actualTotalMinor: number | null;
  /** expected − actual — a comparison, never an amount still payable. */
  differenceMinor: number | null;
  /** Live lines outside the checklist: unplanned costs and position-less template lines. */
  unplannedLineIds: ReadonlyArray<string>;
  /**
   * Whether "not configured" is the whole story. Served by the same read that
   * serves the checklist: the frozen snapshot is NEVER read live, but the
   * screen says when the company has since configured fees an owner may
   * adopt onto a deal that has not yet been costed. Absent on older payloads.
   */
  adoption?: HandoverFeeAdoption;
};

export type HandoverFeeAdoption = {
  state:
    | "NOT_NEEDED"
    | "AVAILABLE"
    | "COMPANY_HAS_NO_TEMPLATES"
    | "NO_COMPANY_SNAPSHOT"
    | "COMPANY_INACTIVE"
    | "BLOCKED_COSTS_RECORDED"
    | "BLOCKED_DEAL_PROGRESSED"
    /** A stored company template amount is not readable; the mutation would refuse, so nothing is offered. */
    | "COMPANY_TEMPLATES_UNREADABLE"
    /** More templates than one policy may carry; the mutation would refuse, so nothing is offered. */
    | "COMPANY_TEMPLATES_OVER_LIMIT";
  liveTemplateCount: number;
  liveRuleVersion: number | null;
  adopted: { at: number; fromRuleVersion: number } | null;
};

export type HandoverCostsData = {
  lines: ReadonlyArray<HandoverCostLine>;
  /** Null exactly when `summaryUnavailable` says why. Never a plausible number over mixed rows. */
  summary: HandoverCostsSummary | null;
  summaryUnavailable: HandoverCostsSummaryUnavailable | null;
  /** The policy checklist. Absent on a payload that predates it; the section then renders lines only. */
  expected?: HandoverExpectedCosts | null;
  /** The finance company's execution fee (SCRUM-690). Null when the deal expects none; absent on older payloads. */
  executionFee?: HandoverExecutionFee | null;
};

/**
 * The deal's single execution-fee position, as `listDealCosts` serves it — the
 * same verdict the finalization gate and the profit headlines read. The fee's
 * actual is one cost line, LINKED explicitly by id; nothing is matched by type.
 */
export type HandoverExecutionFee = {
  /** The frozen expectation; null when the stored figure is not readable. */
  expectedMinor: number | null;
  /** The linked line, or null while the fee has no actual. */
  boundFeeId: string | null;
  /** No actual linked yet: the deal cannot finalize until one is (0 when not charged). */
  unrecorded: boolean;
  /** The estimate is withheld (ambiguous link, or the frozen total disagrees with the fee). */
  withheld: boolean;
  /** Live lines the server would accept as the fee's actual. */
  eligibleFeeIds: ReadonlyArray<string>;
};

/**
 * The denomination a NEW line is recorded in, as `listDealCosts` SERVES it:
 * the deal's pin when there is one, else the org's verified currency, which
 * the first cost then fixes (the org lock refuses to move it once an
 * application, cost or custody row exists — SCRUM-319). An early cost on an
 * unpinned deal is therefore server-safe in this currency; the add form
 * captures it when it opens and sends it with every attempt.
 */
export type HandoverCostsDenomination = { code: string };

export type NewHandoverCost = {
  /**
   * Names THIS attempt's intent — minted once when the add form opened, so the
   * container's retained command identity survives a retry of the same form
   * and a later, genuinely new line is a new command.
   */
  intentId: string;
  /** The denomination the amount was counted in — captured with the intent, not re-read at submit. */
  currency: string;
  feeType: HandoverFeeType;
  description: string | undefined;
  /**
   * Always undefined from this form. An ADDITIONAL cost is what was actually
   * paid; expectations come from the finance company's policy and are never
   * authored here. Kept in the shape so the container's payload and its
   * retry fingerprint are unchanged for older intents.
   */
  estimatedAmountMinor: undefined;
  actualAmountMinor: number;
  paidTo: HandoverPayee;
  accountingTreatment: HandoverTreatment;
  paidAt: number | undefined;
  receiptReference: string | undefined;
  /**
   * A handover cost is always paid by an employee out of custody cash (owner
   * ruling 2026-09-28, SCRUM-439). This names the record when the caller
   * charges it in the same command — the line is written as that employee's
   * and charged together, so the custody's expenses and the cost line can
   * never disagree. Undefined when the caller may not charge custody: the
   * line is still the employee's and waits under "Charge a cost".
   */
  custodyId: Id<"financeDealCustody"> | undefined;
};

export type ActualHandoverCost = {
  actualAmountMinor: number;
  paidAt: number | undefined;
  receiptReference: string | undefined;
  /** The line's own denomination the amount was scaled at — for the audit trail. */
  currency: string;
};

/**
 * One ADD intent: minted by the PANEL when the form opens, with the deal's
 * served denomination captured at that moment (SCRUM-319). The form renders
 * it; it does not own it — so hiding the form (Cancel, switching to another
 * line, a loading flicker) cannot lose it.
 */
export type AddIntent = { intentId: string; currency: string; scale: number };

/**
 * What has happened to an intent that has gone out at least once. Owned by
 * the panel, keyed by intentId, so a late result is matched to THE attempt
 * it belongs to and never to whatever form happens to be open by then.
 *   SUBMITTING — in flight: nothing may dismiss or replace it;
 *   REFUSED    — the server's own answer (ConvexError), nothing committed;
 *   UNKNOWN    — the response was lost; the cost may already be recorded.
 * `values` is the exact payload that went out; a retry replays it verbatim
 * under the same intent (same idempotency key), never a re-parse of the form.
 */
export type AddAttempt = {
  intent: AddIntent;
  values: NewHandoverCost;
  status: "SUBMITTING" | "REFUSED" | "UNKNOWN";
  message: string | null;
};

/**
 * What an ADD attempt's failure tells the operator. A REFUSED attempt is the
 * server's own answer (a `ConvexError`): it was thrown inside the mutation,
 * so nothing was committed. UNKNOWN is everything else — the response was
 * lost, and the cost may or may not have been recorded. The container
 * classifies; this section only ever repeats what it was told.
 */
export class HandoverCostAttemptError extends Error {
  readonly outcome: "REFUSED" | "UNKNOWN";
  constructor(message: string, outcome: "REFUSED" | "UNKNOWN") {
    super(message);
    this.name = "HandoverCostAttemptError";
    this.outcome = outcome;
  }
}
