import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { SocialDmReplyBar } from "./SocialDmReplyBar";

export function WorkspaceReply({
  orgId,
  customerId,
  recipient,
  canEdit,
}: {
  orgId: Id<"organizations">;
  customerId: Id<"customers">;
  recipient: string;
  canEdit: boolean;
}) {
  const events = useQuery(api.socialInbox.listEventsForCustomer, {
    orgId,
    customerId,
  });
  const dm = events?.find((event) => event.kind === "dm");
  if (!dm) return null;
  return (
    <SocialDmReplyBar
      compact
      key={[orgId, customerId, dm.platform].join(":")}
      orgId={orgId}
      customerId={customerId}
      platform={dm.platform}
      canEditLeads={canEdit}
      recipient={
        recipient || dm.senderDisplayName || dm.senderHandle || undefined
      }
    />
  );
}
