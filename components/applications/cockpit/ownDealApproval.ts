import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { usePermissions } from "@/hooks/use-permissions";

/**
 * SCRUM-455 PR 2, B1: whether `updateStatus(APPROVED)` will refuse THIS caller as the deal's own salesperson.
 *
 * Mirrors, for visibility only, owner ruling c26609 (convex/domains/deal/applicationStatus.ts:342-346): the salesperson
 * is refused unless the caller is the system OWNER (`isSystemOwnerRole`, published to the client as
 * `getMyMembership.isSystemOwnerRole`), not acting through an impersonation grant, and the deal's mode (`dealModeOf`:
 * the mode recorded at submission, else the quote's) is exactly "CASH". A deal with no recorded mode reads as cash on the
 * rail, but is not exempt here: the server compares the mode itself. The server stays the authority.
 *
 * `impersonated` is undefined while the impersonation read loads, and is treated as impersonated: the screen withholds an
 * approval it cannot yet show the server would accept.
 */
export function selfApprovalRefused({
  isOwnDeal,
  isOwner,
  impersonated,
  quoteMode,
}: Readonly<{
  isOwnDeal: boolean;
  isOwner: boolean;
  impersonated: boolean | undefined;
  quoteMode: string | undefined;
}>): boolean {
  if (!isOwnDeal) return false;
  const genuineOwnerOnCash = isOwner && impersonated === false && quoteMode === "CASH";
  return !genuineOwnerOnCash;
}

type ApplicationFacts = {
  salespersonId?: Id<"users"> | string;
  quoteModeAtSubmission?: string;
  quote?: { mode?: string } | null;
} | null | undefined;

/**
 * The cockpit's two own-deal facts. `isOwnDeal` (the caller is the salesperson) still drives the rules with no owner
 * exception (the appraisal gap, the approved purchase); `selfApprovalRefused` drives only the approval.
 */
export function useOwnDealApproval(orgId: Id<"organizations">, app: ApplicationFacts) {
  const { membership, isOwner } = usePermissions();
  // Non-null only for a super admin acting in this org through a live grant (convex/adminImpersonation.ts).
  const impersonation = useQuery(api.adminImpersonation.getMyActiveImpersonation, { orgId });
  const isOwnDeal = membership?.userId != null && membership.userId === app?.salespersonId;
  return {
    isOwnDeal,
    selfApprovalRefused: selfApprovalRefused({
      isOwnDeal,
      isOwner: isOwner === true,
      impersonated: impersonation === undefined ? undefined : impersonation !== null,
      quoteMode: app?.quoteModeAtSubmission ?? app?.quote?.mode,
    }),
  };
}
