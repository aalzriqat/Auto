"use client";

import { useEffect, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { TeamDirectory } from "./TeamDirectory";
import { NewConversationDialog } from "./NewConversationDialog";

interface Props {
  orgId: Id<"organizations">;
  currentUserId: Id<"users">;
  activeId: Id<"dmConversations"> | null;
  onSelect: (id: Id<"dmConversations">) => void;
}

export function ConversationList({
  orgId,
  currentUserId,
  activeId,
  onSelect,
}: Props) {
  const [search, setSearch] = useState("");
  const [dialogMode, setDialogMode] = useState<"dm" | "group" | null>(null);

  const conversations = useQuery(api.directMessages.listConversations, {
    orgId,
  });
  const markDelivered = useMutation(api.directMessages.markDelivered);

  useEffect(() => {
    if (!conversations) return;
    for (const conv of conversations) {
      if (
        conv.lastMessageSenderId !== undefined &&
        conv.lastMessageSenderId !== currentUserId &&
        (conv.lastDeliveredAt ?? 0) < conv.lastMessageAt
      ) {
        markDelivered({ conversationId: conv._id }).catch(() => null);
      }
    }
  }, [conversations, currentUserId, markDelivered]);

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-card">
      <TeamDirectory
        conversations={conversations}
        currentUserId={currentUserId}
        activeIds={activeId ? [activeId] : []}
        search={search}
        onSearch={setSearch}
        onStart={setDialogMode}
        onSelect={onSelect}
      />
      {/* Dialogs */}
      {dialogMode && (
        <NewConversationDialog
          orgId={orgId}
          open={true}
          mode={dialogMode}
          onClose={() => setDialogMode(null)}
          onConversationCreated={(id) => {
            onSelect(id);
            setDialogMode(null);
          }}
        />
      )}
    </div>
  );
}
