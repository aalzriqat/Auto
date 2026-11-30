import type { LineSpec } from "./postingRules";

// SCRUM-1057 PURE MOVE (function body and comment unchanged apart from the export keyword): moved out of postingRules.ts to
// make room under that file's size ceiling.
/**
 * The dimension that says WHICH finance company a line belongs to: the configured
 * company's id, or - for a manual company - the name frozen on the application.
 * Exactly one is required; neither is refused rather than posted to nobody.
 */
export function financePayerDims(p: {
  financeCompanyId?: string;
  payerNameSnapshot?: string;
}): Pick<LineSpec, "financeCompanyId" | "payerNameSnapshot"> {
  if (p.financeCompanyId !== undefined && p.payerNameSnapshot !== undefined) {
    throw new Error("A finance-company posting names both a configured company and a manual payer - refusing to post.");
  }
  if (p.financeCompanyId !== undefined) return { financeCompanyId: p.financeCompanyId };
  if (p.payerNameSnapshot !== undefined && p.payerNameSnapshot.trim() !== "") {
    return { payerNameSnapshot: p.payerNameSnapshot };
  }
  throw new Error("A finance-company posting names no payer - refusing to post.");
}
