/**
 * Exact text of the supplier-payables close warnings that
 * accountingPeriods.closeChecklist emits when the reconciliation is UNAVAILABLE.
 *
 * The close mutation matches acknowledged warnings by exact string, so the
 * server text must never be localized or reworded in place. The close dialog
 * imports these same constants to translate them at display time only — one
 * definition, so the two sides cannot drift apart.
 */
export const SUPPLIER_PAYABLES_RECON_PENDING_POSTINGS_WARNING =
  "Supplier payables reconciliation could not be completed: accounting postings or drafts that affect supplier payables are still pending. Resolve them, then re-check.";

export const SUPPLIER_PAYABLES_RECON_OVER_LIMIT_WARNING =
  "Supplier payables reconciliation could not be completed: there are too many records to verify in one pass. Review supplier payables manually.";

export const SUPPLIER_PAYABLES_RECON_DATE_WARNING =
  "Supplier payables reconciliation could not be completed as of the requested date: the current subledger cannot be compared with the ledger at that date. Review supplier payables manually.";
export const SUPPLIER_RECOVERABLES_RECON_FAMILY_WARNING =
  "Supplier recoverables reconciliation could not be completed: the control account includes source families outside supplier cost recoveries. Reconcile the whole control account manually.";
export const EMPLOYEE_ADVANCES_RECON_FAMILY_WARNING =
  "Employee advances reconciliation could not be completed: the control account includes source families outside payroll advances. Reconcile the whole control account manually.";
/**
 * SCRUM-876: emitted when the supplier-payables comparison cannot be made as of the period end because a
 * supplier payable moved, or an AP posting is dated, after it (or the date is unusable). The subledger
 * is the payables' current state and cannot be restated to the period end. Server text is the
 * acknowledgement key; the close dialog translates it at display time only.
 */
export const SUPPLIER_PAYABLES_RECON_POST_CUTOFF_WARNING =
  "Supplier payables reconciliation could not be completed as of the period end: supplier payable or accounts payable activity is dated after that date (or the date is not usable), and the payables cannot be restated to it. Review supplier payables manually.";

/**
 * SCRUM-889: emitted when a journal line on the supplier-payables account is not consistent with the organization's
 * own records (its parent entry is missing or belongs to another organization, or the line carries another
 * organization's id), so the ledger side cannot be trusted. Server text is the acknowledgement key; the close dialog
 * translates it at display time only.
 */
export const SUPPLIER_PAYABLES_RECON_INCONSISTENT_REFERENCE_WARNING =
  "Supplier payables reconciliation could not be completed: a journal line on the supplier payables account is not consistent with this organization's records (its journal entry is missing or belongs to another organization, or the line carries another organization's id). Review the ledger manually.";

/**
 * SCRUM-889: emitted when the opening-balance source records behind an opening supplier payable cannot be read or do
 * not agree with the payable. Server text is the acknowledgement key; the close dialog translates it at display time only.
 */
export const SUPPLIER_PAYABLES_RECON_OPENING_SOURCE_WARNING =
  "Supplier payables reconciliation could not be completed: the opening-balance source records of a supplier payable could not be verified. Review the opening balances manually.";

/**
 * The warning for an UNAVAILABLE supplier-payables reconciliation, chosen by its reason. A reason this function does not
 * name (OVER_LIMIT, or anything added later) keeps the over-limit text, as it did before the reasons were split, so a
 * new reason must be named here or it will be reported as "too many records".
 */
export function supplierPayablesUnavailableWarning(reason: string | undefined): string {
  if (reason === "PENDING_POSTINGS") return SUPPLIER_PAYABLES_RECON_PENDING_POSTINGS_WARNING;
  if (reason === "POST_CUTOFF_ACTIVITY" || reason === "INVALID_DATE") return SUPPLIER_PAYABLES_RECON_POST_CUTOFF_WARNING;
  if (reason === "INCONSISTENT_REFERENCE") return SUPPLIER_PAYABLES_RECON_INCONSISTENT_REFERENCE_WARNING;
  if (reason === "OPENING_SOURCE_UNAVAILABLE") return SUPPLIER_PAYABLES_RECON_OPENING_SOURCE_WARNING;
  return SUPPLIER_PAYABLES_RECON_OVER_LIMIT_WARNING;
}

/**
 * SCRUM-1057 D5: emitted whenever manual journals moved a control account inside the period (net, per currency), even when
 * the reconciliation leaves nothing unexplained - a reviewer must see that a person, not a document, moved that balance.
 * `amount` is the signed net movement in the account's own direction, already formatted in major units.
 */
export function manualJournalMovementWarning(family: string, currency: string, amount: string): string {
  return `Manual journals moved the ${family} control account by a net ${amount} ${currency} in this period. The reconciliation names this amount and judges only what is left; review the manual journals before closing.`;
}

export const MANUAL_JOURNAL_MOVEMENT_OVER_LIMIT_WARNING =
  "Manual journal movement on the control accounts could not be fully checked: there are too many manual journals to read in one pass. Review the manual journals manually.";

/**
 * SCRUM-858 (round-1 review F2): emitted when the customer-deposits comparison cannot be made as of
 * the period end because deposit activity is dated after it. Server text is the acknowledgement key,
 * like the two above; the close dialog translates it at display time only.
 */
export const CUSTOMER_DEPOSITS_RECON_UNAVAILABLE_WARNING =
  "Customer deposits reconciliation could not be completed as of the period end: deposit activity was recorded after that date, and the deposit side cannot be restated to it. Review customer deposits manually.";

/**
 * SCRUM-858 — owner ruling 2026-10-28: a subledger-to-GL difference in an
 * organization that has an opening balance is REPORTED under this label. No
 * journal, plug, clearing line or equity entry is ever posted to force the two
 * sides together; the difference stays visible until finance resolves its source.
 */
export const UNEXPLAINED_OPENING_DIFFERENCE_LABEL = {
  en: "Unexplained opening-balance reconciliation difference",
  ar: "فرق أرصدة افتتاحية غير مفسر قيد المطابقة",
} as const;

/** Fixed text per family (the close mutation matches acknowledged warnings by exact string). */
export const OPENING_DIFFERENCE_WARNING_BY_FAMILY = {
  SUPPLIER_PAYABLES: `${UNEXPLAINED_OPENING_DIFFERENCE_LABEL.en}: supplier payables (current-state check). Nothing was posted to correct it; review the opening source.`,
  EMPLOYEE_ADVANCES: `${UNEXPLAINED_OPENING_DIFFERENCE_LABEL.en}: employee advances (current-state check). Nothing was posted to correct it; review the opening source.`,
  SUPPLIER_RECOVERABLES: `${UNEXPLAINED_OPENING_DIFFERENCE_LABEL.en}: supplier recoverables (current-state check). Nothing was posted to correct it; review the opening source.`,
  PARTNER_CAPITAL: `${UNEXPLAINED_OPENING_DIFFERENCE_LABEL.en}: partner capital (current-state check). Nothing was posted to correct it; review the opening source.`,
} as const;

export const OPENING_RECON_UNAVAILABLE_WARNING_BY_FAMILY = {
  EMPLOYEE_ADVANCES: "Employee advances reconciliation could not be completed: accounting postings are still pending, the opening source is unavailable, the requested date cannot be reconstructed, or there are too many records to verify. Resolve them, then re-check.",
  SUPPLIER_RECOVERABLES: "Supplier recoverables reconciliation could not be completed: accounting postings are still pending, the opening source is unavailable, the requested date cannot be reconstructed, or there are too many records to verify. Resolve them, then re-check.",
  PARTNER_CAPITAL: "Partner capital reconciliation could not be completed: accounting postings are still pending, the opening source is unavailable, the requested date cannot be reconstructed, or there are too many records to verify. Resolve them, then re-check.",
} as const;

/**
 * SCRUM-858/852 (owner ruling 2026-11-04): the opening-balance difference was posted to the suspense account
 * and nobody has classified it yet. Emitted only after a complete balance read proves it is nonzero.
 * Server text is the acknowledgement key; the close
 * dialog translates it at display time only.
 */
export const OPENING_SUSPENSE_OPEN_WARNING =
  "The opening-balance suspense account still carries a balance. Clearing it to its real accounts needs a manual journal, and manual journals are turned off during the pilot, so it stays open for now; it is never moved to equity automatically.";

/**
 * SCRUM-1083: account 1910 (the owner-approved November 2026 close difference) is non-zero. Fixed text: the close matches it verbatim.
 */
export const CLOSE_DIFFERENCE_OPEN_WARNING =
  "The November 2026 close difference account (1910) still carries an owner-approved, unexplained balance. It is visible here on purpose and is never moved automatically; reclassifying it needs its own owner ruling and a reviewed close entry.";
export const CLOSE_DIFFERENCE_UNAVAILABLE_WARNING =
  "[CLOSE_DIFFERENCE_UNAVAILABLE] The balance of the November 2026 close difference account (1910) could not be verified. Review the ledger, then re-check.";

export const OPENING_SUSPENSE_UNAVAILABLE_WARNING =
  "[OPENING_SUSPENSE_UNAVAILABLE] The opening-balance suspense balance could not be verified. Review the opening source and ledger, then re-check.";
export const OPENING_SUSPENSE_UNAVAILABLE_WARNING_AR =
  "[OPENING_SUSPENSE_UNAVAILABLE] تعذر التحقق من رصيد حساب فروقات الأرصدة الافتتاحية. راجع مصدر الأرصدة الافتتاحية ودفتر الأستاذ، ثم أعد التحقق.";
