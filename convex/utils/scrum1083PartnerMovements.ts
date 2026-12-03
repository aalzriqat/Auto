import type { Id } from "../_generated/dataModel";
import { SCRUM1083_ORG_ID, SCRUM1083_PARTNER_MOVEMENTS, type PartnerMovementTarget } from "./scrum1083Targets";

/**
 * SCRUM-1083 (ONE-TIME, removable): the reviewed partner movements of the November 2026 close (E8, E10). The permanent
 * wrapper in partnerEquity.ts imports `partnerMovementItem` only, so removing this module makes the wrapper refuse every
 * movement.
 */
export const partnerMovementItems = (): ReadonlyArray<PartnerMovementTarget> => SCRUM1083_PARTNER_MOVEMENTS;

/** The registered movement, or null: an unknown id, or another organisation. */
export function partnerMovementItem(orgId: Id<"organizations">, itemId: string): PartnerMovementTarget | null {
  if (String(orgId) !== SCRUM1083_ORG_ID) return null;
  return partnerMovementItems().find((candidate) => candidate.itemId === itemId) ?? null;
}