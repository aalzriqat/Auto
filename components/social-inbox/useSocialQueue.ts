import { useState } from "react";

import { usePaginatedQuery, useQuery, useAction } from "convex/react";
import { api } from "@/convex/_generated/api";
import { useOrg } from "@/components/providers/OrgProvider";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { usePermissions } from "@/hooks/use-permissions";
import { PERMISSIONS } from "@/convex/utils/permissions";
import { toast } from "@/components/ui/sonner";
import { Id } from "@/convex/_generated/dataModel";
import type { ConversationKey } from "@/components/leads/SocialConversationDialog";
export type ConversationRow = {
  customerId: Id<"customers">;
  leadId: Id<"leads"> | null;
  platform: "instagram" | "facebook";
  conversationKind: "comment" | "dm";
  conversationPostId: string | null;
  senderDisplayName: string;
  latestText: string | undefined;
  latestCreationTime: number;
  latestSenderHandle: string | null;
  vehicleSummary: string | null;
  vehicleCount: number;
  eventCount: number;
  needsReply: boolean;
  leadStage: string | null;
};

function rowToConversationKey(row: ConversationRow): ConversationKey {
  return {
    customerId: row.customerId,
    platform: row.platform,
    conversationKind: row.conversationKind,
    conversationPostId: row.conversationPostId,
  };
}

export function useSocialQueue() {
  const { activeOrgId } = useOrg();
  const { t, locale } = useLanguage();
  const { hasPermission } = usePermissions();
  const canCreateLead = hasPermission(PERMISSIONS.CREATE_LEADS);
  const [linkVehicle, setLinkVehicle] = useState(false);
  const isManager = hasPermission(PERMISSIONS.APPROVE_REQUESTS);

  // Filters
  const [filterPlatform, setFilterPlatform] = useState<
    "instagram" | "facebook" | undefined
  >(undefined);
  const [filterKind, setFilterKind] = useState<"comment" | "dm" | undefined>(
    undefined,
  );
  const [filterHasVehicle, setFilterHasVehicle] = useState<boolean | undefined>(
    undefined,
  );
  const [filterNeedsReply, setFilterNeedsReply] = useState<boolean | undefined>(
    undefined,
  );

  const {
    results: conversations,
    status,
    loadMore,
  } = usePaginatedQuery(
    api.socialInbox.listConversations,
    activeOrgId
      ? {
          orgId: activeOrgId,
          platform: filterPlatform,
          kind: filterKind,
          hasVehicle: filterHasVehicle,
          needsReply: filterNeedsReply,
        }
      : "skip",
    { initialNumItems: 25 },
  );

  const stats = useQuery(
    api.socialInbox.platformStats,
    activeOrgId ? { orgId: activeOrgId } : "skip",
  );

  const [activeConversation, setActiveConversation] =
    useState<ConversationRow | null>(null);
  // Which maintenance job is in flight, so the trigger can name it while it
  // runs instead of showing an unlabelled spinner.
  const [resyncing, setResyncing] = useState<"names" | "vehicles" | null>(null);
  const resyncContactNamesAction = useAction(
    api.socialInboxBackfill.resyncContactNames,
  );
  const resyncEventsAction = useAction(api.socialInboxBackfill.resyncEvents);

  const handleResyncNames = async () => {
    if (!activeOrgId || !isManager || resyncing) return;
    setResyncing("names");
    try {
      // This button is intentionally name-only. Vehicle matching, assignment,
      // and suggestion backfills must never run as a side effect of repairing
      // a social contact's display name.
      const nameResyncSummary = await resyncContactNamesAction({
        orgId: activeOrgId,
      });
      const updatedContactCount =
        nameResyncSummary.resolved + nameResyncSummary.surnamesRepaired;
      if (nameResyncSummary.attemptedButUnresolved > 0) {
        toast.warning(
          t("ResyncNamesPartialFailure").replace(
            "{count}",
            String(nameResyncSummary.attemptedButUnresolved),
          ),
        );
      } else if (nameResyncSummary.remaining > 0) {
        toast.warning(
          t("ResyncNamesRemaining").replace(
            "{count}",
            String(nameResyncSummary.remaining),
          ),
        );
      } else {
        toast.success(
          t("ResyncNamesSuccess").replace(
            "{count}",
            String(updatedContactCount),
          ),
        );
      }
    } catch {
      toast.error(t("ResyncFailed") || "Resync failed");
    } finally {
      setResyncing(null);
    }
  };

  // Kept as a separate, explicitly chosen action. Folding it back into the
  // name repair is what caused vehicle links and suggestions to change as a
  // side effect of fixing a contact's name.
  const handleResyncVehicleLinks = async () => {
    if (!activeOrgId || !isManager || resyncing) return;
    setResyncing("vehicles");
    try {
      const summary = await resyncEventsAction({ orgId: activeOrgId });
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
    } catch {
      toast.error(t("ResyncFailed") || "Resync failed");
    } finally {
      setResyncing(null);
    }
  };

  const hasActiveFilters =
    filterPlatform !== undefined ||
    filterKind !== undefined ||
    filterHasVehicle !== undefined ||
    filterNeedsReply !== undefined;

  const [search, setSearch] = useState("");
  const [oldest, setOldest] = useState(true);
  const term = search.trim().toLowerCase();
  const rows = (conversations ?? []).filter(
    (row) =>
      !term ||
      [
        row.senderDisplayName,
        row.latestText,
        row.vehicleSummary,
        row.latestSenderHandle,
      ].some((value) => value?.toLowerCase().includes(term)),
  );
  const waiting = rows
    .filter((row) => row.needsReply)
    .sort((x, y) =>
      oldest
        ? x.latestCreationTime - y.latestCreationTime
        : y.latestCreationTime - x.latestCreationTime,
    );
  const replied = rows.filter((row) => !row.needsReply);
  function reset() {
    setFilterPlatform(undefined);
    setFilterHasVehicle(undefined);
    setFilterKind(undefined);
    setFilterNeedsReply(undefined);
    setSearch("");
  }
  return {
    t,
    locale,
    activeOrgId,
    stats,
    isManager,
    resyncing,
    handleResyncNames,
    handleResyncVehicleLinks,
    search,
    setSearch,
    oldest,
    setOldest,
    waiting,
    replied,
    rows,
    reset,
    status,
    loadMore,
    hasActiveFilters,
    filterKind,
    setFilterKind,
    filterPlatform,
    setFilterPlatform,
    filterHasVehicle,
    setFilterHasVehicle,
    filterNeedsReply,
    setFilterNeedsReply,
    activeConversation,
    canCreateLead,
    linkVehicle,
    setActiveConversation(row: ConversationRow | null, link = false) {
      setLinkVehicle(link);
      setActiveConversation(row);
    },
    conversationKey: activeConversation
      ? rowToConversationKey(activeConversation)
      : null,
  };
}
export type SocialQueue = ReturnType<typeof useSocialQueue>;
