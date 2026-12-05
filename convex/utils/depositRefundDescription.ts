import type { Doc } from "../_generated/dataModel";

/**
 * The description of the cash-out row a deposit refund writes. Moved out of `depositHelpers.ts` (SCRUM-963 size ceiling) with
 * SCRUM-455; the wording is unchanged.
 */
export function depositRefundDescription(
  deposit: Pick<Doc<"deposits">, "quoteId" | "reservationId">,
  vehicle: Pick<Doc<"vehicles">, "year" | "make" | "model"> | null,
  customer: Pick<Doc<"customers">, "firstName" | "lastName"> | null
): string {
  const vehicleLabel = vehicle ? `${vehicle.year} ${vehicle.make} ${vehicle.model}`.trim() : "Vehicle";
  const customerLabel = customer ? `${customer.firstName ?? ""} ${customer.lastName ?? ""}`.trim() || "Customer" : "Customer";
  const sourceLabel = deposit.quoteId ? `quote ${deposit.quoteId}` : deposit.reservationId ? `reservation ${deposit.reservationId}` : "vehicle hold";
  return `Deposit refund for ${sourceLabel} - ${vehicleLabel} - ${customerLabel}`;
}
