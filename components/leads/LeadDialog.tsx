"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery } from "convex/react";

import { api } from "@/convex/_generated/api";
import { Doc, Id } from "@/convex/_generated/dataModel";
import { useOrg } from "@/components/providers/OrgProvider";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { ActionDialog } from "@/components/ui/ActionDialog";
import { UserRoundPlus, Pencil } from "lucide-react";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SearchableSelect } from "@/components/ui/searchable-select";

import { leadSchema, LeadFormValues, LeadDialogProps } from "./lead.schema";
import { CustomFieldsSection } from "@/components/custom-fields/CustomFieldsSection";
import { LeadActivityTrail } from "./LeadActivityTrail";
import { LeadCustomerMessages } from "./LeadCustomerMessages";
import {
  translateLeadSourceLabel,
  translatePipelineStageLabel,
} from "@/lib/i18n/defaultLabels";

import {
  useLeadDropdownOptions,
  useLeadSubmission,
  getLeadFormDefaults,
} from "./useLeadEditor";
export function LeadDialog({
  open,
  onOpenChange,
  lead,
  defaultCustomerId,
}: Readonly<LeadDialogProps>) {
  const { activeOrgId } = useOrg();
  const { t, locale } = useLanguage();
  const router = useRouter();
  const {
    assigneeOptions,
    customerOptions,
    canViewCustomers,
    canViewVehicles,
    canViewUsers,
    pipelineStages,
    setCustomerSearch,
    sourceOptions,
    vehicleOptions,
  } = useLeadDropdownOptions({ activeOrgId, lead, defaultCustomerId });
  const [customFieldValues, setCustomFieldValues] = useState<
    Record<string, string>
  >({});
  const { isSubmitting, onSubmit } = useLeadSubmission({
    activeOrgId,
    lead,
    customFieldValues,
    onOpenChange,
  });

  const form = useForm<LeadFormValues>({
    resolver: zodResolver(leadSchema),
    defaultValues: {
      customerId: "",
      vehicleId: "",
      assignedUserId: "",
      source: "Walk-in",
      stage: "NEW",
      notes: "",
    },
  });

  useEffect(() => {
    if (!open) return;
    form.reset(getLeadFormDefaults(lead, defaultCustomerId));
  }, [defaultCustomerId, lead, open, form]);

  // Non-blocking nudge: warn if this customer already has an open lead
  // (optionally for the same vehicle) before the user creates a duplicate.
  const [watchedCustomerId, watchedVehicleId] = useWatch({
    control: form.control,
    name: ["customerId", "vehicleId"],
  });
  const existingOpenLead = useQuery(
    api.leads.checkExistingOpenLead,
    activeOrgId && open && watchedCustomerId
      ? {
          orgId: activeOrgId,
          customerId: watchedCustomerId as Id<"customers">,
          vehicleId:
            watchedVehicleId && watchedVehicleId !== "none"
              ? (watchedVehicleId as Id<"vehicles">)
              : undefined,
          excludeLeadId: lead?._id,
        }
      : "skip",
  );

  // For a WON lead, surface the sale that closed it instead of just a static badge.
  const linkedSale = useQuery(
    api.leads.getLinkedSale,
    activeOrgId && lead && lead.stage === "WON"
      ? { orgId: activeOrgId, leadId: lead._id }
      : "skip",
  );

  const handleCreateQuote = () => {
    if (!activeOrgId || !lead || !lead.vehicleId) return;
    router.push(
      `/${activeOrgId}/sales?leadId=${lead._id}&customerId=${lead.customerId}&vehicleId=${lead.vehicleId}`,
    );
    onOpenChange(false);
  };

  return (
    <ActionDialog
      wide
      open={open}
      onOpenChange={onOpenChange}
      icon={lead ? Pencil : UserRoundPlus}
      title={t(lead ? "EditLead" : "AddLead")}
      description={t(lead ? "UpdateLeadDesc" : "AddLeadDesc")}
      actions={
        <div className="flex w-full flex-wrap justify-end gap-2">
          {lead && lead.vehicleId && (
            <Button
              type="button"
              variant="outline"
              onClick={handleCreateQuote}
              className="me-auto"
            >
              {t("CreateQuote") || "Create Quote"}
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            {t("Cancel") || "Cancel"}
          </Button>
          <Button
            type="submit"
            form="lead-editor"
            className="bg-indigo-600 text-white hover:bg-indigo-700"
            disabled={isSubmitting}
          >
            {isSubmitting
              ? t("Saving") || "Saving..."
              : lead
                ? t("SaveChanges") || "Save Changes"
                : t("AddLead") || "Create Lead"}
          </Button>
        </div>
      }
    >
      {/* Shown above the form deliberately: on a social lead the first thing
            a rep needs is what the customer actually asked, not the fields. */}
      {activeOrgId && lead && (
        <LeadCustomerMessages orgId={activeOrgId} leadId={lead._id} />
      )}

      <Form {...form}>
        <form
          id="lead-editor"
          onSubmit={form.handleSubmit(onSubmit)}
          className="space-y-4"
        >
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 [&_button]:rounded-xl [&_button]:min-h-10">
            <h3 className="text-sm font-semibold text-indigo-700 dark:text-indigo-300 md:col-span-2">
              {t("LeadProfile")}
            </h3>
            <FormField
              control={form.control}
              name="customerId"
              render={({ field }) => (
                <FormItem className="md:col-span-2">
                  <FormLabel>
                    {t("Customer") || "Customer"}{" "}
                    <span className="text-red-500">*</span>
                  </FormLabel>
                  <FormControl>
                    <SearchableSelect
                      value={field.value}
                      onValueChange={field.onChange}
                      onSearchChange={setCustomerSearch}
                      placeholder={
                        canViewCustomers ? t("SelectCustomer") : t("NoAccess")
                      }
                      options={customerOptions}
                      disabled={!canViewCustomers}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="vehicleId"
              render={({ field }) => (
                <FormItem className="md:col-span-2">
                  <FormLabel>
                    {t("VehicleOfInterest") || "Vehicle of Interest (Optional)"}
                  </FormLabel>
                  <FormControl>
                    <SearchableSelect
                      value={field.value}
                      onValueChange={field.onChange}
                      placeholder={
                        canViewVehicles ? t("SelectVehicle") : t("NoAccess")
                      }
                      noneLabel={
                        canViewVehicles ? t("NoSpecificVehicle") : t("NoAccess")
                      }
                      options={vehicleOptions}
                      disabled={!canViewVehicles}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <h3 className="border-t pt-3 text-sm font-semibold text-indigo-700 dark:text-indigo-300 md:col-span-2">
              {t("LeadRouting")}
            </h3>
            <FormField
              control={form.control}
              name="assignedUserId"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>
                    {t("AssignedTo") || "Assigned Salesperson"}
                  </FormLabel>
                  <FormControl>
                    <SearchableSelect
                      value={field.value}
                      onValueChange={field.onChange}
                      placeholder={
                        canViewUsers ? t("NoAssigned") : t("NoAccess")
                      }
                      noneLabel={canViewUsers ? t("NoAssigned") : t("NoAccess")}
                      options={assigneeOptions}
                      disabled={!canViewUsers}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="stage"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>
                    {t("Stage") || "Stage"} <span aria-hidden>*</span>
                  </FormLabel>
                  <Select
                    dir={locale === "ar" ? "rtl" : "ltr"}
                    onValueChange={field.onChange}
                    defaultValue={field.value}
                    value={field.value}
                  >
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue
                          placeholder={t("Stage") || "Select stage"}
                        />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {(pipelineStages && pipelineStages.length > 0
                        ? pipelineStages.filter(
                            (s: Doc<"orgPipelineStages">) => s.isActive,
                          )
                        : [
                            { stageKey: "NEW", label: "New" },
                            { stageKey: "CONTACTED", label: "Contacted" },
                            { stageKey: "INTERESTED", label: "Interested" },
                            { stageKey: "TEST_DRIVE", label: "Test Drive" },
                            { stageKey: "NEGOTIATION", label: "Negotiation" },
                            { stageKey: "RESERVED", label: "Reserved" },
                            { stageKey: "WON", label: "Won" },
                            { stageKey: "LOST", label: "Lost" },
                          ]
                      ).map((s: { stageKey: string; label: string }) => (
                        <SelectItem key={s.stageKey} value={s.stageKey}>
                          {translatePipelineStageLabel(s.label, locale)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="source"
              render={({ field }) => (
                <FormItem className="md:col-span-2">
                  <FormLabel>
                    {t("LeadSource") || "Source"} <span aria-hidden>*</span>
                  </FormLabel>
                  {/*
                      `|| undefined` is load-bearing. Radix shows the placeholder
                      only when `value` is undefined; an empty string is treated
                      as a set value with no matching item, so the trigger renders
                      *neither* the value nor the placeholder — a blank box.

                      Source is free text written by automations, not an FK, so a
                      lead can carry "" (or no source at all) even though the form
                      schema requires one. sourceOptions above already pins an
                      unrecognised non-empty source; this covers the empty case.
                    */}
                  <Select
                    dir={locale === "ar" ? "rtl" : "ltr"}
                    onValueChange={field.onChange}
                    defaultValue={field.value || undefined}
                    value={field.value || undefined}
                  >
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue
                          placeholder={
                            t("SelectSource") || "Select lead source"
                          }
                        />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {sourceOptions.map((label: string) => (
                        <SelectItem key={label} value={label}>
                          {translateLeadSourceLabel(label, locale)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="notes"
              render={({ field }) => (
                <FormItem className="md:col-span-2">
                  <FormLabel>{t("Notes") || "Notes"}</FormLabel>
                  <FormControl>
                    <Textarea
                      dir="auto"
                      rows={2}
                      placeholder={
                        t("NotesPlaceholder") ||
                        "Customer preferences, budget, etc."
                      }
                      {...field}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>
          {activeOrgId && (
            <CustomFieldsSection
              orgId={activeOrgId}
              entityType="lead"
              entityId={lead?._id}
              onChange={setCustomFieldValues}
            />
          )}
          {existingOpenLead && (
            <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800">
              {t("ExistingOpenLeadWarning") ||
                "This customer already has an open lead in the pipeline."}
            </div>
          )}
          {lead?.stage === "WON" && linkedSale && (
            <div className="rounded-md border border-green-300 bg-green-50 px-3 py-2 text-sm text-green-800">
              {t("ConvertedToSale") || "Converted to Sale"} —{" "}
              {linkedSale.salePrice?.toLocaleString("en-US", {
                maximumFractionDigits: 20,
              })}{" "}
              {t("JOD")} {t("OnDate") || "on"}{" "}
              {new Date(linkedSale.saleDate).toLocaleDateString(
                locale === "ar" ? "ar" : "en-US",
              )}
            </div>
          )}
          {activeOrgId && lead && (
            <details className="border-t pt-4">
              <summary className="cursor-pointer text-sm font-medium mb-3">
                {t("ActivityTrail") || "Activity Trail"}
              </summary>
              <LeadActivityTrail
                orgId={activeOrgId}
                leadId={lead._id}
                canAddUpdates={!lead.isDeleted}
              />
            </details>
          )}
        </form>
      </Form>
    </ActionDialog>
  );
}
