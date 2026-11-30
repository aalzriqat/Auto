import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { resolveOpeningSettlementBasis, type OpeningSettlementBasis } from "./openingSettlementBasis";
import { claimCorrectionEvents, claimCorrectionInForce, type ClaimCorrectionInForce } from "./openingSupplierClaimCorrectionProof";
import { claimPartsProblem, OPENING_CLAIM_APPLY_VERSION, type OpeningClaimCorrectionPayload } from "./openingSupplierClaimCorrectionPayload";
import { SYSTEM_KEYS } from "./defaultChart";
import { checkPostingAllowed } from "./postingPeriod";
import { SCRUM1019_CURRENCY, SCRUM1019_OPENING_DATE_MS, SCRUM1019_ORG_ID } from "./scrum1019Items";
import { SCRUM1019_OPENING_CLAIM_ITEMS, type OpeningClaimItem } from "./scrum1019OpeningClaimItems";

/**
 * SCRUM-1019 (ONE-TIME, removable): the reviewed registry of opening claim corrections and the inspection of one item against
 * the database. The permanent engine hook imports `openingClaimItemFor` only, so removing this module (and the registry)
 * makes the hook refuse every posting of the event type, exactly as the post-cutover correction does.
 */
type Ctx = QueryCtx | MutationCtx;
type AvailableBasis = Extract<OpeningSettlementBasis, { kind: "AVAILABLE" }>;

export const openingClaimItems = (): ReadonlyArray<OpeningClaimItem> => SCRUM1019_OPENING_CLAIM_ITEMS;

/** Every internal contradiction of the registry itself (the plan reports it; the apply refuses on it). */
export function openingClaimRegistryProblems(registry: ReadonlyArray<OpeningClaimItem>): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  const rows = new Set<string>();
  for (const item of registry) {
    if (ids.has(item.id)) problems.push(`${item.id}: duplicate item id`);
    ids.add(item.id);
    if (rows.has(item.recoveryId)) problems.push(`${item.id}: a second item for the same claim row`);
    rows.add(item.recoveryId);
    const whole = [item.allocationMinor, item.reductionMinor, item.retainedEarningsMinor, item.suspenseMinor];
    if (!whole.every((n) => Number.isSafeInteger(n) && n >= 0)) problems.push(`${item.id}: an amount is not a whole, non-negative number`);
    if (item.reductionMinor <= 0) problems.push(`${item.id}: the reduction is not positive`);
    if (item.suspenseSide !== "DEBIT" && item.suspenseSide !== "CREDIT") problems.push(`${item.id}: the suspense side is neither DEBIT nor CREDIT`);
    else if (claimPartsProblem(item) !== null) problems.push(`${item.id}: ${claimPartsProblem(item)}`);
    if (item.reductionMinor >= item.allocationMinor) problems.push(`${item.id}: the reduction is not below the allocation`);
  }
  return problems;
}

/** The registered item a posting payload names, or null: wrong organisation, a contradictory registry, or any difference. */
export function openingClaimItemFor(orgId: Id<"organizations">, payload: OpeningClaimCorrectionPayload): OpeningClaimItem | null {
  if (String(orgId) !== SCRUM1019_ORG_ID) return null;
  const registry = openingClaimItems();
  if (openingClaimRegistryProblems(registry).length > 0) return null;
  const item = registry.find((candidate) => candidate.id === payload.itemId);
  if (item === undefined || item.recoveryId !== payload.recoveryId || item.openingDraftId !== payload.openingDraftId ||
      item.openingRowKey !== payload.openingRowKey || item.reductionMinor !== payload.reductionMinor ||
      item.retainedEarningsMinor !== payload.retainedEarningsMinor || item.suspenseMinor !== payload.suspenseMinor ||
      item.suspenseSide !== payload.suspenseSide) return null;
  return item;
}

export type ClaimState = "READY" | "APPLIED" | "UNDONE" | "REFUSED";
export interface ClaimInspection {
  item: OpeningClaimItem;
  state: ClaimState;
  problems: string[];
  row: Doc<"supplierCostRecoveries"> | null;
  basis: AvailableBasis | null;
  inForce: ClaimCorrectionInForce | null;
  applyEvent: Doc<"accountingEvents"> | null;
}

/** Reads one item against the database: READY, APPLIED, UNDONE or REFUSED, with every reason. Never writes. */
export async function inspectOpeningClaim(ctx: Ctx, orgId: Id<"organizations">, item: OpeningClaimItem): Promise<ClaimInspection> {
  const out: ClaimInspection = { item, state: "REFUSED", problems: [], row: null, basis: null, inForce: null, applyEvent: null };
  if (String(orgId) !== SCRUM1019_ORG_ID) { out.problems.push("this organization is not the one the correction is pinned to"); return out; }
  const rowId = ctx.db.normalizeId("supplierCostRecoveries", item.recoveryId);
  const row = rowId === null ? null : await ctx.db.get(rowId);
  if (row === null || row.orgId !== orgId || row.origin !== "OPENING") { out.problems.push("the claim row does not exist in this organization as an opening row"); return out; }
  out.row = row;
  const draftId = ctx.db.normalizeId("openingBalanceDrafts", item.openingDraftId);
  if (draftId === null || row.openingBalanceDraftId !== draftId || row.openingRowKey !== item.openingRowKey) out.problems.push("the row is not the pinned opening row");
  if (String(row.supplierId) !== item.supplierId) out.problems.push("the row's supplier is not the pinned supplier");
  if (row.purpose !== "CLAIM") out.problems.push("the row is not a claim");
  if (row.currency.toUpperCase() !== SCRUM1019_CURRENCY) out.problems.push("the row is not in the pinned currency");
  if (draftId !== null) {
    const basis = await resolveOpeningSettlementBasis(ctx, orgId, { draftId, rowKey: item.openingRowKey }, "SUPPLIER_RECOVERABLE");
    if (basis.kind !== "AVAILABLE") out.problems.push("the opening settlement basis of the row is unavailable");
    else {
      out.basis = basis;
      if (basis.amountMinor !== item.allocationMinor) out.problems.push("the opening allocation differs from the pinned amount");
      if (basis.allocation.kind !== "SUPPLIER_RECOVERABLE" || basis.allocation.purpose !== "CLAIM") out.problems.push("the opening allocation is not a supplier claim");
      if (basis.asOfDate !== SCRUM1019_OPENING_DATE_MS) out.problems.push("the opening is not dated on the pinned opening date");
      if (basis.currency.toUpperCase() !== SCRUM1019_CURRENCY) out.problems.push("the opening is not in the pinned currency");
      const account = await ctx.db.get(basis.accountId);
      if (account?.systemKey !== SYSTEM_KEYS.RECEIVABLE_FROM_SUPPLIERS) out.problems.push("the row's control account is not Receivable from Suppliers");
    }
  }
  if (out.problems.length > 0) return out;
  const basis = out.basis!;
  const events = await claimCorrectionEvents(ctx, orgId, item.recoveryId);
  if (events.length === 0) {
    if (row.status !== "OPEN" && row.status !== "PARTIALLY_RECOVERED") out.problems.push(`the row is ${row.status}`);
    if (row.amountDueMinor !== item.allocationMinor) out.problems.push("the row's due amount differs from the pinned amount");
    if (row.amountRecoveredMinor > item.allocationMinor - item.reductionMinor) out.problems.push("more is recovered than the corrected amount");
    if (!(await checkPostingAllowed(ctx, orgId, basis.asOfDate)).ok) out.problems.push("the accounting period of the opening date is not open");
    out.state = out.problems.length === 0 ? "READY" : "REFUSED";
    return out;
  }
  const inForce = await claimCorrectionInForce(ctx, orgId, row, { basis });
  out.inForce = inForce;
  if (inForce === null) { out.problems.push("the stored correction events cannot be proven"); return out; }
  out.applyEvent = events.find((event) => event.eventVersion === OPENING_CLAIM_APPLY_VERSION) ?? null;
  if (inForce.reductionMinor === 0) {
    out.state = "UNDONE";
    if (row.amountDueMinor !== item.allocationMinor) out.problems.push("the correction was undone but the row differs from its allocation");
    return out;
  }
  if (inForce.reductionMinor !== item.reductionMinor || inForce.retainedEarningsMinor !== item.retainedEarningsMinor ||
      inForce.suspenseMinor !== item.suspenseMinor || inForce.suspenseSide !== item.suspenseSide) out.problems.push("the applied correction differs from the registry");
  if (row.amountDueMinor !== item.allocationMinor - item.reductionMinor) out.problems.push("the row's due amount differs from the corrected amount");
  out.state = "APPLIED";
  return out;
}
