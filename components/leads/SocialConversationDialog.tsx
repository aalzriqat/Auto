"use client";

import Link from "next/link";
import {ReplyDestination} from "./ReplyDestination";
import {leadSource} from "./leadDisplay";
import {leadDate} from "./leadDates";
import { useState, useEffect, useRef } from "react";
import { useQuery, useAction, useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import { Doc, Id } from "@/convex/_generated/dataModel";
import { useOrg } from "@/components/providers/OrgProvider";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { usePermissions } from "@/hooks/use-permissions";
import { PERMISSIONS } from "@/convex/utils/permissions";
import { toast } from "@/components/ui/sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Send, Loader2, MessageCircle, Car, ExternalLink, RefreshCw } from "lucide-react";
import { getCodedErrorMessage } from "@/lib/errors";
import { SocialDmReplyBar } from "./SocialDmReplyBar";

/** Identifies a specific conversation thread in the Social Inbox. */
export type ConversationKey = {
  customerId: Id<"customers">;
  platform: "instagram" | "facebook";
  conversationKind: "comment" | "dm";
  conversationPostId: string | null;
};

type VehicleSuggestion = {
  source: "message" | "post";
  detectedDetails: string[];
  missingDetails: string[];
  candidates: Array<{
    vehicleId: Id<"vehicles">;
    summary: string;
    status?: string;
  }>;
};

interface SocialConversationDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Social Inbox path: opens only the events for this specific thread
   * (platform × customer × post for comments; platform × customer for DMs).
   */
  conversationKey?: ConversationKey | null;
  recipient?: string;
  leadHref?: string;
  creatingLead?: boolean;
  linkVehicle?: boolean;
  /**
   * Leads page path: opens all events for this customer across all platforms
   * and threads. Ignored when conversationKey is provided.
   */
  customerId?: Id<"customers"> | null;
}

function buildPostUrl(
  platform: "instagram" | "facebook",
  kind: "comment" | "dm",
  postId: string | undefined | null,
  senderHandle: string | undefined | null
): string | null {
  if (kind === "dm") {
    return platform === "facebook"
      ? "https://www.facebook.com/messages/"
      : "https://www.instagram.com/direct/inbox/";
  }
  if (platform === "facebook" && postId) {
    return `https://www.facebook.com/${postId}`;
  }
  if (platform === "instagram" && senderHandle) {
    return `https://www.instagram.com/${senderHandle}/`;
  }
  return null;
}

export function SocialConversationDialog({
  open,
  onOpenChange,
  conversationKey,
  recipient, leadHref, creatingLead, linkVehicle,
  customerId,
}: SocialConversationDialogProps) {
  const { activeOrgId } = useOrg();
  const { t, locale } = useLanguage();
  const { hasPermission } = usePermissions();
  const isManager = hasPermission(PERMISSIONS.APPROVE_REQUESTS);

  const ck = conversationKey ?? null;
  const effectiveCustomerId = ck?.customerId ?? customerId ?? null;

  // Social Inbox mode: fetch only this conversation's events
  const conversationEvents = useQuery(
    api.socialInbox.listEventsForConversation,
    ck && activeOrgId
      ? {
          orgId: activeOrgId,
          customerId: ck.customerId,
          platform: ck.platform,
          conversationKind: ck.conversationKind,
          ...(ck.conversationPostId != null ? { conversationPostId: ck.conversationPostId } : {}),
        }
      : "skip"
  );

  // Leads page mode: fetch all events for this customer
  const customerEvents = useQuery(
    api.socialInbox.listEventsForCustomer,
    !ck && activeOrgId && effectiveCustomerId
      ? { orgId: activeOrgId, customerId: effectiveCustomerId }
      : "skip"
  );

  const events = ck ? conversationEvents : customerEvents;

  const vehicles = useQuery(
    api.vehicles.listAll,
    activeOrgId && isManager ? { orgId: activeOrgId } : "skip"
  );

  // Full Messenger thread — only fetched for Facebook DM conversations.
  const isFbDm = ck?.platform === "facebook" && ck?.conversationKind === "dm";

  const fbMessages = useQuery(
    api.facebookEngagement.listFbMessages,
    isFbDm && activeOrgId && effectiveCustomerId
      ? { orgId: activeOrgId, customerId: effectiveCustomerId }
      : "skip"
  );

  const fetchFbHistory = useAction(api.facebookEngagement.fetchFbConversationHistory);
  const [syncing, setSyncing] = useState(false);
  const autoSyncedRef = useRef(false);

  // Auto-trigger history sync the first time the dialog opens with no messages.
  useEffect(() => {
    if (!isFbDm || !activeOrgId || !effectiveCustomerId) return;
    if (fbMessages === undefined) return; // still loading
    if (fbMessages.length > 0 || autoSyncedRef.current) return;
    autoSyncedRef.current = true;
    setSyncing(true);
    fetchFbHistory({ orgId: activeOrgId, customerId: effectiveCustomerId })
      .catch(() => {})
      .finally(() => setSyncing(false));
  }, [isFbDm, fbMessages, activeOrgId, effectiveCustomerId, fetchFbHistory]);

  // Reset auto-sync flag when dialog closes so re-open re-syncs if still empty.
  useEffect(() => {
    if (!open) autoSyncedRef.current = false;
  }, [open]);

  const replyToInstagramComment = useAction(api.instagramEngagement.replyToInstagramComment);
  const replyToFacebookComment = useAction(api.facebookEngagement.replyToFacebookComment);
  const setConversationVehicle = useMutation(api.socialInbox.setConversationVehicle);

  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [busyEventId, setBusyEventId] = useState<string | null>(null);
  const [linkingVehicle, setLinkingVehicle] = useState(false);

  const handleReply = async (event: { _id: string; platform: "instagram" | "facebook" }) => {
    if (!activeOrgId) return;
    const message = (replyDrafts[event._id] ?? "").trim();
    if (!message) return;
    setBusyEventId(event._id);
    try {
      if (event.platform === "facebook") {
        await replyToFacebookComment({
          orgId: activeOrgId,
          facebookEventId: event._id as Id<"facebookEvents">,
          message,
        });
      } else {
        await replyToInstagramComment({
          orgId: activeOrgId,
          instagramEventId: event._id as Id<"instagramEvents">,
          message,
        });
      }
      setReplyDrafts((prev) => ({ ...prev, [event._id]: "" }));
      toast.success(t("ReplySentSuccess"));
    } catch (error) {
      toast.error(getCodedErrorMessage(error,t)??t("LeadSaveError"));
    } finally {
      setBusyEventId(null);
    }
  };

  const dmEvent = events?.find((e) => e.kind === "dm");

  const handleLinkVehicle = async (vehicleId: string) => {
    if (!activeOrgId || !effectiveCustomerId) return;
    setLinkingVehicle(true);
    try {
      await setConversationVehicle({
        orgId: activeOrgId,
        customerId: effectiveCustomerId,
        vehicleId: vehicleId as Id<"vehicles">,
        // Scope to this conversation when in Social Inbox mode
        ...(ck
          ? {
              platform: ck.platform,
              conversationKind: ck.conversationKind,
              ...(ck.conversationPostId != null ? { conversationPostId: ck.conversationPostId } : {}),
            }
          : {}),
      });
      toast.success(t("VehicleLinked"));
    } catch (error) {
      toast.error(getCodedErrorMessage(error,t)??t("LeadSaveError"));
    } finally {
      setLinkingVehicle(false);
    }
  };

  const handleSyncHistory = async () => {
    if (!activeOrgId || !effectiveCustomerId) return;
    setSyncing(true);
    try {
      const result = await fetchFbHistory({ orgId: activeOrgId, customerId: effectiveCustomerId });
      toast.success(t("LeadSyncCount").replace("{count}",String(result.synced)));
    } catch (error) {
      toast.error(getCodedErrorMessage(error,t)??t("LeadSaveError"));
    } finally {
      setSyncing(false);
    }
  };

  const hasDmEvent = isFbDm
    ? Boolean(fbMessages && fbMessages.length > 0)
    : Boolean(dmEvent);
  const conversationVehicleId = events?.find((e) => e.vehicleId)?.vehicleId;
  const external = ck && buildPostUrl(ck.platform, ck.conversationKind,
    ck.conversationPostId, events?.find(e => e.senderHandle)?.senderHandle);
  const anyUnlinked = events?.some((e) => !e.vehicleId);
  const vehicleSuggestions = (events ?? [])
    .map((event) => event.vehicleSuggestion as VehicleSuggestion | null | undefined)
    .filter((suggestion): suggestion is VehicleSuggestion => Boolean(suggestion));
  const vehicleSuggestion =
    vehicleSuggestions.find((suggestion) => suggestion.source === "post") ?? vehicleSuggestions[0] ?? null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl rounded-2xl bg-card flex flex-col h-[88dvh] p-0 gap-0 overflow-hidden">
        {/* ── Fixed header ── */}
        <DialogHeader className="px-4 pe-12 pt-4 pb-2 border-b shrink-0">
          <DialogTitle className="flex items-center gap-2">
            <MessageCircle className="h-4 w-4" />
            <span className="min-w-0 text-start">
              <bdi className="block truncate">{recipient || t("Conversation")}</bdi>
              {ck && (
                <span className="mt-1 block text-xs font-medium text-muted-foreground">
                  {leadSource(ck.platform === "instagram" ? "Instagram" : "Facebook", locale)}
                  {" · "}{t(ck.conversationKind === "dm" ? "LeadSendAs" : "InboxPublic")}
                </span>
              )}
            </span>
          </DialogTitle>
          {ck && <div className="flex items-center flex-wrap gap-x-4 text-xs">
          {external && ck.conversationKind === "dm" && <a className="inline-flex min-h-7 items-center gap-1 text-muted-foreground hover:underline" href={external} target="_blank" rel="noopener noreferrer">
            {t("OpenInbox")} <ExternalLink className="size-3"/>
          </a>}
          {leadHref && (
            <Link href={leadHref} className="inline-flex min-h-7 items-center gap-1 self-start text-xs font-semibold text-indigo-700 hover:underline dark:text-indigo-300">
              {t(creatingLead ? "ChatCreateLead" : "InboxLead")} <ExternalLink className="size-3"/>
            </Link>
          )}
          </div>}
        </DialogHeader>

        {/* Manager-only: vehicle linker */}
        {isManager && anyUnlinked && vehicles && (
          <div className="px-4 py-2 bg-muted/40 border-b shrink-0 max-h-[28dvh] overflow-y-auto">
            <div className="flex items-center gap-2">
              <Car className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
              <span className="text-xs text-muted-foreground flex-1">
                {conversationVehicleId
                  ? t("VehicleAutoLinked")
                  : t("LinkVehiclePrompt")}
              </span>
              <Select defaultOpen={linkVehicle} dir={locale==="ar"?"rtl":"ltr"} onValueChange={handleLinkVehicle} disabled={linkingVehicle} value={conversationVehicleId ?? ""}>
                <SelectTrigger aria-label={t("SelectVehicle")} className="h-10 rounded-xl text-xs w-44 shrink-0">
                  <SelectValue placeholder={t("SelectVehicle")} />
                </SelectTrigger>
                <SelectContent>
                  {vehicles.map((v: Doc<"vehicles">) => (
                    <SelectItem key={v._id} value={v._id}>
                      <bdi>{v.year} {v.make} {v.model}</bdi>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {linkingVehicle && <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />}
            </div>

            {!conversationVehicleId && vehicleSuggestion && (
              <div className="mt-2 ms-5 rounded-md border bg-background/80 px-2.5 py-2">
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                  <span className="font-medium text-foreground">
                    {vehicleSuggestion.source === "post"
                      ? t("VehicleSuggestionFromPost")
                      : t("VehicleSuggestionFromMessage")}
                  </span>
                  {vehicleSuggestion.detectedDetails.length > 0 && (
                    <span>
                      {t("VehicleSuggestionDetected")}: {vehicleSuggestion.detectedDetails.join(", ")}
                    </span>
                  )}
                  {vehicleSuggestion.missingDetails.length > 0 && (
                    <span>
                      {t("VehicleSuggestionMissing")}: {vehicleSuggestion.missingDetails.join(", ")}
                    </span>
                  )}
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {vehicleSuggestion.candidates.map((candidate) => (
                    <Button
                      key={candidate.vehicleId}
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 px-2 text-[11px]"
                      disabled={linkingVehicle}
                      onClick={() => handleLinkVehicle(candidate.vehicleId)}
                    >
                      <Car className="h-3 w-3 me-1" />
                      {candidate.summary}
                      {candidate.status && (
                        <span className="ms-1 text-xs text-muted-foreground">{candidate.status}</span>
                      )}
                    </Button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* ── Scrollable message area ── */}
        <div className="flex-1 overflow-y-auto min-h-0 px-4 py-3">
          {/* ── Facebook DM: full Messenger-style thread ── */}
          {isFbDm ? (
            <>
              <div className="flex items-center justify-between">
                <span className="text-xs text-muted-foreground">
                  {fbMessages === undefined || syncing
                    ? t("Loading")
                    : t("LeadMessageCount").replace("{count}",String(fbMessages.length))}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 gap-1 text-xs px-2"
                  onClick={handleSyncHistory}
                  disabled={syncing}
                >
                  {syncing
                    ? <Loader2 className="h-3 w-3 animate-spin" />
                    : <RefreshCw className="h-3 w-3" />}
                  {syncing ? t("Loading") : t("ChatInboxSync")}
                </Button>
              </div>

              {fbMessages !== undefined && fbMessages.length === 0 && !syncing && (
                <p className="text-sm text-muted-foreground">{t("NoConversation")}</p>
              )}

              {fbMessages?.map((msg: Doc<"facebookMessages">, index) => (
                <div
                  key={msg._id}
                  className={`flex ${fbMessages[index - 1]?.direction === msg.direction ? "mt-1" : "mt-3"} ${msg.direction === "out" ? "justify-end" : "justify-start"}`}
                >
                  <div
                    className={`max-w-[80%] rounded-2xl px-3 py-2 space-y-0.5 ${
                      msg.direction === "out"
                        ? "bg-indigo-600 text-white rounded-ee-sm"
                        : "bg-muted rounded-es-sm"
                    }`}
                  >
                    {msg.text && <p dir="auto" className="text-sm break-words whitespace-pre-wrap">{msg.text}</p>}
                    <p className={`text-xs ${msg.direction === "out" ? "text-indigo-50" : "text-muted-foreground"}`}>
                      {leadDate(msg.timestamp,locale,true)}
                    </p>
                  </div>
                </div>
              ))}
            </>
          ) : (
            /* ── All other conversations: event-based view ── */
            <>
              {events === undefined && (
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> {t("Loading")}
                </div>
              )}
              {events && events.length === 0 && (
                <p className="text-sm text-muted-foreground">{t("NoConversation")}</p>
              )}
              {events?.map((event, index) => {
                const autoReplied = Boolean(event.autoRepliedAt);
                const manualReplied = Boolean(event.manualRepliedAt);
                const showVehicleLabel =
                  event.vehicleSummary && event.vehicleSummary !== events[index - 1]?.vehicleSummary;
                const previous = events[index - 1];
                const grouped = ck && previous && !previous.manualRepliedAt && !previous.autoRepliedAt && !showVehicleLabel;
                const postUrl = buildPostUrl(event.platform, event.kind, event.postId, event.senderHandle);
                return (
                  <div key={event._id} className={grouped ? "space-y-2 mt-1" : "space-y-2 mt-3 first:mt-0"}>
                    {showVehicleLabel && (
                      <div className="flex items-center justify-center gap-1 text-xs text-muted-foreground py-1">
                        <Car className="h-3 w-3" />
                        <bdi>{event.vehicleSummary}</bdi>
                      </div>
                    )}

                    {/* Customer bubble (start-aligned) */}
                    <div className="flex justify-start">
                      <div className="max-w-[90%] bg-muted rounded-2xl rounded-es-sm px-3 py-2 space-y-1">
                        {(!ck || (event.kind === "comment" && postUrl)) && <div className="flex items-center gap-1.5 flex-wrap">
                          {!ck && <>
                          <span className="text-xs font-semibold">{event.senderDisplayName} · {leadSource(event.platform==="instagram"?"Instagram":"Facebook",locale)}</span>
                          <Badge variant="secondary" className="text-xs py-0 px-1.5">
                            {event.kind === "dm" ? t("DM") : t("Comment")}
                          </Badge></> }
                          {postUrl && (
                            <a
                              href={postUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex min-h-6 items-center gap-1 text-xs font-medium text-indigo-700 hover:underline dark:text-indigo-300"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <ExternalLink className="h-2.5 w-2.5" />
                              {t(event.kind === "dm" ? "OpenInbox" : event.platform === "instagram" ? "ChatProfile" : "ViewPost")}
                            </a>
                          )}
                        </div>}
                        <p dir="auto" className="text-sm break-words whitespace-pre-wrap">{event.text}</p>
                        <p className="text-xs text-muted-foreground">
                          {leadDate(event._creationTime,locale,true)}
                        </p>
                      </div>
                    </div>

                    {/* Auto-reply bubble (end-aligned) — a canned reply doesn't */}
                    {/* preclude a real manual follow-up, so this doesn't hide the composer */}
                    {autoReplied && (
                      <div className="flex justify-end">
                        <div className="max-w-[80%] bg-slate-700 text-white rounded-2xl rounded-ee-sm px-3 py-2 space-y-1">
                          <span className="text-xs text-white font-medium">{t("AutoReply")}</span>
                          <p dir="auto" className="text-sm break-words whitespace-pre-wrap">{event.autoReplyText}</p>
                          <p className="text-xs text-indigo-50">
                            {leadDate(event.autoRepliedAt,locale,true)}
                          </p>
                        </div>
                      </div>
                    )}

                    {/* Manual reply bubble (end-aligned) */}
                    {manualReplied && (
                      <div className="flex justify-end">
                        <div className="max-w-[80%] bg-indigo-600 text-white rounded-2xl rounded-ee-sm px-3 py-2 space-y-1">
                          <span className="text-xs text-white font-medium">
                            {event.manualRepliedByName ?? t("You")}
                          </span>
                          <p dir="auto" className="text-sm break-words whitespace-pre-wrap">{event.manualReplyText}</p>
                          <p className="text-xs text-indigo-50">
                            {leadDate(event.manualRepliedAt,locale,true)}
                          </p>
                        </div>
                      </div>
                    )}

                    {/* Inline reply composer — comments only, until a human has replied */}
                    {!manualReplied && event.kind === "comment" && (
                      <div className="flex justify-start">
                        <div className="group/reply w-full flex flex-col items-stretch gap-1.5 rounded-xl border border-amber-500/30 bg-amber-500/5 p-2">
                          {ck && <ReplyDestination platform={event.platform}/>}
                          <input
                            type="text"
                            value={replyDrafts[event._id] ?? ""}
                            onChange={(e) => setReplyDrafts((prev) => ({ ...prev, [event._id]: e.target.value }))}
                            placeholder={t("WriteAReply")}
                            aria-label={t("WriteAReply")} dir={replyDrafts[event._id]?"auto":locale==="ar"?"rtl":"ltr"} className="min-w-0 w-full h-10 text-sm px-3 rounded-xl border bg-background"
                          />
                          <Button
                            variant="outline"
                            size="sm"
                            aria-label={event.senderDisplayName?undefined:t("WriteAReply")} className={ck && !replyDrafts[event._id] ? "hidden group-focus-within/reply:flex min-h-10 h-auto whitespace-normal" : "min-h-10 h-auto whitespace-normal"}
                            disabled={busyEventId === event._id || !(replyDrafts[event._id] ?? "").trim()}
                            onClick={() => handleReply(event)}
                          >
                            <Send className="h-3.5 w-3.5" />{t(ck?"ChatPublic":"LeadPublic")} · {t("LeadSendTo")} <bdi>{event.senderDisplayName || event.senderHandle || t("Customer")}</bdi>
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </>
          )}
        </div>

        {/* ── Fixed send bar ── */}
        {hasDmEvent && activeOrgId && effectiveCustomerId && (
          <div className={ck ? "max-h-[40dvh] overflow-y-auto shrink-0 border-t p-3" : "contents"}>
            <SocialDmReplyBar
              key={`${effectiveCustomerId}:${dmEvent?.platform ?? "none"}`}
              orgId={activeOrgId}
              customerId={effectiveCustomerId}
              compact={Boolean(ck)} inbox={Boolean(ck)}
              recipient={recipient || dmEvent?.senderDisplayName || dmEvent?.senderHandle || undefined}
              platform={dmEvent?.platform ?? null}
              canEditLeads={hasPermission(PERMISSIONS.EDIT_LEADS)}
            />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
