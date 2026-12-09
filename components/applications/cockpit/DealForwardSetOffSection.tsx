"use client";

import { useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { toast } from "@/components/ui/sonner";
import { useCommandIdentity } from "@/hooks/useCommandIdentity";
import { getLocalizedErrorMessage, isConvexError } from "@/lib/errors";
import { renderMoment } from "./dealCockpitDate";
import { DealForwardSetOffPanel } from "./DealForwardSetOffPanel";
import {
  onBooksSetOff,
  pendingSetOff,
  setOffRequestOffer,
  type SetOffCockpitFacts,
} from "./forwardSetOffFigures";

type Facts = SetOffCockpitFacts & Readonly<{ applicationId?: Id<"financeApplications"> | null }>;

type SectionProps = Readonly<{
  orgId: Id<"organizations">;
  deal: Facts;
  /** Spells a minor amount in the deal's own currency (the cockpit's money formatter). */
  money: (minor: number) => string;
  t: (key: string) => string;
}>;

/**
 * SCRUM-1068: the set-off section of a financed deal. Mounts the doors only when the cockpit serves something to
 * act on or to state, so a deal with nothing to set off renders (and subscribes to) nothing.
 */
export function DealForwardSetOffSection({ orgId, deal, money, t }: SectionProps) {
  const applicationId = deal.applicationId ?? null;
  const offer = setOffRequestOffer(deal);
  const pending = pendingSetOff(deal);
  const onBooks = onBooksSetOff(deal);
  if (applicationId === null || (!offer && !pending && !onBooks)) return null;
  return (
    <WiredSetOff
      orgId={orgId}
      applicationId={applicationId}
      offer={offer}
      pending={pending}
      onBooks={onBooks}
      money={money}
      t={t}
    />
  );
}

function WiredSetOff({
  orgId,
  applicationId,
  offer,
  pending,
  onBooks,
  money,
  t,
}: Readonly<{
  orgId: Id<"organizations">;
  applicationId: Id<"financeApplications">;
  offer: ReturnType<typeof setOffRequestOffer>;
  pending: ReturnType<typeof pendingSetOff>;
  onBooks: ReturnType<typeof onBooksSetOff>;
  money: (minor: number) => string;
  t: (key: string) => string;
}>) {
  const { locale } = useLanguage();
  const commandId = useCommandIdentity();
  const requestSetOff = useMutation(api.financeCompanyForwardSetOff.requestFinanceCompanyForwardSetOff);
  const approveSetOff = useMutation(api.financeCompanyForwardSetOff.approveFinanceCompanyForwardSetOff);
  const cancelSetOff = useMutation(api.financeCompanyForwardSetOff.cancelFinanceCompanyForwardSetOffRequest);

  /** Runs one door; the server's coded refusal is returned translated, success is toasted. */
  async function attempt(action: () => Promise<unknown>, successKey: string): Promise<string | null> {
    try {
      await action();
      toast.success(t(successKey));
      return null;
    } catch (error) {
      return getLocalizedErrorMessage(error, t);
    }
  }

  return (
    <DealForwardSetOffPanel
      offer={offer}
      pending={pending}
      onBooks={onBooks}
      money={money}
      formatMoment={(ms) => renderMoment(ms, "d MMM yyyy, HH:mm", locale)}
      t={t}
      onRequest={async ({ adviceReference, reason }) => {
        if (!offer) return null;
        // One identity per intent: a retry after a lost response is the same request; changed text is a new one.
        const intent = `forward-set-off-request:${applicationId}:${offer.forwardDueMinor}:${adviceReference}:${reason}`;
        const refusal = await attempt(async () => {
          try {
            await requestSetOff({
              orgId,
              applicationId,
              expectedAmountMinor: offer.forwardDueMinor,
              adviceReference,
              reason,
              idempotencyKey: commandId.for(intent),
            });
            commandId.retire(intent);
          } catch (error) {
            // The server answered, so nothing committed under this key; anything else may have.
            if (isConvexError(error)) commandId.retire(intent);
            throw error;
          }
        }, "SetOffRequestedSuccess");
        return refusal;
      }}
      onApprove={async () => {
        if (!pending) return null;
        // The amount the approver reviewed; the server re-derives it and refuses a difference.
        return attempt(
          () => approveSetOff({ orgId, requestId: pending.request.requestId, expectedAmountMinor: pending.request.amountMinor }),
          "SetOffApprovedSuccess",
        );
      }}
      onCancel={async () => {
        if (!pending) return null;
        return attempt(() => cancelSetOff({ orgId, requestId: pending.request.requestId }), "SetOffCancelledSuccess");
      }}
    />
  );
}
