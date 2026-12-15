import { Trash2 } from "lucide-react";
import { ActionDialog } from "@/components/ui/ActionDialog";
import { Button } from "@/components/ui/button";
import { LeadDialog } from "./LeadDialog";
import { LeadQuotePrintTemplate } from "./LeadQuotePrintTemplate";
import { SocialConversationDialog } from "./SocialConversationDialog";
import type { LeadQueue } from "./useLeadQueue";
export function LeadDialogs({ q }: { q: LeadQueue }) {
  const {
    t,
    locale,
    canCreateLeads,
    canEditLeads,
    canDeleteLeads,
    editingLead,
    isLeadDialogOpen,
    setIsLeadDialogOpen,
    defaultCustomerId,
    conversationCustomerId,
    setConversationCustomerId,
    leadToDelete,
    setLeadToDelete,
    handleDelete,
    printingLead,
    orgSettings,
    logoUrl,
  } = q;
  return (
    <>
      {" "}
      {isLeadDialogOpen && (editingLead ? canEditLeads : canCreateLeads) && (
        <LeadDialog
          open={isLeadDialogOpen}
          onOpenChange={setIsLeadDialogOpen}
          lead={editingLead}
          defaultCustomerId={defaultCustomerId}
        />
      )}
      <SocialConversationDialog
        customerId={conversationCustomerId}
        open={!!conversationCustomerId}
        onOpenChange={(o) => !o && setConversationCustomerId(null)}
      />
      {canDeleteLeads && leadToDelete && (
        <ActionDialog
          danger
          open
          icon={Trash2}
          title={t("RemoveLead")}
          description={t("RemoveLeadConfirm")}
          onOpenChange={() => setLeadToDelete(null)}
          actions={
            <>
              <Button variant="outline" onClick={() => setLeadToDelete(null)}>
                {t("Cancel")}
              </Button>
              <Button variant="destructive" onClick={handleDelete}>
                {t("Delete")}
              </Button>
            </>
          }
        >
          <div className="rounded-xl border p-4">
            <strong>{leadToDelete.customerName}</strong>
            <p className="text-sm text-muted-foreground">
              {leadToDelete.vehicleSummary}
            </p>
          </div>
        </ActionDialog>
      )}
      {printingLead && (
        <LeadQuotePrintTemplate
          customerName={printingLead.customerName}
          vehicleSummary={
            printingLead.vehicleSummary ||
            t("UnknownVehicle") ||
            "Unknown Vehicle"
          }
          estimatedPrice={printingLead.vehiclePrice}
          dateStr={new Date().toLocaleDateString(
            locale === "ar" ? "ar-JO" : "en-US",
          )}
          orgBranding={{
            name: orgSettings?.dealershipName,
            legalName: orgSettings?.legalCompanyName,
            logoUrl,
            primaryColor: orgSettings?.primaryColor,
            currencySymbol: orgSettings?.currencySymbol,
          }}
        />
      )}
    </>
  );
}
