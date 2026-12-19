"use client";
import { RoleGuard } from "@/components/auth/RoleGuard";
import { InboxBoundary } from "@/components/messages/InboxShared";
import { SocialQueueView } from "@/components/social-inbox/SocialQueueView";
export default function SocialInboxPage() {
  return (
    <RoleGuard permissions={["view:leads"]}>
      <InboxBoundary>
        <SocialQueueView />
      </InboxBoundary>
    </RoleGuard>
  );
}
