import type {
  DealStopped,
  HandoverCostSource,
  DirectPaymentBankOptions,
  DirectHandoverPayment,
  ExpectedHandoverRow,
  HandoverCostsData,
  HandoverCostsDenomination,
  NewHandoverCost,
  ActualHandoverCost,
} from "./types";

export type HandoverCostsPanelProps = Readonly<{
  /** `undefined` while loading or when this caller may not read the cost rows. */
  costs: HandoverCostsData | undefined;
  /**
   * Whether `costs` being undefined means "not yet" rather than "not for you".
   * The two are different sentences; saying "not readable with your
   * permissions" to an authorised caller for the first render is a lie.
   */
  loading: boolean;
  denomination: HandoverCostsDenomination;
  /** Minor-unit scale of a denomination code. */
  scaleOf: (currency: string) => number;
  /** Spells a minor amount IN THE GIVEN currency. */
  money: (minor: number, currency: string) => string;
  /** `create:finance_application` — the permission RECORD, ADD, EDIT and REMOVE all check. */
  canManage: boolean;
  /** Informational only; the server decides what a closed deal still accepts. */
  dealClosed: boolean;
  /** Where a new cost's cash comes from — always an employee's custody. */
  costSource: HandoverCostSource;
  t: (key: string) => string;
  onAdd: (values: NewHandoverCost) => Promise<void>;
  /** The operator cancelled a form that had already attempted once: its intent is over. */
  onAbandonAdd: (intentId: string) => void;
  onRecordActual: (feeId: string, values: ActualHandoverCost) => Promise<void>;
  onVoid: (feeId: string, reason: string) => Promise<void>;
  /** `expectedActualAmountMinor` is the actual the checker was looking at; the server refuses a stale one. */
  onReconcile?: (
    feeId: string,
    notes: string,
    expectedActualAmountMinor: number,
    expectedActualEvidenceRevision: number,
  ) => Promise<void>;
  /**
   * Records the ACTUAL for a configured fee, by its position in the deal's
   * frozen snapshot. Every other field is the server's. Absent when the
   * container predates the checklist; the rows then render without an action.
   *
   * Rejects with `HandoverCostAttemptError` so the form can tell a REFUSED
   * attempt (the server's answer, nothing committed) from an UNKNOWN one (the
   * response was lost; the line may exist).
   */
  onRecordTemplateActual?: (
    row: ExpectedHandoverRow,
    values: ActualHandoverCost,
  ) => Promise<void>;
  /**
   * The operator closed a configured row's form after an attempt whose result
   * never arrived: that recording's retained identity is over. Safe by the
   * server's one-live-line-per-position rule — a later attempt under a NEW
   * identity is either the first to land, or refused because the lost one did.
   */
  onAbandonTemplateActual?: (row: ExpectedHandoverRow) => void;
  /**
   * `confirm:finance_disbursement` — the only permission that records a direct
   * dealership payment (owner ruling R1: only managers and accountants move
   * money). Everyone else is told who can, never offered a button that refuses.
   */
  canRecordDirectPayment?: boolean;
  /**
   * `confirm:finance_disbursement` — the permission `reconcileDealFee` checks,
   * which is NOT the one that records the line (`create:finance_application`).
   * Without it a line awaiting reconciliation shows who can, never a button
   * that refuses (SCRUM-446).
   */
  canReconcile?: boolean;
  /** SCRUM-54: the banks a bank-method payment may name (the deal's currency). */
  directPaymentBankOptions?: DirectPaymentBankOptions;
  /** Records the dealership's own payment of a line. Rejects with `HandoverCostAttemptError`. */
  onRecordDirectPayment?: (
    feeId: string,
    values: DirectHandoverPayment,
  ) => Promise<void>;
  /** The form closed after an attempt whose result never arrived: that identity is over. */
  onAbandonDirectPayment?: (feeId: string, intentId: string) => void;
  /**
   * The lines the server's `HANDOVER_COSTS_PAID` check names as waiting on the
   * LEDGER (`feeIds` of that check while it is blocked): a direct payment
   * recorded but not yet posted (no open period for its date), or a payment
   * taken back whose reversal has not posted. The row alone cannot say so, and
   * a queued payment must never read as paid. Only lines already in a paid or
   * zero state are affected — a line the check names for having no payment
   * keeps its own row.
   */
  postingHoldFeeIds?: ReadonlyArray<string>;
  /**
   * The server's verdict on the `HANDOVER_COSTS_PAID` check, or undefined while
   * readiness is loading or unavailable. The green "paid" badge is shown ONLY
   * when this is READY — the one state in which the ledger proof has run over
   * every line and passed. Any other state cannot say a recorded payment is on
   * the books, so it is shown as recorded, not as paid.
   */
  handoverCostsCheck?: "READY" | "BLOCKED" | "UNAVAILABLE" | "NOT_APPLICABLE";
  /**
   * The server's verdict on the `CUSTODY_ON_LEDGER` check (SCRUM-443 v6). A
   * custody-paid line's emerald "Paid from custody" is shown ONLY when this is
   * READY (or the deal is closed): the row says a posting was made, the ledger
   * says whether it landed (a closed period queues it). Any other state, or none
   * while readiness loads, shows the neutral "Recorded — waiting for posting".
   */
  custodyLedgerCheck?: "READY" | "BLOCKED" | "UNAVAILABLE" | "NOT_APPLICABLE";
  /**
   * The deal is stopped: CANCELLED or REJECTED, derived by the cockpit from the
   * same app record the server's `dealAcceptsNewCustodyCash` reads (SCRUM-443).
   * A stopped deal is not closed by the normal path, so no closing check will
   * confirm its payments on the books: they are shown as recorded on a stopped
   * deal — no green claim of a settled cost — and no new payment is offered.
   * Labels follow the app status, not finalization: `cancelApplication` can leave
   * `finalizedSaleId` set on a CANCELLED deal, and `dealClosed` (the server's
   * economics-frozen verdict) still suppresses the edit notes on such a deal.
   * (A stop never reverses a direct payment: the money left.)
   */
  dealStopped?: DealStopped;
  /**
   * SCRUM-690: records the execution fee's actual as a new line, linked in the
   * same write (`recordExecutionFeeActual`). Rejects with `HandoverCostAttemptError`.
   */
  onRecordExecutionFee?: (values: ActualHandoverCost) => Promise<void>;
  /** The record form closed after an attempt whose result never arrived. */
  onAbandonExecutionFee?: () => void;
  /** Links an existing line as the execution fee's actual (`bindExecutionFeeLine`). */
  onLinkExecutionFee?: (feeId: string) => Promise<void>;
  /** Unlinks it, with a reason (`unbindExecutionFeeLine`). */
  onUnlinkExecutionFee?: (feeId: string, reason: string) => Promise<void>;
}>;
