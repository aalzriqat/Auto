import type { Doc } from "../_generated/dataModel";
import { AppErrorCode, throwAppError } from "./errors";

/**
 * SCRUM-1098: the coded refusals of `createFromQuote` (domains/deal/quoteIntake.ts). The same text lives in
 * `lib/i18n/domains/cashBalanceApprovalErrors.ts` as `ServerError_<code>` (EN + AR). The three older refusals keep
 * their English text byte for byte; only the code is new.
 */
export const QUOTE_INTAKE_MESSAGES = {
  CASH_DEAL_SOURCED_VEHICLE_REFUSED:
    "A consigned car cannot be sold through a cash deal. Use Submit Sale for this car. Nothing has been changed.",
  APPLICATION_SINGLE_VEHICLE_ONLY: "Finance applications currently support exactly one vehicle.",
  APPLICATION_ALREADY_EXISTS_FOR_QUOTE: "An application already exists for this quote.",
  VEHICLE_HAS_ACTIVE_APPLICATION:
    "This vehicle already has an active finance application. Cancel it before starting a new one.",
} as const satisfies Partial<Record<AppErrorCode, string>>;

export type QuoteIntakeRefusalCode = keyof typeof QUOTE_INTAKE_MESSAGES;

export function refuseQuoteIntake(code: QuoteIntakeRefusalCode): never {
  return throwAppError(AppErrorCode[code], QUOTE_INTAKE_MESSAGES[code]);
}

/**
 * Invariant (ADR 2026-12-07-scrum1098): no cash deal exists for a SOURCED (consigned) car. `cashDeal` is the caller's
 * `isCashDealApplication` verdict, the only classifier; nothing here decides it. Called before any write.
 */
export function refuseCashDealOnSourcedVehicle(
  cashDeal: boolean,
  vehicles: Iterable<Pick<Doc<"vehicles">, "sourceType">>,
): void {
  if (!cashDeal) return;
  for (const vehicle of vehicles) {
    if (vehicle.sourceType === "SOURCED") refuseQuoteIntake("CASH_DEAL_SOURCED_VEHICLE_REFUSED");
  }
}
