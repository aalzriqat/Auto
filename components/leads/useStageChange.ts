import { useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useOrg } from "@/components/providers/OrgProvider";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { toast } from "@/components/ui/sonner";
import { usePermissions } from "@/hooks/use-permissions";
import { PERMISSIONS } from "@/convex/utils/permissions";
import { getCodedErrorMessage } from "@/lib/errors";
import type { LeadStage } from "./LeadStage";

export function useStageChange() {
  const { activeOrgId } = useOrg();
  const { t } = useLanguage();
  const canEditLeads = usePermissions().hasPermission(PERMISSIONS.EDIT_LEADS);
  const updateLead = useMutation(api.leads.update);
  return async (leadId: Id<"leads">, stage: LeadStage) => {
    if (!activeOrgId || !canEditLeads) return;
    try {
      await updateLead({ orgId: activeOrgId, leadId, stage });
      toast.success(t("LeadMoved"));
    } catch (error) {
      toast.error(getCodedErrorMessage(error, t) ?? t("LeadSaveError"));
    }
  };
}
