"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMutation } from "convex/react";
import { Handshake, Loader2 } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/sonner";
import { getLocalizedErrorMessage } from "@/lib/errors";

/**
 * SCRUM-455 PR 2 (docs/adr/2026-12-05-scrum455-cash-deal-without-finance-steps.md): a CASH quote opened as a deal.
 *
 * The standalone "Submit Sale" stays exactly as it is: it covers multi-car, consigned and walk-in sales. This is the
 * second way to finish a single-car cash sale of a showroom-owned car, through the deal cockpit (review and approval,
 * handover, settlement). `applications.createFromQuote` is the authority; everything below only decides whether the
 * button is worth showing.
 */

type CashDealQuote = Pick<Doc<"quotes">, "vehicleId" | "vehicleItems" | "mode" | "companyId">;

/**
 * Whether to offer "Open cash deal". Mirrors, for VISIBILITY only:
 *   - the quote is a cash deal by the server's classifier inputs (`isCashDealApplication`): no finance company and mode
 *     CASH or not recorded. A quote naming a company would open a financed application under a "cash" label;
 *   - exactly one car: `createFromQuote` refuses any other count;
 *   - a showroom-owned car, never SOURCED (consigned): the ADR's invariant covers showroom-owned cars, and the cash
 *     balance approval treats a SOURCED car as out of scope, so a consigned car stays on the standalone path. A car the
 *     wizard does not hold (its ownership unknown here) is not offered either.
 * The permission (`create:sales`, what `createFromQuote` requires) is the caller's to pass in.
 */
export function cashDealOffered({
  quote,
  selectedVehicle,
  selectedVehicles,
}: Readonly<{
  quote: CashDealQuote | null | undefined;
  selectedVehicle?: Doc<"vehicles">;
  selectedVehicles?: ReadonlyArray<{ vehicle: Doc<"vehicles"> }>;
}>): boolean {
  if (!quote || quote.companyId !== undefined) return false;
  if (quote.mode !== undefined && quote.mode !== "CASH") return false;
  const lines = quote.vehicleItems ?? [{ vehicleId: quote.vehicleId }];
  if (lines.length !== 1 || !lines[0]?.vehicleId) return false;
  const vehicleId = lines[0].vehicleId;
  const vehicle =
    selectedVehicles?.find((line) => line.vehicle?._id === vehicleId)?.vehicle ??
    (selectedVehicle?._id === vehicleId ? selectedVehicle : undefined);
  return vehicle !== undefined && vehicle.sourceType !== "SOURCED";
}

/** The deal cockpit of an application: the route the INSTALLMENT path links to after `createFromQuote`. */
export const applicationDealHref = (orgId: Id<"organizations">, applicationId: Id<"financeApplications">) =>
  `/${orgId}/applications/${applicationId}/deal`;

/**
 * The button, and once the deal exists, a link back to it (the navigation below normally takes the operator there
 * first; the link covers a slow or interrupted navigation without offering a second create).
 *
 * `createFromQuote` is not idempotent per quote: a second call is refused ("An application already exists for this
 * quote"). So a ref guards the call synchronously — `disabled` only takes effect after React re-renders — and stays
 * set after a success, so this screen can never ask for a second deal. A refusal releases it for a retry.
 */
export function OpenCashDealAction({
  orgId,
  quoteId,
  applicationId,
  offered,
  disabled = false,
  t,
  onOpened,
}: Readonly<{
  orgId: Id<"organizations"> | null | undefined;
  quoteId: Id<"quotes">;
  /** The application this quote opened, once it exists. */
  applicationId: Id<"financeApplications"> | null;
  offered: boolean;
  /** Another action on this quote is in flight (the standalone completion). */
  disabled?: boolean;
  t: (key: string) => string;
  onOpened: (applicationId: Id<"financeApplications">) => void;
}>) {
  const router = useRouter();
  const createApplication = useMutation(api.applications.createFromQuote);
  const [opening, setOpening] = useState(false);
  const inFlight = useRef(false);

  if (applicationId && orgId) {
    return (
      // The INSTALLMENT path's "View Application" link: the one primary action once the deal exists (SCRUM-417).
      <Button
        asChild
        size="lg"
        className="order-first min-w-[200px] bg-emerald-600 hover:bg-emerald-700"
        data-testid="wizard-open-cash-deal-link"
      >
        <Link href={applicationDealHref(orgId, applicationId)}>
          <Handshake className="w-4 h-4 me-2" aria-hidden />
          {t("OpenCashDeal")}
        </Link>
      </Button>
    );
  }
  if (!offered || !orgId) return null;

  const handleOpen = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setOpening(true);
    try {
      // No quotation: a cash deal has no financier (CASH_DEAL_NO_FINANCIER_STEP), so nothing is confirmed here.
      const id = await createApplication({ orgId, quoteId });
      onOpened(id);
      toast.success(t("CashDealOpenedSuccess"));
      router.push(applicationDealHref(orgId, id));
    } catch (error) {
      inFlight.current = false;
      toast.error(getLocalizedErrorMessage(error, t));
    } finally {
      setOpening(false);
    }
  };

  return (
    <Button
      type="button"
      onClick={() => void handleOpen()}
      disabled={opening || disabled}
      aria-busy={opening}
      // The INSTALLMENT path's "Start Finance Application" styling: a secondary action until the deal exists.
      variant="outline"
      size="lg"
      className="min-w-[200px]"
      data-testid="wizard-open-cash-deal"
    >
      {opening ? (
        <Loader2 className="w-4 h-4 me-2 animate-spin" aria-hidden />
      ) : (
        <Handshake className="w-4 h-4 me-2" aria-hidden />
      )}
      {opening ? t("OpeningCashDeal") : t("OpenCashDeal")}
    </Button>
  );
}
