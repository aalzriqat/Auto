"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import { useMutation, useQuery, usePaginatedQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { Button } from "@/components/ui/button";
import { StaffComposer } from "./StaffComposer";
import { toast } from "@/components/ui/sonner";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { MessageBubble } from "./MessageBubble";
import { useChatAutoScroll } from "./useChatAutoScroll";
import { playSound } from "@/lib/messageSounds";
import { cn } from "@/lib/utils";
import { ArrowLeft, BellOff, Bell, ChevronDown } from "lucide-react";

interface Props {
  conversationId: Id<"dmConversations">;
  currentUserId: Id<"users">;
  onBack?: () => void;
  mobileDraft?: [string, React.Dispatch<React.SetStateAction<string>>];
}

export function ChatThread({
  conversationId,
  currentUserId,
  onBack,
  mobileDraft,
}: Props) {
  const { t } = useLanguage();
  const localDraft = useState("");
  const [body, setBody] = mobileDraft ?? localDraft;
  const [isTyping, setIsTyping] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const typingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevLastMessageAtRef = useRef<number>(0);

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
    { initialNumItems: 40 },
  );

  const sendMessage = useMutation(api.directMessages.sendMessage);
  const markRead = useMutation(api.directMessages.markRead);
  const setTypingMutation = useMutation(api.directMessages.setTyping);
  const setMuted = useMutation(api.directMessages.setMuted);

  // Mark as read when the thread opens / new messages arrive
  useEffect(() => {
    markRead({ conversationId }).catch(() => null);
  }, [conversationId, markRead, messages?.length]);

  // Play sound when new messages arrive from others
  useEffect(() => {
    if (!messages || messages.length === 0) return;
    const latest = messages[0]; // newest first
    if (
      latest &&
      latest.senderId !== currentUserId &&
      latest._creationTime > prevLastMessageAtRef.current &&
      prevLastMessageAtRef.current !== 0 &&
      !conversation?.isMuted
    ) {
      playSound("received");
    }
    if (messages[0]) {
      prevLastMessageAtRef.current = messages[0]._creationTime;
    }
  }, [messages, currentUserId, conversation?.isMuted]);

  const { paneRef, scrollToBottom } = useChatAutoScroll({
    newestMessageId: messages?.[0]?._id,
  });

  const handleTyping = useCallback(() => {
    if (!isTyping) {
      setIsTyping(true);
      setTypingMutation({ conversationId, isTyping: true }).catch(() => null);
    }
    if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    typingTimerRef.current = setTimeout(() => {
      setIsTyping(false);
      setTypingMutation({ conversationId, isTyping: false }).catch(() => null);
    }, 3000);
  }, [conversationId, isTyping, setTypingMutation]);

  async function handleSend() {
    const trimmed = body.trim();
    if (!trimmed) return;
    setBody("");
    if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    setIsTyping(false);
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

  if (!conversation) {
    return (
      <div className="flex-1 flex items-center justify-center text-muted-foreground text-sm">
        {onBack && (
          <Button variant="ghost" className="md:hidden" onClick={onBack}>
            {t("ChatInboxBack")}
          </Button>
        )}
        {t(conversation === undefined ? "Loading" : "ChatInboxLoadFailed")}
      </div>
    );
  }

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

  // Reverse to show oldest at top
  const latestOutgoingId = messages?.find(
    (message) => message.senderId === currentUserId,
  )?._id;
  const chronological = [...(messages ?? [])].reverse();

  return (
    <div className="flex flex-col min-h-0 h-full bg-muted/30">
      {/* Header */}
      <div
        className={cn(
          "flex items-center gap-3 px-4 py-3 border-b bg-card shrink-0",
          !onBack && "pe-14",
        )}
      >
        {onBack && (
          <Button
            variant="ghost"
            size="icon"
            className="md:hidden"
            onClick={onBack}
            aria-label={t("ChatInboxBack")}
          >
            <ArrowLeft className="rtl:rotate-180" />
          </Button>
        )}
        <Avatar className="h-9 w-9 shrink-0">
          {displayImage && <AvatarImage src={displayImage} />}
          <AvatarFallback className="text-xs bg-indigo-500/15 text-indigo-700 dark:text-indigo-200">
            {displayName.slice(0, 2).toUpperCase()}
          </AvatarFallback>
        </Avatar>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold truncate">{displayName}</p>
          <p className="text-xs text-muted-foreground">
            {t("InboxOnly")}
            {!isDm &&
              " · " +
                t("InboxMember") +
                " " +
                (conversation.members?.length ?? 0)}
          </p>
        </div>

        {/* Mute toggle */}
        <button
          onClick={() =>
            setMuted({ conversationId, isMuted: !conversation.isMuted }).catch(
              () => toast.error(t("InboxOperationFailed")),
            )
          }
          className={cn(
            "p-2 rounded-lg transition-colors",
            conversation.isMuted
              ? "text-amber-500 hover:bg-amber-500/10"
              : "text-muted-foreground hover:bg-muted hover:text-foreground",
          )}
          title={conversation.isMuted ? t("MessagesUnmute") : t("MessagesMute")}
        >
          {conversation.isMuted ? (
            <BellOff className="h-4 w-4" />
          ) : (
            <Bell className="h-4 w-4" />
          )}
        </button>
      </div>

      {/* Messages */}
      <div
        ref={paneRef}
        // Scrollable as of this change, so it must also be keyboard-reachable.
        tabIndex={0}
        role="log"
        aria-label={t("Messages")}
        className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-4 flex flex-col"
      >
        {status === "CanLoadMore" && (
          <div className="flex justify-center pb-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => loadMore(40)}
              className="text-xs text-muted-foreground gap-1"
            >
              <ChevronDown className="h-3 w-3" />
              {t("InboxOlder")}
            </Button>
          </div>
        )}

        {chronological.length === 0 && (
          <div className="flex-1 flex items-center justify-center text-muted-foreground text-sm">
            {t(
              status === "LoadingFirstPage" ? "Loading" : "MessagesEmptyThread",
            )}
          </div>
        )}

        {/* mt-auto keeps a short thread resting on the composer instead of
            stranding it at the top of a tall pane; it collapses to 0 once the
            thread overflows, so nothing is clipped. */}
        <div className="mt-auto space-y-2">
          {chronological.map((msg, i) => {
            const isMine = msg.senderId === currentUserId;
            const nextMsg = chronological[i + 1];
            // Show avatar when next message is from different sender (last in a run)
            const showAvatar = !nextMsg || nextMsg.senderId !== msg.senderId;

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

          {/* Typing indicator */}
          {typingText && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground italic px-2">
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
        recipient={displayName}
        inputRef={inputRef}
        body={body}
        onChange={(value) => {
          setBody(value);
          handleTyping();
        }}
        onSend={handleSend}
      />
    </div>
  );
}
