import {leadSource} from "./leadDisplay";
import { useStageChange } from "./useStageChange";
import { useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery, useMutation, usePaginatedQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { useOrg } from "@/components/providers/OrgProvider";
import { Id } from "@/convex/_generated/dataModel";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { toast } from "@/components/ui/sonner";
import { downloadElementAsPdf } from "@/lib/htmlToPdf";
import { useOrgSettings } from "@/hooks/useOrgSettings";
import { useTableControls } from "@/hooks/useTableControls";
import { useHighlightRow } from "@/hooks/useHighlightRow";
import { useStoredViewPreference } from "@/hooks/useStoredViewPreference";
import { usePermissions } from "@/hooks/use-permissions";
import { PERMISSIONS } from "@/convex/utils/permissions";
import { LEAD_STAGES } from "@/convex/constants";
import { getCodedErrorMessage } from "@/lib/errors";
import { interpolate } from "@/lib/i18n/interpolate";
import { translateLeadStage } from "@/lib/i18n/statusLabels";
import { NEXT_ACTION_TRANSLATION_KEYS, type LeadStage } from "./LeadStage";
const LEAD_VIEW_OPTIONS = ["table", "kanban"] as const;
type LeadView = (typeof LEAD_VIEW_OPTIONS)[number];
export type Scope = "all" | "active" | "new" | "quiet" | "closing" | "won";
export function useLeadQueue() {
  const { activeOrgId } = useOrg();
  const { t, locale } = useLanguage();
  const router = useRouter();
  const searchParams = useSearchParams();
  const prefillCustomerId = searchParams.get("customerId");
  const { hasPermission } = usePermissions();
  const canCreateLeads = hasPermission(PERMISSIONS.CREATE_LEADS);
  const canEditLeads = hasPermission(PERMISSIONS.EDIT_LEADS);
  const canDeleteLeads = hasPermission(PERMISSIONS.DELETE_LEADS);
  const canViewUsers = hasPermission(PERMISSIONS.VIEW_USERS);
  const {
    results: leads,
    status: leadsStatus,
    loadMore: loadMoreLeads,
  } = usePaginatedQuery(
    api.leads.list,
    activeOrgId ? { orgId: activeOrgId } : "skip",
    { initialNumItems: 25 },
  );
  const removeLead = useMutation(api.leads.softDelete);
  const updateLead = useMutation(api.leads.update);
  const { results: memberships } = usePaginatedQuery(
    api.memberships.list,
    activeOrgId && canViewUsers ? { orgId: activeOrgId } : "skip",
    { initialNumItems: 100 },
  );
  const orgSettings = useOrgSettings();
  const logoUrl = useQuery(
    api.orgSettings.getLogoUrl,
    activeOrgId ? { orgId: activeOrgId } : "skip",
  );

  const [isLeadDialogOpen, setIsLeadDialogOpen] = useState(
    Boolean(prefillCustomerId),
  );
  type LeadListItem = NonNullable<typeof leads>[number];
  const [editingLead, setEditingLead] = useState<LeadListItem | null>(null);
  const [leadToDelete, setLeadToDelete] = useState<LeadListItem | null>(null);
  const [printingLead, setPrintingLead] = useState<LeadListItem | null>(null);
  const [view, setView] = useStoredViewPreference<LeadView>(
    `autoflow:${activeOrgId ?? "default"}:lead-view`,
    "table",
    LEAD_VIEW_OPTIONS,
  );
  const [stageFilter, setStageFilter] = useState<"ALL" | LeadStage>("ALL");
  const [sourceFilter, setSourceFilter] = useState("ALL");
  const [selecting, setSelecting] = useState(false);
  const [selection, setSelectedLeadIds] = useState<Set<Id<"leads">>>(new Set());
  const [isBulkUpdating, setIsBulkUpdating] = useState(false);
  const [defaultCustomerId, setDefaultCustomerId] =
    useState<Id<"customers"> | null>(
      () => prefillCustomerId as Id<"customers"> | null,
    );
  const [conversationCustomerId, setConversationCustomerId] =
    useState<Id<"customers"> | null>(null);

  const {
    search: searchQuery,
    setSearch: setSearchQuery,
    sortKey,
    sortDir,
    toggleSort,
    setSort,
    rows: searchedLeads,
  } = useTableControls({
    data: leads,
    searchFields: (l) => [
      l.customerName,
      l.phone,
      l.email,
      l.vehicleSummary,
      l.assignedUserName,
      l.source,
      leadSource(l.source,locale),
    ],
    sortAccessors: {
      customer: (l) => (l.customerName ?? "").toLowerCase(),
      stage: (l) => l.stage,
      owner: (l) => l.assignedUserName ?? "",
      createdAt: (l) => l._creationTime,
      updatedAt: (l) => l.updatedAt ?? l._creationTime,
    },
    pagination: { status: leadsStatus, loadMore: loadMoreLeads, batchSize: 25 },
  });

  const sourceOptions = useMemo(
    () =>
      Array.from(
        new Set((leads ?? []).map((lead) => lead.source).filter(Boolean)),
      ).sort((first, second) => first.localeCompare(second)),
    [leads],
  );
  // eslint-disable-next-line react-hooks/purity -- Keep every age indicator consistent within this render.
  const currentTime = Date.now();
  const getLeadAgeDays = (lead: LeadListItem) =>
    Math.max(
      0,
      Math.floor((currentTime - lead._creationTime) / (24 * 60 * 60 * 1000)),
    );

  const getDaysSinceActivity = (lead: LeadListItem) =>
    Math.max(
      0,
      Math.floor(
        (currentTime - (lead.updatedAt ?? lead._creationTime)) /
          (24 * 60 * 60 * 1000),
      ),
    );

  const isStaleLead = (lead: LeadListItem) =>
    lead.stage !== "WON" &&
    lead.stage !== "LOST" &&
    getDaysSinceActivity(lead) >= 7;

  const [scope, setScope] = useState<Scope>("all");
  const [owner, setOwner] = useState("ALL");
  const active = (lead: LeadListItem) =>
    lead.stage !== "WON" && lead.stage !== "LOST";
  const closing = (lead: LeadListItem) =>
    lead.stage === "NEGOTIATION" || lead.stage === "RESERVED";
  const matching = (searchedLeads ?? []).filter(
    (lead) =>
      (sourceFilter === "ALL" || sourceFilter === lead.source) &&
      (owner === "ALL" ||
        !canViewUsers ||
        owner === (lead.assignedUserId ?? "none")),
  );
  const filteredLeads = matching.filter(
    (lead) =>
      (stageFilter === "ALL" || stageFilter === lead.stage) &&
      (scope === "all" ||
        (scope === "active" && active(lead)) ||
        (scope === "new" && lead.stage === "NEW") ||
        (scope === "quiet" && isStaleLead(lead)) ||
        (scope === "closing" && closing(lead)) ||
        (scope === "won" && lead.stage === "WON")),
  );
  // A filter or role change must never leave hidden rows actionable.
  const selectedLeads = filteredLeads.filter((lead) => selection.has(lead._id));
  const selectedLeadIds = new Set(selectedLeads.map((lead) => lead._id));
  if (selection.size !== selectedLeadIds.size)
    setSelectedLeadIds(selectedLeadIds);
  const toggleSelecting = () => {
    setSelectedLeadIds(new Set());
    setSelecting(!selecting);
  };
  const allFilteredSelected =
    !!filteredLeads?.length &&
    filteredLeads.every((lead) => selectedLeadIds.has(lead._id));

  useEffect(() => {
    if (!prefillCustomerId || !activeOrgId) return;
    router.replace(`/${activeOrgId}/leads`, { scroll: false });
  }, [activeOrgId, prefillCustomerId, router]);

  const highlightedLeadId = useHighlightRow({
    // Fed the *rendered* rows: a row hidden by the active search or filter has
    // no element to scroll to, and the hook must not report it as found.
    rows: filteredLeads,
    getId: (l) => l._id,
    pagination: { status: leadsStatus, loadMore: loadMoreLeads, batchSize: 25 },
  });

  const handleEdit = (lead: LeadListItem) => {
    if (!canEditLeads) return;
    setEditingLead(lead);
    setDefaultCustomerId(null);
    setIsLeadDialogOpen(true);
  };

  const openLeadWorkspace = (leadId: Id<"leads">) => {
    router.push(`/${activeOrgId}/leads/${leadId}`);
  };

  const handleAddNew = () => {
    if (!canCreateLeads) return;
    setEditingLead(null);
    setDefaultCustomerId(null);
    setIsLeadDialogOpen(true);
  };

  const handleDelete = async () => {
    if (!canDeleteLeads || !activeOrgId || !leadToDelete) return;
    try {
      await removeLead({ orgId: activeOrgId, leadId: leadToDelete._id });
      toast.success(t("LeadRemovedSuccess") || "Lead deleted successfully");
      setLeadToDelete(null);
    } catch (error) {
      toast.error(getCodedErrorMessage(error, t) ?? t("LeadSaveError"));
    }
  };

  const handleDownloadLeadQuote = async (lead: LeadListItem) => {
    try {
      setPrintingLead(lead);
      // Wait for the (now-mounted) print template to actually paint before capturing it.
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
      const saved = await downloadElementAsPdf(
        "lead-quote-pdf-content",
        `Quote_${lead.customerName}.pdf`,
      );
      if (saved) {
        toast.success(t("QuoteGenerated") || "Quote generated");
      } else {
        toast.error(t("FailedGenerateQuote") || "Failed to generate Quote");
      }
    } catch {
      toast.error(t("FailedGenerateQuote"));
    } finally {
      setPrintingLead(null);
    }
  };

  const updateLeadStage = useStageChange();

  const toggleLeadSelection = (leadId: Id<"leads">) => {
    setSelectedLeadIds((currentIds) => {
      const nextIds = new Set(currentIds);
      if (nextIds.has(leadId)) nextIds.delete(leadId);
      else nextIds.add(leadId);
      return nextIds;
    });
  };

  const toggleAllFilteredLeads = () => {
    setSelectedLeadIds((currentIds) => {
      const nextIds = new Set(currentIds);
      if (allFilteredSelected)
        filteredLeads?.forEach((lead) => nextIds.delete(lead._id));
      else filteredLeads?.forEach((lead) => nextIds.add(lead._id));
      return nextIds;
    });
  };

  const runBulkLeadUpdate = async (
    updates: Array<Promise<unknown>>,
    successMessage: string,
  ) => {
    setIsBulkUpdating(true);
    const settledUpdates = await Promise.allSettled(updates);
    const failureCount = settledUpdates.filter(
      (update) => update.status === "rejected",
    ).length;
    if (failureCount > 0) {
      toast.error(
        interpolate(
          t(
            failureCount === 1
              ? "LeadBulkUpdateFailedOne"
              : "LeadBulkUpdateFailedMany",
          ),
          { count: failureCount },
        ),
      );
    } else {
      toast.success(successMessage);
      setSelectedLeadIds(new Set());
    }
    setIsBulkUpdating(false);
  };

  const handleBulkStageChange = (stage: LeadStage) => {
    if (!activeOrgId || !canEditLeads) return;
    void runBulkLeadUpdate(
      selectedLeads.map((lead) =>
        updateLead({ orgId: activeOrgId, leadId: lead._id, stage }),
      ),
      t("LeadStagesUpdated"),
    );
  };

  const handleBulkAssignment = (assignedUserId: Id<"users">) => {
    if (!canViewUsers) return;
    if (!activeOrgId || !canEditLeads) return;
    void runBulkLeadUpdate(
      selectedLeads.map((lead) =>
        updateLead({ orgId: activeOrgId, leadId: lead._id, assignedUserId }),
      ),
      t("LeadsAssigned"),
    );
  };

  const leadsByStage = LEAD_STAGES.reduce(
    (acc, stage) => {
      acc[stage] = filteredLeads?.filter((lead) => lead.stage === stage) || [];
      return acc;
    },
    {} as Record<LeadStage, LeadListItem[]>,
  );

  const translateStage = (stage: LeadStage) => translateLeadStage(stage, t);
  const nextAction = (stage: LeadStage) =>
    t(NEXT_ACTION_TRANSLATION_KEYS[stage]);

  const priority = (lead: LeadListItem) =>
    isStaleLead(lead)
      ? "LeadRevisit"
      : lead.stage === "NEW"
        ? "LeadContact"
        : active(lead)
          ? "LeadMoving"
          : "LeadOutcomes";
  const groups = sortKey
    ? [{ label: "", rows: filteredLeads }]
    : ["LeadContact", "LeadRevisit", "LeadMoving", "LeadOutcomes"].map(
        (label) => ({
          label,
          rows: filteredLeads.filter((l) => priority(l) === label),
        }),
      );
  const counts = {
    all: matching.length,
    active: matching.filter(active).length,
    new: matching.filter((l) => l.stage === "NEW").length,
    quiet: matching.filter(isStaleLead).length,
    closing: matching.filter(closing).length,
    won: matching.filter((l) => l.stage === "WON").length,
  };
  const owners = [
    ...new Map(
      leads
        .filter((l) => l.assignedUserId)
        .map((l) => [l.assignedUserId!, l.assignedUserName || t("Unknown")]),
    ).entries(),
  ];
  return {
    t,
    locale,
    canCreateLeads,
    canDeleteLeads,
    canEditLeads,
    canViewUsers,
    leadsStatus,
    loadMoreLeads,
    memberships,
    orgSettings,
    logoUrl,
    isLeadDialogOpen,
    setIsLeadDialogOpen,
    editingLead,
    leadToDelete,
    setLeadToDelete,
    printingLead,
    view,
    setView,
    stageFilter,
    setStageFilter,
    sourceFilter,
    setSourceFilter,
    selecting,
    toggleSelecting,
    selectedLeadIds,
    setSelectedLeadIds,
    isBulkUpdating,
    defaultCustomerId,
    conversationCustomerId,
    setConversationCustomerId,
    searchQuery,
    setSearchQuery,
    sortKey,
    sortDir,
    toggleSort,
    setSort,
    sourceOptions,
    filteredLeads,
    allFilteredSelected,
    highlightedLeadId,
    handleEdit,
    openLeadWorkspace,
    handleAddNew,
    handleDelete,
    handleDownloadLeadQuote,
    getLeadAgeDays,
    getDaysSinceActivity,
    isStaleLead,
    updateLeadStage,
    toggleLeadSelection,
    toggleAllFilteredLeads,
    handleBulkStageChange,
    handleBulkAssignment,
    leadsByStage,
    translateStage,
    nextAction,
    scope,
    setScope,
    owner,
    setOwner,
    counts,
    owners,
    groups,
    loading: !activeOrgId || leadsStatus === "LoadingFirstPage",
  };
}
export type LeadQueue = ReturnType<typeof useLeadQueue>;
export type Lead = LeadQueue["filteredLeads"][number];
