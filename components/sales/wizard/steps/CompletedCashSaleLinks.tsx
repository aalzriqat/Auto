"use client";

import Link from "next/link";
import { BadgeCheck } from "lucide-react";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";

/**
 * What replaces the submit button once the sale exists.
 *
 * Extracted as a statement rather than left inline. Inline it was a three-deep
 * ternary wrapping fifty lines of JSX — `paymentType === "CASH" ? (submitted ?
 * (one ? … : …) : …)` — and working out which condition produced which control
 * meant holding three open ternaries at once (Sonar S3358). Same markup, same
 * behaviour; only the reader's job changes.
 *
 * Moved out of Step4QuoteSuccess unchanged (SCRUM-455 PR 2), so that file keeps
 * shrinking toward the 600-line limit while it gains the cash-deal action.
 */
export function CompletedCashSaleLinks({
  orgId,
  deals,
  t,
}: Readonly<{
  orgId: Id<"organizations"> | null | undefined;
  deals: ReadonlyArray<{ saleId: Id<"sales">; label: string | null }>;
  t: (key: string) => string | undefined;
}>) {
  if (deals.length === 1) {
    return (
      <Button asChild size="lg" className="min-w-[200px] bg-emerald-600 hover:bg-emerald-700">
        <Link
          href={orgId ? `/${orgId}/sales/${deals[0].saleId}/deal` : "#"}
        >
          <BadgeCheck className="w-4 h-4 me-2" />
          {t("OpenDeal") ?? "Open Deal"}
        </Link>
      </Button>
    );
  }
  if (deals.length === 0) return null;
  /**
   * One row per car, each naming the car it belongs to.
   *
   * A quote for three cars completes three separate deals, and the deal screen
   * is keyed on ONE sale — so there is no single link that could be correct
   * here. Numbered links ("Deal 1, 2, 3") would make the operator open each one
   * to find out which car it is; the car's own name is the label that saves
   * that trip.
   *
   * Two nested elements, and the outer one carries NO max-width on purpose.
   * `w-full` alone does not win a row in a `flex-wrap` strip: `max-w-md` clamps
   * the item's hypothetical size, so the sibling buttons still fit beside it
   * and the list rendered shoulder-to-shoulder with them — caught by looking at
   * the render, not by any test. The outer div is genuinely full-width so it
   * takes its own line; the inner one does the measuring.
   */
  return (
    <div className="w-full">
      <div className="mx-auto w-full max-w-md space-y-2 text-start">
        <p className="text-sm text-muted-foreground">
          {t("DealsCreatedForEachVehicle") ?? "A deal was created for each vehicle"}
        </p>
        {deals.map((deal, index) => (
          <Button
            key={deal.saleId}
            asChild
            variant="outline"
            size="lg"
            className="w-full justify-between border-emerald-500/40 text-emerald-700 hover:bg-emerald-500/10 dark:text-emerald-400"
          >
            <Link href={orgId ? `/${orgId}/sales/${deal.saleId}/deal` : "#"}>
              {/* Isolated: a "2020 Toyota Camry" beside Arabic UI text is a
                  mixed run, and bidi reordering will scramble the year into the
                  neighbouring Arabic without this. */}
              <bdi className="truncate">
                {/* The position is a FALLBACK label, never a decoration beside
                    a real one. Unnamed rows are the case where the car is not
                    among the props, and without the number every one of them
                    read "Open Deal" — three identical buttons the operator has
                    to open one by one, which is exactly what naming the car
                    exists to avoid. */}
                {deal.label ?? `${t("OpenDeal") ?? "Open Deal"} ${index + 1}`}
              </bdi>
              <BadgeCheck className="w-4 h-4 ms-2 shrink-0" />
            </Link>
          </Button>
        ))}
      </div>
    </div>
  );
}
