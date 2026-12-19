import { useState } from "react";
import { useAction } from "convex/react";
import { api } from "@/convex/_generated/api";
import { toast } from "@/components/ui/sonner";
import type { Id } from "@/convex/_generated/dataModel";

type Translate = (key: string) => string;
type Job = "names" | "vehicles" | null;
// Manager maintenance for the social inbox. Name repair and vehicle matching
// stay two separate, deliberately chosen actions: folding vehicle matching into
// the name repair changed vehicle links and suggestions as a side effect.
export function useSocialResync(
  orgId: Id<"organizations"> | undefined,
  t: Translate,
) {
  const [resyncing, setResyncing] = useState<Job>(null);
  const resyncContactNamesAction = useAction(
    api.socialInboxBackfill.resyncContactNames,
  );
  const resyncEventsAction = useAction(api.socialInboxBackfill.resyncEvents);
  async function names() {
    if (!orgId || resyncing) return;
    setResyncing("names");
    try {
      const summary = await resyncContactNamesAction({ orgId });
      if (summary.attemptedButUnresolved > 0) {
        toast.warning(
          t("ResyncNamesPartialFailure").replace(
            "{count}",
            String(summary.attemptedButUnresolved),
          ),
        );
      } else if (summary.remaining > 0) {
        toast.warning(
          t("ResyncNamesRemaining").replace("{count}", String(summary.remaining)),
        );
      } else {
        toast.success(
          t("ResyncNamesSuccess").replace(
            "{count}",
            String(summary.resolved + summary.surnamesRepaired),
          ),
        );
      }
    } catch (error) {
      console.error("Social contact name resync failed", error);
      toast.error(t("ResyncFailed") || "Resync failed");
    } finally {
      setResyncing(null);
    }
  }
  async function vehicles() {
    if (!orgId || resyncing) return;
    setResyncing("vehicles");
    try {
      const summary = await resyncEventsAction({ orgId });
      const linked = summary.igVehicles + summary.fbVehicles;
      const suggested = summary.igHints + summary.fbHints;
      const details = [
        linked > 0 ? `${linked} ${t("ResyncLinkedVehicles")}` : null,
        suggested > 0 ? `${suggested} ${t("ResyncSuggestionsFound")}` : null,
      ].filter(Boolean);
      toast.success(
        details.length > 0
          ? `${t("ResyncSuccess")} ${details.join(", ")}.`
          : t("ResyncSuccess"),
      );
    } catch (error) {
      console.error("Social vehicle link resync failed", error);
      toast.error(t("ResyncFailed") || "Resync failed");
    } finally {
      setResyncing(null);
    }
  }
  return { resyncing, names, vehicles };
}