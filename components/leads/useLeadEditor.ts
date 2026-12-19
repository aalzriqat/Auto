import {addressLabel} from "./leadDisplay";
import { useMemo, useState } from "react";
import { useMutation, useQuery, usePaginatedQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { toast } from "@/components/ui/sonner";
import type { SearchableSelectOption } from "@/components/ui/searchable-select";
import type { LeadFormValues, LeadDialogProps } from "./lead.schema";
import { useSaveCustomFieldValues } from "@/components/custom-fields/CustomFieldsSection";
import { getCodedErrorMessage } from "@/lib/errors";
import { usePermissions } from "@/hooks/use-permissions";
/**
 * Pins a lead's stored value into a dropdown's option list when it isn't
 * already there.
 *
 * A lead's value legitimately falls outside these lists all the time: the
 * social and marketplace automations write sources like "Facebook DM" that
 * nobody configured under Settings, the customer or salesperson may sit past
 * the 100-row page these dropdowns load, and a lead can point at a vehicle
 * that has since been sold (the vehicle query only asks for AVAILABLE).
 * Both Select implementations resolve their display label by looking the
 * value up in `options` and fall back to the placeholder on a miss — so an
 * unpinned value renders as "Select customer" on a lead that plainly has one.
 */
function withCurrentOption(
  options: SearchableSelectOption[],
  current: SearchableSelectOption | null,
): SearchableSelectOption[] {
  if (!current?.value || current.value === "none") return options;
  if (options.some((o) => o.value === current.value)) return options;
  return [current, ...options];
}

function getCurrentCustomerOption(
  lead: LeadDialogProps["lead"],
  defaultCustomer: Doc<"customers"> | null | undefined,
  unknownLabel: string,
): SearchableSelectOption | null {
  if (lead) {
    return {
      value: lead.customerId as string,
      label:
        lead.customerName ||
        (lead.customer
          ? `${lead.customer.firstName} ${lead.customer.lastName}`
          : "") ||
        unknownLabel,
      subLabel:
        lead.phone ||
        lead.customer?.phone ||
        addressLabel(lead.email || lead.customer?.email) ||
        undefined,
    };
  }

  if (defaultCustomer) {
    return {
      value: defaultCustomer._id as string,
      label: `${defaultCustomer.firstName} ${defaultCustomer.lastName}`,
      subLabel: defaultCustomer.phone || addressLabel(defaultCustomer.email),
    };
  }

  return null;
}

export function getLeadFormDefaults(
  lead: LeadDialogProps["lead"],
  defaultCustomerId: Id<"customers"> | null | undefined,
): LeadFormValues {
  if (lead) {
    return {
      customerId: lead.customerId,
      vehicleId: lead.vehicleId || "",
      assignedUserId: lead.assignedUserId || "",
      source: lead.source,
      stage: lead.stage,
      notes: lead.notes || "",
    };
  }

  return {
    customerId: defaultCustomerId ?? "",
    vehicleId: "",
    assignedUserId: "",
    source: "Walk-in",
    stage: "NEW",
    notes: "",
  };
}

interface LeadSubmissionOptions {
  activeOrgId: Id<"organizations"> | null;
  lead: LeadDialogProps["lead"];
  customFieldValues: Record<string, string>;
  onOpenChange: (open: boolean) => void;
}

export function useLeadSubmission({
  activeOrgId,
  lead,
  customFieldValues,
  onOpenChange,
}: Readonly<LeadSubmissionOptions>) {
  const { t } = useLanguage();
  const createLead = useMutation(api.leads.create);
  const updateLead = useMutation(api.leads.update);
  const saveCustomFields = useSaveCustomFieldValues();
  const [isSubmitting, setIsSubmitting] = useState(false);

  const onSubmit = async (values: LeadFormValues) => {
    if (!activeOrgId) return;
    setIsSubmitting(true);
    try {
      const payload = {
        customerId: values.customerId as Id<"customers">,
        vehicleId:
          values.vehicleId && values.vehicleId !== "none"
            ? (values.vehicleId as Id<"vehicles">)
            : undefined,
        assignedUserId:
          values.assignedUserId && values.assignedUserId !== "none"
            ? (values.assignedUserId as Id<"users">)
            : undefined,
        source: values.source,
        stage: values.stage,
        notes: values.notes || undefined,
      };

      if (lead) {
        await updateLead({ orgId: activeOrgId, leadId: lead._id, ...payload });
        await saveCustomFields(
          activeOrgId,
          "lead",
          lead._id,
          customFieldValues,
        );
        toast.success(t("LeadUpdatedSuccess") || "Lead updated successfully");
      } else {
        const newId = await createLead({ orgId: activeOrgId, ...payload });
        if (newId)
          await saveCustomFields(activeOrgId, "lead", newId, customFieldValues);
        toast.success(t("LeadAddedSuccess") || "Lead created successfully");
      }
      onOpenChange(false);
    } catch (error) {
      toast.error(getCodedErrorMessage(error, t) ?? t("LeadSaveError"));
    } finally {
      setIsSubmitting(false);
    }
  };

  return { isSubmitting, onSubmit };
}

interface LeadDropdownOptions {
  activeOrgId: Id<"organizations"> | null;
  lead: LeadDialogProps["lead"];
  defaultCustomerId: Id<"customers"> | null | undefined;
}

export function useLeadDropdownOptions({
  activeOrgId,
  lead,
  defaultCustomerId,
}: Readonly<LeadDropdownOptions>) {
  const { t, locale } = useLanguage();
  const { hasPermission } = usePermissions();
  const canViewLeadSources = hasPermission("view:leads");
  const canViewCustomers = hasPermission("view:customers");
  const canViewVehicles = hasPermission("view:vehicles");
  const canViewUsers = hasPermission("view:users");
  const localeCode = locale === "ar" ? "ar-JO-u-nu-latn" : "en-US";
  const [customerSearch, setCustomerSearch] = useState("");
  const customerSelectorOptions = useQuery(
    api.customers.selectorOptions,
    activeOrgId && canViewCustomers
      ? { orgId: activeOrgId, search: customerSearch }
      : "skip",
  );
  const defaultCustomer = useQuery(
    api.customers.get,
    activeOrgId && canViewCustomers && defaultCustomerId && !lead
      ? { orgId: activeOrgId, customerId: defaultCustomerId }
      : "skip",
  );
  const vehicles = useQuery(
    api.vehicles.listAll,
    activeOrgId && canViewVehicles
      ? { orgId: activeOrgId, status: "AVAILABLE", includeReserved: true }
      : "skip",
  );
  const dynamicLeadSources = useQuery(
    api.orgLeadSources.listForLeads,
    activeOrgId && canViewLeadSources ? { orgId: activeOrgId } : "skip",
  );
  const pipelineStages = useQuery(
    api.orgPipelineStages.list,
    activeOrgId ? { orgId: activeOrgId } : "skip",
  );
  const { results: memberships } = usePaginatedQuery(
    api.memberships.list,
    activeOrgId && canViewUsers ? { orgId: activeOrgId } : "skip",
    { initialNumItems: 100 },
  );

  const vehicleOptions = useMemo(
    () =>
      withCurrentOption(
        vehicles?.map((vehicle: Doc<"vehicles">) => {
          const reservationSuffix =
            vehicle.status === "RESERVED"
              ? ` · ${t("ReservedPendingDeal")}`
              : "";
          return {
            value: vehicle._id as string,
            label: `${vehicle.year} ${vehicle.make} ${vehicle.model}`,
            subLabel: `${vehicle.vin} · ${vehicle.sellingPrice?.toLocaleString(localeCode, { maximumFractionDigits: 20 }) ?? "—"} ${t("JOD")}${reservationSuffix}`,
          };
        }) ?? [],
        lead?.vehicleId
          ? {
              value: lead.vehicleId as string,
              label:
                lead.vehicleSummary ||
                (lead.vehicle
                  ? `${lead.vehicle.year} ${lead.vehicle.make} ${lead.vehicle.model}`
                  : "") ||
                t("Unknown") ||
                "Unknown vehicle",
            }
          : null,
      ),
    [vehicles, lead, localeCode, t],
  );

  const assigneeOptions = useMemo(
    () =>
      withCurrentOption(
        memberships?.map((membership) => ({
          value: membership.userId as string,
          label: membership.userName,
          subLabel: membership.roleName || undefined,
        })) ?? [],
        lead?.assignedUserId
          ? {
              value: lead.assignedUserId as string,
              label:
                lead.assignedUserName ||
                lead.assignedUser?.name ||
                lead.assignedUser?.email ||
                t("Unknown") ||
                "Unknown user",
            }
          : null,
      ),
    [memberships, lead, t],
  );

  const sourceOptions = useMemo(() => {
    const configured =
      dynamicLeadSources === null
        ? [
            "Walk-in",
            "Website",
            "Facebook",
            "Instagram",
            "Referral",
            "Phone",
            "Other",
          ]
        : (dynamicLeadSources?.map((source) => source.label) ?? []);

    return lead?.source && !configured.includes(lead.source)
      ? [lead.source, ...configured]
      : configured;
  }, [dynamicLeadSources, lead]);

  const customerOptions = useMemo(
    () =>
      withCurrentOption(
        customerSelectorOptions?.map((customer) => ({
          value: customer._id as string,
          label: `${customer.firstName} ${customer.lastName}`,
          subLabel: customer.phone || addressLabel(customer.email),
        })) ?? [],
        getCurrentCustomerOption(
          lead,
          defaultCustomer,
          t("Unknown") || "Unknown customer",
        ),
      ),
    [customerSelectorOptions, defaultCustomer, lead, t],
  );

  return {
    assigneeOptions,
    customerOptions,
    canViewCustomers,
    canViewVehicles,
    canViewUsers,
    pipelineStages,
    setCustomerSearch,
    sourceOptions,
    vehicleOptions,
  };
}
