"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import { useMutation, useQuery, usePaginatedQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { useMessenger } from "./MessengerContext";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";

import { StaffComposer } from "./StaffComposer";
import { toast } from "@/components/ui/sonner";
import { MessageBubble } from "./MessageBubble";
import { useChatAutoScroll } from "./useChatAutoScroll";
import { playSound } from "@/lib/messageSounds";
import { cn } from "@/lib/utils";
import { X, ChevronUp, BellOff, Bell, ChevronDown } from "lucide-react";

interface Props {
  conversationId: Id<"dmConversations">;
  currentUserId: Id<"users">;
  count?: number;
  index: number; // horizontal stacking index (0 = rightmost)
}

export function FloatingChatWindow({
  conversationId,
  currentUserId,
  index,
  count = 1,
}: Props) {
  const { t } = useLanguage();
  const { closeChat, toggleMinimize, minimizedChats } = useMessenger();
  const isMinimized = minimizedChats.includes(conversationId);

  const [body, setBody] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const typingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevMsgCountRef = useRef(0);

  const conversation = useQuery(api.directMessages.getConversation, {
    conversationId,
  });
  const {
    results: messages,
    loadMore,
    status,
  } = usePaginatedQuery(
    api.directMessages.listMessages,
    { conversationId },
    { initialNumItems: 30 },
  );

  const sendMessage = useMutation(api.directMessages.sendMessage);
  const markRead = useMutation(api.directMessages.markRead);
  const setTypingMutation = useMutation(api.directMessages.setTyping);
  const setMuted = useMutation(api.directMessages.setMuted);

  // Mark read when window is visible (not minimized)
  useEffect(() => {
    if (!isMinimized) {
      markRead({ conversationId }).catch(() => null);
    }
  }, [conversationId, isMinimized, markRead, messages?.length]);

  // Play sound when new messages arrive from others
  useEffect(() => {
    if (!messages) return;
    const count = messages.length;
    if (count > prevMsgCountRef.current && prevMsgCountRef.current > 0) {
      const newest = messages[0];
      if (
        newest &&
        newest.senderId !== currentUserId &&
        !conversation?.isMuted
      ) {
        playSound("received");
      }
    }
    prevMsgCountRef.current = count;
  }, [conversation?.isMuted, currentUserId, messages]);

  const { paneRef, scrollToBottom } = useChatAutoScroll({
    newestMessageId: messages?.[0]?._id,
    enabled: !isMinimized,
  });

  const handleTyping = useCallback(() => {
    setTypingMutation({ conversationId, isTyping: true }).catch(() => null);
    if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    typingTimerRef.current = setTimeout(() => {
      setTypingMutation({ conversationId, isTyping: false }).catch(() => null);
    }, 3000);
  }, [conversationId, setTypingMutation]);

  async function handleSend() {
    const trimmed = body.trim();
    if (!trimmed) return;
    setBody("");
    if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    setTypingMutation({ conversationId, isTyping: false }).catch(() => null);
    try {
      await sendMessage({ conversationId, body: trimmed });
    } catch {
      setBody((current) => current || trimmed);
      toast.error(t("InboxSendFailed"));
      return;
    }
    playSound("sent");
    scrollToBottom(true);
  }

  if (!conversation) return null;

  const isDm = conversation.type === "DM";
  const otherMember = isDm
    ? conversation.members?.find(
        (m: { _id: string; name?: string; imageUrl?: string } | null) =>
          m && m._id !== currentUserId,
      )
    : null;
  const displayName = isDm
    ? (otherMember?.name ?? "…")
    : (conversation.name ?? t("MessagesGroupWith"));
  const displayImage = isDm ? otherMember?.imageUrl : undefined;

  const typingText = (() => {
    const typers = conversation.typingUsers ?? [];
    if (typers.length === 0) return null;
    if (typers.length === 1) return `${typers[0]?.name} ${t("MessagesTyping")}`;
    return t("MessagesMultipleTyping");
  })();

  // Unread count for minimized badge
  const hasUnread = Boolean(conversation.hasUnread) && isMinimized;

  const latestOutgoingId = messages?.find(
    (message) => message.senderId === currentUserId,
  )?._id;
  const chronological = [...(messages ?? [])].reverse();

  const width =
    "min(336px, calc((100vw - " +
    (48 + 8 * (count - 1)) +
    "px) / " +
    count +
    "))";
  const positionStyle = {
    width,
    insetInlineEnd: "calc(24px + " + index + " * (" + width + " + 8px))",
  };
  return (
    <div
      className={cn(
        "staff-window fixed bottom-0 z-50 flex flex-col shadow-2xl rounded-t-2xl overflow-hidden transition-all duration-200",
        "bg-card border-x",
        // Expanded windows must be bounded, otherwise the flex column grows to
        // fit the whole thread and — being anchored to bottom-0 — pushes its own
        // header off the top of the screen.
        !isMinimized && "h-[480px] max-h-[calc(100dvh-1.5rem)]",
        hasUnread && "autoflow-chat-attention",
      )}
      style={positionStyle}
    >
      {/* Header — always visible */}
      <div
        className={cn(
          "flex items-center gap-2 px-3 select-none",
          isMinimized ? "py-1" : "py-2.5",
          "bg-indigo-950 text-white",
          hasUnread && "autoflow-chat-attention-soft",
        )}
      >
        <button
          type="button"
          onClick={() => toggleMinimize(conversationId)}
          className="min-w-0 flex flex-1 items-center gap-2 text-start"
          aria-expanded={!isMinimized}
          aria-label={isMinimized ? t("MessagesExpand") : t("MessagesMinimize")}
        >
          <span className="relative shrink-0">
            <Avatar className="h-8 w-8 border-2 border-white/30">
              {displayImage && <AvatarImage src={displayImage} />}
              <AvatarFallback className="text-xs bg-white/20 text-white">
                {displayName.slice(0, 2).toUpperCase()}
              </AvatarFallback>
            </Avatar>
            {hasUnread && (
              <span className="absolute -top-0.5 -end-0.5 w-3 h-3 rounded-full bg-red-500 border-2 border-blue-600" />
            )}
          </span>

          <span className="flex-1 min-w-0">
            <span className="text-sm font-semibold truncate leading-tight block">
              {displayName}
            </span>
            {!isMinimized && (
              <span className="text-[10px] text-blue-100 truncate block">
                {typingText || t("InboxOnly")}
              </span>
            )}
          </span>
        </button>

        <div className="flex items-center gap-0.5">
          {!isMinimized && (
            <button
              type="button"
              onClick={() => {
                setMuted({
                  conversationId,
                  isMuted: !conversation.isMuted,
                }).catch(() => toast.error(t("InboxOperationFailed")));
              }}
              className="p-1.5 rounded-full hover:bg-white/20 transition-colors"
              title={
                conversation.isMuted ? t("MessagesUnmute") : t("MessagesMute")
              }
            >
              {conversation.isMuted ? (
                <BellOff className="h-3.5 w-3.5" />
              ) : (
                <Bell className="h-3.5 w-3.5" />
              )}
            </button>
          )}
          <button
            type="button"
            title={isMinimized ? t("MessagesExpand") : t("MessagesMinimize")}
            onClick={() => {
              toggleMinimize(conversationId);
            }}
            className="p-1.5 rounded-full hover:bg-white/20 transition-colors"
          >
            <span className="inline-flex items-center gap-1 text-xs">
              <span className="hidden xl:inline">
                {t(isMinimized ? "ChatResume" : "ChatCollapse")}
              </span>
              {isMinimized ? (
                <ChevronUp className="size-4" />
              ) : (
                <ChevronDown className="size-4" />
              )}
            </span>
          </button>
          <button
            type="button"
            aria-label={t("Close")}
            onClick={() => {
              closeChat(conversationId);
            }}
            className="p-1.5 rounded-full hover:bg-white/20 transition-colors"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Body — hidden when minimized */}
      {!isMinimized && (
        <>
          {/* Messages */}
          <div
            ref={paneRef}
            // This pane only became scrollable in this change, so it also needs
            // to become reachable: without tabIndex a keyboard-only user cannot
            // scroll back through history at all.
            tabIndex={0}
            role="log"
            aria-label={t("Messages")}
            className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-3 py-3 bg-muted/30 flex flex-col"
          >
            {status === "CanLoadMore" && (
              <button
                onClick={() => loadMore(30)}
                className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1 mx-auto pb-1"
              >
                <ChevronDown className="h-3 w-3" />
                {t("InboxOlder")}
              </button>
            )}

            {chronological.length === 0 && (
              <div className="flex-1 flex items-center justify-center text-muted-foreground text-sm">
                {t(
                  status === "LoadingFirstPage"
                    ? "Loading"
                    : "MessagesEmptyThread",
                )}
              </div>
            )}

            {/* mt-auto pins a short thread to the bottom, the way every
                messenger does. Without it a two-message DM strands its bubbles
                at the top of a 480px box under ~290px of blank white. It
                collapses to 0 once the thread overflows, so nothing is clipped
                (unlike justify-end, which cuts off the top in Chromium). */}
            <div className="mt-auto space-y-2">
              {chronological.map((msg, i) => {
                const isMine = msg.senderId === currentUserId;
                const nextMsg = chronological[i + 1];
                const showAvatar =
                  !nextMsg || nextMsg.senderId !== msg.senderId;
                return (
                  <MessageBubble
                    key={msg._id}
                    _id={msg._id}
                    body={msg.body}
                    senderName={msg.senderName}
                    senderImageUrl={msg.senderImageUrl}
                    senderId={msg.senderId}
                    _creationTime={msg._creationTime}
                    status={msg.status}
                    seenBy={msg.seenBy ?? []}
                    isMine={isMine}
                    latestOutgoing={isMine && latestOutgoingId === msg._id}
                    showAvatar={showAvatar}
                    isGroup={!isDm}
                  />
                );
              })}

              {typingText && (
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground italic px-1">
                  <span className="inline-flex gap-0.5">
                    <span className="w-1.5 h-1.5 rounded-full bg-slate-400 motion-safe:animate-bounce [animation-delay:0ms]" />
                    <span className="w-1.5 h-1.5 rounded-full bg-slate-400 motion-safe:animate-bounce [animation-delay:150ms]" />
                    <span className="w-1.5 h-1.5 rounded-full bg-slate-400 motion-safe:animate-bounce [animation-delay:300ms]" />
                  </span>
                  {typingText}
                </div>
              )}
            </div>
          </div>

          <StaffComposer
            compact
            recipient={displayName}
            inputRef={inputRef}
            body={body}
            onChange={(value) => {
              setBody(value);
              handleTyping();
            }}
            onSend={handleSend}
          />
        </>
      )}
    </div>
  );
}
