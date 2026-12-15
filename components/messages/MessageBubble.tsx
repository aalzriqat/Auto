"use client";

import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { cn } from "@/lib/utils";
import { useState } from "react";
import { Check, CheckCheck, Eye } from "lucide-react";
import { useLanguage } from "@/components/providers/LanguageProvider";
import {
  formatMessageStampParts,
  formatMessageStampTitle,
} from "@/lib/messageStamp";

type MessageStatus = "sent" | "delivered" | "seen" | "received";

interface SeenByUser {
  userId: string;
  name: string;
  imageUrl?: string;
}

interface Props {
  _id: string;
  body: string;
  senderName: string;
  senderImageUrl?: string;
  senderId: string;
  _creationTime: number;
  status: MessageStatus;
  seenBy?: SeenByUser[];
  latestOutgoing?: boolean;
  isMine: boolean;
  showAvatar: boolean;
  isGroup: boolean;
}

function StatusIcon({
  status,
  persistent,
}: {
  status: MessageStatus;
  persistent?: boolean;
}) {
  const { t } = useLanguage();
  const [visible, setVisible] = useState(false);
  if (status === "received") return null;
  const Icon =
    status === "seen" ? Eye : status === "delivered" ? CheckCheck : Check;
  const label = t(
    status === "seen"
      ? "MessagesStatusSeen"
      : status === "delivered"
        ? "MessagesStatusDelivered"
        : "MessagesStatusSent",
  );
  if (persistent)
    return (
      <span className="inline-flex min-h-6 items-center gap-1 text-xs font-medium text-muted-foreground">
        <Icon className="size-3.5" aria-hidden />
        {label}
      </span>
    );
  return (
    <button
      type="button"
      aria-label={label}
      className="relative flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted"
      onFocus={() => setVisible(true)}
      onBlur={() => setVisible(false)}
      onClick={(e) => {
        e.currentTarget.focus();
        setVisible(true);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") setVisible(false);
      }}
    >
      <Icon
        aria-hidden
        className={cn(
          "size-3.5",
          status === "seen" && "text-blue-600 dark:text-blue-300",
        )}
      />
      {visible && (
        <span className="absolute bottom-full end-0 z-10 rounded-md border bg-popover px-2 py-1 text-xs text-popover-foreground shadow">
          {label}
        </span>
      )}
    </button>
  );
}

export function MessageBubble({
  body,
  senderName,
  senderImageUrl,

  _creationTime,
  status,
  seenBy = [],
  isMine,
  latestOutgoing,
  showAvatar,
  isGroup,
}: Props) {
  const { t, isRtl } = useLanguage();
  const locale = isRtl ? "ar-JO-u-hc-h23-nu-latn" : "en-GB";
  const stamp = formatMessageStampParts(_creationTime, {
    locale,
    yesterdayLabel: t("MessagesYesterday"),
  });

  /**
   * The prefix ("أمس") and the date/time run ("04:53 PM") are isolated
   * separately. Wrapping the joined string in a single `dir="ltr"` run makes
   * the bidi algorithm reorder it to `04:53 أمس PM`, tearing AM/PM off its
   * time; leaving it unisolated under RTL renders the time as `PM 04:53`.
   */
  const stampContent = (
    <>
      {stamp.prefix && <bdi>{stamp.prefix} </bdi>}
      <bdi dir="ltr">{stamp.body}</bdi>
    </>
  );
  // The visible stamp abbreviates ("14:32" for today), so the tooltip carries
  // the full date. Repeating the visible string here would tell nobody anything.
  const stampTitle = formatMessageStampTitle(_creationTime, { locale });

  return (
    <div
      className={cn(
        "flex items-end gap-2",
        isMine ? "flex-row-reverse" : "flex-row",
      )}
    >
      {/* Avatar for others in the thread */}
      {!isMine && (
        <div className="w-7 shrink-0">
          {showAvatar && (
            <Avatar className="h-7 w-7">
              {senderImageUrl && <AvatarImage src={senderImageUrl} />}
              <AvatarFallback className="text-[10px] bg-muted">
                {senderName?.slice(0, 2).toUpperCase()}
              </AvatarFallback>
            </Avatar>
          )}
        </div>
      )}

      <div
        className={cn(
          "flex flex-col min-w-0 max-w-[80%] sm:max-w-[70%]",
          isMine ? "items-end" : "items-start",
        )}
      >
        {/* Sender label in group chats */}
        {!isMine && isGroup && showAvatar && (
          <span className="text-[10px] text-muted-foreground px-1 mb-0.5">
            {senderName}
          </span>
        )}

        <div
          className={cn(
            "max-w-full px-3.5 py-2.5 rounded-2xl text-sm leading-relaxed break-words",
            isMine
              ? "bg-indigo-600 text-white rounded-ee-sm"
              : "bg-card border text-foreground rounded-es-sm",
          )}
        >
          <p
            dir="auto"
            className="whitespace-pre-wrap [overflow-wrap:anywhere]"
          >
            {body}
          </p>
        </div>

        {/* Timestamp + status (DM) */}
        {(!isGroup || !isMine) && (
          <div
            className={cn(
              "flex items-center gap-1 mt-0.5",
              isMine ? "flex-row-reverse" : "flex-row",
            )}
          >
            <span
              className="text-[10px] text-muted-foreground whitespace-nowrap"
              title={stampTitle}
            >
              {stampContent}
            </span>
            {isMine && (
              <StatusIcon persistent={latestOutgoing} status={status} />
            )}
          </div>
        )}

        {/* Group read receipts — mini avatars of who's seen the message */}
        {isGroup && isMine && (
          <div
            className={cn("flex items-center gap-1 mt-1", "flex-row-reverse")}
          >
            <span
              className="text-[10px] text-muted-foreground me-1 whitespace-nowrap"
              title={stampTitle}
            >
              {stampContent}
            </span>

            {seenBy.length > 0 ? (
              <>
                {" "}
                <StatusIcon persistent={latestOutgoing} status="seen" />
                <div className="flex -space-x-1 flex-row-reverse">
                  {seenBy.slice(0, 6).map((u) => (
                    <Avatar
                      key={u.userId}
                      className="h-4 w-4 border border-white"
                      title={`${t("InboxSee")} ${u.name}`}
                    >
                      {u.imageUrl && <AvatarImage src={u.imageUrl} />}
                      <AvatarFallback className="text-[8px] bg-blue-100 text-blue-600">
                        {u.name.slice(0, 1).toUpperCase()}
                      </AvatarFallback>
                    </Avatar>
                  ))}
                  {seenBy.length > 6 && (
                    <span className="text-[9px] text-muted-foreground ps-1">
                      +{seenBy.length - 6}
                    </span>
                  )}
                </div>
              </>
            ) : (
              /* show tick status when nobody has seen yet */
              <StatusIcon persistent={latestOutgoing} status={status} />
            )}
          </div>
        )}
      </div>
    </div>
  );
}
