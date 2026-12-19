"use client";

import { useState } from "react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { ConversationList } from "./ConversationList";
import { InboxBoundary, InboxLoading } from "./InboxShared";
import { ChatThread } from "./ChatThread";
import { MessagesSquare } from "lucide-react";

interface Props {
  orgId: Id<"organizations">;
}

export function MessagesPageClient(props: Props) {
  return (
    <InboxBoundary>
      <TeamPage {...props} />
    </InboxBoundary>
  );
}
function TeamPage({ orgId }: Props) {
  const { t } = useLanguage();
  const [activeId, setActiveId] = useState<Id<"dmConversations"> | null>(null);

  // Get the current user's ID
  const me = useQuery(api.users.getMe);

  if (me === undefined) return <InboxLoading />;
  if (!me) return <p role="alert">{t("ChatInboxLoadFailed")}</p>;

  return (
    <div className="flex h-full overflow-hidden bg-muted/40 md:p-4">
      <div
        className={
          (activeId ? "hidden md:flex" : "flex") +
          " w-full min-h-0 shrink-0 overflow-hidden md:w-[330px] md:rounded-s-2xl md:border xl:w-[370px]"
        }
      >
        <ConversationList
          orgId={orgId}
          currentUserId={me._id}
          activeId={activeId}
          onSelect={setActiveId}
        />
      </div>
      <div
        className={
          (activeId ? "flex" : "hidden md:flex") +
          " flex-1 flex-col overflow-hidden bg-background md:rounded-e-2xl md:border md:border-s-0"
        }
      >
        {activeId ? (
          <ChatThread
            key={activeId}
            onBack={() => setActiveId(null)}
            conversationId={activeId}
            currentUserId={me._id}
          />
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground gap-3">
            <MessagesSquare className="size-16 rounded-2xl bg-indigo-500/10 p-4 text-indigo-600 dark:text-indigo-300" />
            <div className="text-center">
              <p className="font-semibold text-foreground">{t("InboxPick")}</p>
              <p className="text-xs mt-1">{t("MessagesNoConversationsHint")}</p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
