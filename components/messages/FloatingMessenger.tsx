"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { MESSENGER_TRIGGER_ID, useMessenger } from "./MessengerContext";
import { FloatingChatWindow } from "./FloatingChatWindow";
import { TeamDirectory } from "./TeamDirectory";
import { playSound } from "@/lib/messageSounds";
import { cn } from "@/lib/utils";

import { NewConversationDialog } from "./NewConversationDialog";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { InboxBoundary } from "./InboxShared";
import { ChevronUp, ChevronDown, X } from "lucide-react";
import { ChatThread } from "./ChatThread";

interface Props {
  orgId: Id<"organizations">;
}

function MobileChat({
  id,
  userId,
  onClose,
  name,
}: {
  id: Id<"dmConversations">;
  userId: Id<"users">;
  onClose: () => void;
  name: string;
}) {
  const { t } = useLanguage();
  const [compact, setCompact] = useState(false);
  // Keep the draft with this keyed window while its modal and read subscription are closed.
  const draft = useState("");
  const resume = useRef<HTMLButtonElement>(null);
  return (
    <>
      {compact && (
        <div className="mobile-chat-bar fixed bottom-0 end-0 z-50 flex max-w-full items-center gap-2 rounded-t-xl bg-indigo-950 px-3 pb-[env(safe-area-inset-bottom)] text-white shadow-xl">
          <button
            ref={resume}
            type="button"
            onClick={() => setCompact(false)}
            aria-expanded={false}
            className="flex min-h-11 min-w-0 items-center gap-2 text-sm"
          >
            <ChevronUp className="size-4" />
            {t("ChatResume")} · <bdi className="truncate">{name}</bdi>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="p-2"
            aria-label={t("Close")}
          >
            <X className="size-4" />
          </button>
        </div>
      )}
      <Sheet
        open={!compact}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      >
        <SheetContent
          side="bottom"
          closeLabel={t("Close")}
          onCloseAutoFocus={(e) => {
            if (resume.current) {
              e.preventDefault();
              resume.current.focus();
            }
          }}
          className="h-[88dvh] gap-0 p-0 flex flex-col rounded-t-2xl"
        >
          <SheetTitle className="sr-only">{t("InboxTeam")}</SheetTitle>
          <button
            type="button"
            aria-expanded="true"
            className="flex min-h-12 items-center gap-2 self-start px-4 text-sm font-semibold text-indigo-700 dark:text-indigo-200"
            onClick={() => setCompact(true)}
          >
            <ChevronDown className="size-4" />
            {t("ChatCollapse")}
          </button>
          {!compact && (
            <ChatThread
              conversationId={id}
              currentUserId={userId}
              mobileDraft={draft}
            />
          )}
        </SheetContent>
      </Sheet>
    </>
  );
}

function FloatingMessengerInner({ orgId }: Props) {
  const { t } = useLanguage();
  const { isListOpen, closeList, openChats, openChat } = useMessenger();
  const [search, setSearch] = useState("");
  const [dialogMode, setDialogMode] = useState<"dm" | "group" | null>(null);
  const [mobileOpenId, setMobileOpenId] =
    useState<Id<"dmConversations"> | null>(null);
  // Callback-ref state: the panel can mount after the list opens (it waits for
  // getMe), and placement must run when it does.
  const [panelEl, setPanelEl] = useState<HTMLDivElement | null>(null);

  const me = useQuery(api.users.getMe);
  const conversations = useQuery(api.directMessages.listConversations, {
    orgId,
  });
  const markDelivered = useMutation(api.directMessages.markDelivered);
  const currentUserId = me?._id;

  // ── Global sound notifications ──────────────────────────────────────────────
  const prevTimestampsRef = useRef<Record<string, number>>({});
  useEffect(() => {
    if (!conversations || !currentUserId) return;
    for (const conv of conversations) {
      const isIncoming =
        conv.lastMessageSenderId !== undefined &&
        conv.lastMessageSenderId !== currentUserId;
      if (isIncoming && (conv.lastDeliveredAt ?? 0) < conv.lastMessageAt) {
        markDelivered({ conversationId: conv._id }).catch(() => null);
      }

      const prev = prevTimestampsRef.current[conv._id] ?? 0;
      if (
        conv.lastMessageAt > prev &&
        prev > 0 &&
        isIncoming &&
        !conv.isMuted
      ) {
        playSound("received");
      }
      prevTimestampsRef.current[conv._id] = conv.lastMessageAt;
    }
  }, [conversations, currentUserId, markDelivered]);

  // Close list panel on a press outside it, or on Escape. The top-bar button
  // toggles the list itself, so it is not "outside" — otherwise its click would
  // close and reopen.
  // Paused while the new-conversation dialog (a separate portal) is open, so
  // pressing inside it or escaping it leaves the list behind it intact. Its
  // Escape closes it and re-renders, re-attaching this listener, before the
  // same event reaches the document; Radix layers mark an Escape they handled
  // with preventDefault, so a handled Escape is ignored here.
  useEffect(() => {
    if (!isListOpen || dialogMode) return;
    function handlePointerDown(e: PointerEvent) {
      const target = e.target as Element;
      if (target.closest?.(`#${MESSENGER_TRIGGER_ID}`)) return;
      if (panelEl && !panelEl.contains(target)) closeList();
    }
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !e.defaultPrevented) closeList();
    }
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isListOpen, closeList, panelEl, dialogMode]);

  // Keep the list just below the top bar. Banners (update, support access,
  // impersonation) render above the bar and can appear or be dismissed while
  // the list is open, so the bar's bottom edge is measured and re-measured
  // whenever the bar or anything above it changes — not assumed.
  useLayoutEffect(() => {
    if (!panelEl) return;
    const panel = panelEl;
    const bar = document
      .getElementById(MESSENGER_TRIGGER_ID)
      ?.closest("header");
    if (!bar) return;
    const barEl = bar;
    function place() {
      const top = Math.round(barEl.getBoundingClientRect().bottom) + 8;
      panel.style.top = `${top}px`;
      panel.style.maxHeight = `min(580px, calc(100dvh - ${top + 8}px))`;
    }
    const resizes = new ResizeObserver(place);
    function observeBarAndAbove() {
      resizes.disconnect();
      resizes.observe(barEl);
      for (
        let el = barEl.previousElementSibling;
        el;
        el = el.previousElementSibling
      ) {
        resizes.observe(el);
      }
      place();
    }
    const mutations = new MutationObserver(observeBarAndAbove);
    if (barEl.parentElement)
      mutations.observe(barEl.parentElement, { childList: true });
    observeBarAndAbove();
    window.addEventListener("resize", place);
    return () => {
      resizes.disconnect();
      mutations.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [panelEl]);

  function handleSelectConversation(id: Id<"dmConversations">) {
    // Mobile: open sheet; Desktop: open floating window
    if (window.innerWidth < 768) {
      setMobileOpenId(id);
      closeList();
    } else {
      openChat(id);
    }
  }

  if (!me) return null;
  const current = conversations?.find((item) => item._id === mobileOpenId);
  const title =
    current?.type === "DM"
      ? current.members?.find((m) => m && m._id !== me._id)?.name
      : current?.name;

  return (
    <>
      {/* ── Desktop floating chat windows ────────────────────────────────────── */}
      {/* Rendered before the list so the list paints over them (same z-50). */}
      <div
        className="staff-windows hidden md:block"
        data-testid="messenger-chat-windows"
      >
        {openChats.map((id, i) => (
          <FloatingChatWindow
            key={id}
            conversationId={id}
            currentUserId={me._id}
            index={i}
            count={openChats.length}
          />
        ))}
      </div>

      {/* ── Conversation list panel — opened from the top-bar Messages button.
          There is no floating trigger: it covered page actions (SCRUM-612). ── */}
      {isListOpen && (
        <div
          ref={setPanelEl}
          data-testid="messenger-list"
          className={cn(
            // top / max-height are set from the top bar's position above.
            // z-50, like the chat windows that stack along the same end edge:
            // it renders after them, so it paints over them, while dialogs
            // (z-50, portaled later) still cover it.
            "staff-directory fixed top-16 md:top-[4.5rem] end-2 md:end-6 z-50",
            "w-[min(380px,calc(100vw-1rem))] bg-card rounded-2xl shadow-2xl border overflow-hidden flex flex-col",
            "max-h-[min(580px,calc(100dvh-5rem))]",
          )}
        >
          <TeamDirectory
            conversations={conversations}
            currentUserId={me._id}
            activeIds={openChats}
            search={search}
            onSearch={setSearch}
            onStart={setDialogMode}
            onSelect={handleSelectConversation}
          />
        </div>
      )}
      {/* ── Mobile: full-screen chat sheet ───────────────────────────────────── */}
      {mobileOpenId && (
        <MobileChat
          key={mobileOpenId}
          id={mobileOpenId}
          userId={me._id}
          name={title || t("InboxTeam")}
          onClose={() => setMobileOpenId(null)}
        />
      )}

      {/* ── New conversation dialog ───────────────────────────────────────────── */}
      {dialogMode && (
        <NewConversationDialog
          orgId={orgId}
          open={true}
          mode={dialogMode}
          onClose={() => setDialogMode(null)}
          onConversationCreated={(id) => {
            handleSelectConversation(id);
            setDialogMode(null);
          }}
        />
      )}
    </>
  );
}

export function FloatingMessenger({ orgId }: Props) {
  if (typeof document === "undefined") return null;
  return createPortal(
    <InboxBoundary floating>
      <FloatingMessengerInner orgId={orgId} />
    </InboxBoundary>,
    document.body,
  );
}
