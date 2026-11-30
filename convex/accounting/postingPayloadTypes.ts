// Payload shapes of posting events whose rules live in postingRules.ts. A pure move (SCRUM-1054) so the size-capped
// rules file does not grow; postingRules.ts re-exports these names unchanged.

/**
 * partnerId is optional metadata: journal lines carry no partner dimension,
 * and Phase 6 legacy-transaction migration posts these events for old
 * PARTNER_DRAW/CAPITAL_INJECTION rows that never recorded which partner.
 */
export interface PartnerEquityMovementPayload {
  partnerId?: string;
  amountMinor: number;
  currency: string;
  paymentMethod?: string;
  bankAccountId?: string;
}

// GL Phase 13: claim receivables

export interface ClaimSettledPayload {
  claimId: string;
  amountMinor: number;
  currency: string;
  paymentMethod?: string;
}

export interface ClaimWrittenOffPayload {
  claimId: string;
  amountMinor: number;
  currency: string;
}