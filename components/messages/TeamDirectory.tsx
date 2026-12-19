import { useState } from "react";
import type { FunctionReturnType } from "convex/server";
import type { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { Avatar, AvatarImage, AvatarFallback } from "@/components/ui/avatar";
import { Input } from "@/components/ui/input";
import { BellOff, MessageSquarePlus, Users, Search } from "lucide-react";
import { InboxLoading, useInboxTime } from "./InboxShared";

interface DirectoryProps {
  conversations?: FunctionReturnType<
    typeof api.directMessages.listConversations
  >;
  currentUserId: Id<"users">;
  activeIds: Id<"dmConversations">[];
  search: string;
  onSearch: (s: string) => void;
  onStart: (mode: "dm" | "group") => void;
  onSelect: (id: Id<"dmConversations">) => void;
}
export function TeamDirectory({
  conversations,
  currentUserId,
  activeIds,
  search,
  onSearch,
  onSelect,
  onStart,
}: DirectoryProps) {
  const { t } = useLanguage();
  const time = useInboxTime();
  const [filter, setFilter] = useState<keyof typeof groups>("ChatInboxAll");
  const term = search.trim().toLowerCase();
  const matches = (conversations ?? []).filter(
    (c) =>
      !term ||
      [
        c.name,
        c.lastMessageBody,
        ...(c.members ?? []).map((m) => m?.name),
      ].some((s) => s?.toLowerCase().includes(term)),
  );
  const groups = {
    ChatInboxAll: matches,
    InboxUnread: matches.filter((c) => c.hasUnread),
    InboxGroup: matches.filter((c) => c.type !== "DM"),
  };
  const rows = groups[filter];
  return (
    <>
      <header className="bg-indigo-950 p-4 text-white">
        <h2 className="text-lg font-bold">{t("InboxTeam")}</h2>
        <p className="text-xs text-indigo-200">{t("InboxOnly")}</p>
        <div className="mt-3 flex gap-2">
          {(["dm", "group"] as const).map((mode) => (
            <button
              key={mode}
              className={
                "inline-flex flex-1 items-center justify-center gap-2 rounded-xl py-2.5 text-xs font-semibold hover:brightness-95 " +
                (mode === "dm"
                  ? "bg-teal-300 text-slate-950"
                  : "bg-white/15 hover:bg-white/25")
              }
              onClick={() => onStart(mode)}
            >
              {mode === "dm" ? (
                <MessageSquarePlus className="size-4" />
              ) : (
                <Users className="size-4" />
              )}
              {t(mode === "dm" ? "MessagesNewDm" : "MessagesNewGroup")}
            </button>
          ))}
        </div>
      </header>
      <div className="space-y-2 border-b p-3">
        <div className="relative">
          <Search className="absolute start-3 top-3 size-4 text-muted-foreground" />
          <Input
            type="search"
            value={search}
            onChange={(e) => onSearch(e.target.value)}
            placeholder={t("InboxFind")}
            aria-label={t("InboxFind")}
            className="h-10 rounded-xl ps-9 text-sm"
          />
        </div>
        <div className="flex gap-1">
          {(["ChatInboxAll", "InboxUnread", "InboxGroup"] as const).map((k) => (
            <button
              key={k}
              className="min-h-8 flex-1 rounded-lg text-xs font-medium text-muted-foreground hover:bg-muted aria-pressed:bg-indigo-500/10 aria-pressed:text-indigo-700 dark:aria-pressed:text-indigo-200"
              aria-pressed={filter === k}
              onClick={() => setFilter(k)}
            >
              {t(k)} {conversations && groups[k].length}
            </button>
          ))}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2">
        {!conversations ? (
          <InboxLoading />
        ) : !rows.length ? (
          <p
            role="status"
            className="p-6 text-center text-sm text-muted-foreground"
          >
            {t(
              conversations.length ? "InboxNoMatch" : "MessagesNoConversations",
            )}
          </p>
        ) : (
          rows.map((c) => {
            const dm = c.type === "DM",
              other = dm
                ? c.members?.find((m) => m && m._id !== currentUserId)
                : null;
            const name = dm
              ? other?.name || "…"
              : c.name || t("MessagesGroupWith");
            return (
              <button
                key={c._id}
                className="flex w-full items-center gap-3 rounded-xl p-3 text-start hover:bg-muted aria-current:bg-indigo-500/10"
                aria-current={activeIds.includes(c._id)}
                onClick={() => onSelect(c._id)}
              >
                <Avatar className="size-10 shrink-0">
                  {other?.imageUrl && <AvatarImage src={other.imageUrl} />}
                  <AvatarFallback
                    className={
                      dm
                        ? "bg-indigo-500/10 text-sm font-semibold text-indigo-700 dark:text-indigo-200"
                        : "bg-teal-500/15 text-teal-700 dark:text-teal-300"
                    }
                  >
                    {dm ? (
                      name.slice(0, 2).toUpperCase()
                    ) : (
                      <Users className="size-5" />
                    )}
                  </AvatarFallback>
                </Avatar>
                <span className="min-w-0 flex-1 space-y-1">
                  <span className="flex items-center gap-1 text-xs text-muted-foreground">
                    <bdi className="me-auto truncate text-sm font-semibold text-foreground">
                      {name}
                    </bdi>
                    {c.isMuted && (
                      <BellOff
                        aria-label={t("MessagesMuted")}
                        className="size-3.5 shrink-0"
                      />
                    )}
                    {time(c.lastMessageAt)}
                  </span>
                  <span className="flex items-center gap-2">
                    <span
                      className={
                        "line-clamp-2 flex-1 break-words text-sm " +
                        (c.hasUnread
                          ? "font-semibold"
                          : "text-muted-foreground")
                      }
                    >
                      {c.lastMessageSenderId === currentUserId &&
                        t("MessagesYou") + " · "}
                      <bdi>{c.lastMessageBody || "—"}</bdi>
                    </span>
                    {c.hasUnread && (
                      <span className="size-2 rounded-full bg-indigo-600 dark:bg-indigo-300">
                        <span className="sr-only">{t("InboxUnread")}</span>
                      </span>
                    )}
                  </span>
                </span>
              </button>
            );
          })
        )}
      </div>
    </>
  );
}
