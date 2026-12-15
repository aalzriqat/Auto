"use client";
import { RoleGuard } from "@/components/auth/RoleGuard";
import { PERMISSIONS } from "@/convex/utils/permissions";
import { useOrg } from "@/components/providers/OrgProvider";
import { usePermissions } from "@/hooks/use-permissions";
import { ApprovalInbox } from "@/components/approvals/ApprovalInbox";
import { useLanguage } from "@/components/providers/LanguageProvider";

export default function ApprovalsPage() {
  return (
    <RoleGuard
      anyPermissions={[
        PERMISSIONS.APPROVE_REQUESTS,
        PERMISSIONS.CONFIRM_FINANCE_DISBURSEMENT,
      ]}
    >
      <ApprovalsContent />
    </RoleGuard>
  );
}
function ApprovalsContent() {
  const { activeOrgId } = useOrg();
  const { hasPermission, membership } = usePermissions();
  const { t } = useLanguage();
  const approve = hasPermission(PERMISSIONS.APPROVE_REQUESTS);
  const deposits = hasPermission(PERMISSIONS.CONFIRM_FINANCE_DISBURSEMENT);
  if (!activeOrgId) return <output>{t("Loading")}</output>;
  return (
    <ApprovalInbox
      key={[activeOrgId, membership?._id, approve, deposits].join(":")}
      orgId={activeOrgId}
      approve={approve}
      deposits={deposits}
    />
  );
}
