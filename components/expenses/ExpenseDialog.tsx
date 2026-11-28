"use client";

import { useState, useEffect, useRef } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { useQuery, useMutation, usePaginatedQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { Doc, Id } from "@/convex/_generated/dataModel";
import { useOrg } from "@/components/providers/OrgProvider";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { useMoneyDisplay } from "@/hooks/useMoneyDisplay";
import { toast } from "@/components/ui/sonner";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { Checkbox } from "@/components/ui/checkbox";
import { PaymentMethodSelect, type PaymentMethod } from "@/components/payments/PaymentMethodSelect";
import { CostBearerSelect } from "@/components/expenses/CostBearerSelect";
import { useCommandIdentity } from "@/hooks/useCommandIdentity";
import { getLocalizedErrorMessage, isConvexError } from "@/lib/errors";
import { SupplierSelect } from "@/components/suppliers/SupplierSelect";
import { expenseSchema, ExpenseFormValues, ExpenseDialogProps } from "./expense.schema";
import { newExpenseFormValues } from "./newExpenseFormValues";
import { ExpenseAssistantNotice, focusAssistantNotice } from "./ExpenseAssistantNotice";

/** One create-expense intent per dialog session. */
const CREATE_EXPENSE_INTENT = "create-expense";

export function ExpenseDialog({ open, onOpenChange, expense, assistantProposal }: ExpenseDialogProps) {
  const commandId = useCommandIdentity();
  const uncertainSubmission = useRef<ExpenseFormValues | null>(null);
  const lastOfferedBank = useRef<{ id: string; name: string; currency: string } | null>(null);
  // Closing the dialog ends the intent. Without this, reopening it to record a
  // DIFFERENT expense would reuse the previous identity and be refused as a
  // fingerprint conflict instead of recording a new one.
  useEffect(() => {
    if (!open) {
      commandId.retire(CREATE_EXPENSE_INTENT);
      uncertainSubmission.current = null;
      lastOfferedBank.current = null;
    }
  }, [open, commandId]);
  const { activeOrgId } = useOrg();
  const { t } = useLanguage();
  const money = useMoneyDisplay();

  const availableVehicles = useQuery(
    api.vehicles.listAll,
    activeOrgId ? { orgId: activeOrgId, status: "AVAILABLE" } : "skip"
  );
  const { results: memberships } = usePaginatedQuery(
    api.memberships.list,
    activeOrgId ? { orgId: activeOrgId } : "skip",
    { initialNumItems: 100 }
  );

  const createExpense = useMutation(api.expenses.create);
  const updateExpense = useMutation(api.expenses.update);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const form = useForm<ExpenseFormValues>({
    resolver: zodResolver(expenseSchema as any),
    defaultValues: {
      title: "",
      amount: 0,
      taxAmount: 0,
      date: new Date().toISOString().split('T')[0],
      category: "OTHER",
      vehicleId: "none",
      status: "PAID",
      vendor: "", vendorSupplierId: "",
      payerId: "none",
      paymentMethod: "CASH",
      bankAccountId: "",
      notes: "",
      isPrepaid: false,
      amortizationMonths: undefined,
      amortizationStartDate: "",
      costBearer: "SHOWROOM",
    },
  });
  const paymentStatus = form.watch("status");
  const paymentMethod = form.watch("paymentMethod");
  const bankAccountId = form.watch("bankAccountId") ?? "";
  const needsBank = paymentStatus === "PAID" && paymentMethod !== "CASH";
  const bankOptions = useQuery(
    api.expenses.listPaymentBankOptions,
    needsBank && activeOrgId ? { orgId: activeOrgId } : "skip"
  );
  const offeredBank = bankOptions?.banks.find((bank) => bank._id === bankAccountId);
  useEffect(() => {
    if (offeredBank) {
      lastOfferedBank.current = { id: offeredBank._id, name: offeredBank.name, currency: offeredBank.currency };
    }
  }, [offeredBank]);
  const isPrepaid = form.watch("isPrepaid");
  const expenseDateValue = form.watch("date");
  const selectedVehicleId = form.watch("vehicleId");
  const costBearer = form.watch("costBearer");

  // SCRUM-389: the bearer choice exists only for a supplier's (SOURCED) car.
  // An existing supplier-borne expense keeps showing it even if its car is no
  // longer in the AVAILABLE list this dialog loads.
  const selectedVehicle = availableVehicles?.find((v: Doc<"vehicles">) => v._id === selectedVehicleId);
  const showCostBearer = selectedVehicle?.sourceType === "SOURCED" || expense?.costBearer === "SUPPLIER";
  // Immutable once PAID — the server refuses the change; the control says so first.
  const paidExpenseLocked = !!expense && (expense.status ?? "PAID") === "PAID";
  // The server resolves this link again. An unavailable vehicle also cannot
  // prove a supplier here, including older pending expenses outside this list.
  const supplierIdentityUnavailable = !selectedVehicle?.sourcedSupplierId;
  const isSupplierBorne = showCostBearer && costBearer === "SUPPLIER";

  useEffect(() => {
    if (!showCostBearer && form.getValues("costBearer") !== "SHOWROOM") {
      form.setValue("costBearer", "SHOWROOM");
    }
  }, [showCostBearer, form]);

  useEffect(() => {
    if (expense && open) {
      const date = new Date(expense.date);
      form.reset({
        title: expense.title,
        amount: expense.amount,
        taxAmount: expense.taxAmount || 0,
        date: date.toISOString().split('T')[0],
        category: expense.category as any,
        vehicleId: expense.vehicleId || "none",
        status: expense.status || "PAID",
        vendor: expense.vendor || "", vendorSupplierId: expense.vendorSupplierId ?? "",
        payerId: expense.payerId || "none",
        paymentMethod: (expense.paymentMethod || "CASH") as PaymentMethod,
        bankAccountId: expense.bankAccountId ?? "",
        notes: expense.notes || "",
        isPrepaid: expense.isPrepaid ?? false,
        amortizationMonths: expense.amortizationMonths ?? undefined,
        amortizationStartDate: expense.amortizationStartDate
          ? new Date(expense.amortizationStartDate).toISOString().split('T')[0]
          : "",
        costBearer: expense.costBearer ?? "SHOWROOM",
      });
    } else if (open && !expense) {
      // The create defaults; a form opened from the assistant starts from its proposal (SCRUM-1039).
      form.reset(newExpenseFormValues(assistantProposal));
    }
  }, [expense, open, form, assistantProposal]);

  const onSubmit = async (values: ExpenseFormValues) => {
    if (!activeOrgId) return;
    if (uncertainSubmission.current && JSON.stringify(values) !== JSON.stringify(uncertainSubmission.current)) {
      toast.error(t("ExpenseRetrySameDetails" as any));
      return;
    }
    const retryingUncertainSubmission = uncertainSubmission.current !== null;
    const bankPayment = values.status === "PAID" && values.paymentMethod !== "CASH";
    const unchangedPaidExpense = !!expense && (expense.status ?? "PAID") === "PAID" &&
      values.paymentMethod === (expense.paymentMethod ?? "CASH") &&
      (values.bankAccountId ?? "") === (expense.bankAccountId ?? "");
    const canUseBank = bankOptions !== undefined && bankOptions.truncated !== true &&
      bankOptions.banks.some((bank) => bank._id === values.bankAccountId);
    if (bankPayment && !unchangedPaidExpense && !retryingUncertainSubmission && (!values.bankAccountId || !canUseBank)) {
      toast.error(t("ServerError_EXPENSE_BANK_INVALID" as any));
      return;
    }
    setIsSubmitting(true);
    try {
      const parsedDate = new Date(values.date).getTime();
      const parsedVehicleId = values.vehicleId === "none" ? undefined : (values.vehicleId as Id<"vehicles">);
      const parsedPayerId = values.payerId === "none" ? undefined : (values.payerId as Id<"users">);
      // null (distinct from undefined) means "explicitly cleared" — only
      // meaningful on update, where it tells the server to unset a
      // previously-stored value rather than leave it untouched.
      const parsedAmortizationStartDate: number | null | undefined = values.isPrepaid
        ? values.amortizationStartDate
          ? new Date(values.amortizationStartDate).getTime()
          : null
        : undefined;

      if (expense) {
        // The server is the authority on whether this is actually allowed:
        // convex/expenses.ts's update() rejects any paymentMethod change once
        // the expense has real accounting exposure ("Posted expenses are
        // locked..."). Gating it here too just silently dropped a
        // user-entered value instead of surfacing that error.
        await updateExpense({
          orgId: activeOrgId,
          expenseId: expense._id,
          title: values.title,
          amount: values.amount,
          // 0 must reach the server: omitting it keeps the stored VAT, which
          // blocks switching a PENDING expense to a SUPPLIER bearer.
          taxAmount: values.taxAmount ?? 0,
          date: values.date === new Date(expense.date).toISOString().split("T")[0] ? undefined : parsedDate,
          category: values.category as any,
          vehicleId: parsedVehicleId === expense.vehicleId ? undefined : parsedVehicleId ?? null,
          status: values.status,
          vendor: values.vendor, vendorSupplierId: isSupplierBorne && values.vendorSupplierId ? values.vendorSupplierId as Id<"suppliers"> : undefined,
          payerId: parsedPayerId === undefined ? null : parsedPayerId,
          paymentMethod: values.status === "PAID" && !unchangedPaidExpense ? values.paymentMethod : undefined,
          bankAccountId: unchangedPaidExpense ? undefined : bankPayment ? values.bankAccountId as Id<"bankAccounts"> : null,
          notes: values.notes,
          isPrepaid: values.isPrepaid ?? false,
          amortizationMonths: values.isPrepaid ? values.amortizationMonths : undefined,
          amortizationStartDate: parsedAmortizationStartDate,
          // Sent only when it actually changes, so an ordinary edit of a paid
          // expense never trips the bearer's immutability.
          costBearer:
            (values.costBearer ?? "SHOWROOM") !== (expense.costBearer ?? "SHOWROOM")
              ? values.costBearer
              : undefined,
        });
        toast.success(t("ExpenseUpdatedSuccess" as any));
      } else {
        // One intent per dialog session: stable while the dialog is open, so a
        // failed submit retried from the same form is the SAME command, and
        // retired when the dialog closes so the next expense is a new one.
        await createExpense({
          idempotencyKey: commandId.for(CREATE_EXPENSE_INTENT),
          orgId: activeOrgId,
          title: values.title,
          amount: values.amount,
          taxAmount: values.taxAmount || undefined,
          date: parsedDate,
          category: values.category as any,
          vehicleId: parsedVehicleId,
          status: values.status,
          vendor: values.vendor, vendorSupplierId: isSupplierBorne && values.vendorSupplierId ? values.vendorSupplierId as Id<"suppliers"> : undefined,
          payerId: parsedPayerId,
          paymentMethod: values.status === "PAID" ? values.paymentMethod : undefined,
          bankAccountId: bankPayment ? values.bankAccountId as Id<"bankAccounts"> : undefined,
          notes: values.notes,
          isPrepaid: values.isPrepaid ?? false,
          amortizationMonths: values.isPrepaid ? values.amortizationMonths : undefined,
          // create's schema has no concept of "clearing" a field that doesn't
          // exist yet — null only means something on update.
          amortizationStartDate: parsedAmortizationStartDate ?? undefined,
          costBearer: isSupplierBorne ? "SUPPLIER" : undefined,
        });
        toast.success(t("ExpenseRecordedSuccess" as any));
      }
      onOpenChange(false);
    } catch (error) {
      if (isConvexError(error)) {
        if (!expense) {
          commandId.retire(CREATE_EXPENSE_INTENT);
        }
        uncertainSubmission.current = null;
      } else {
        uncertainSubmission.current = values;
      }
      toast.error(getLocalizedErrorMessage(error, t));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl max-h-[90dvh] overflow-y-auto" onOpenAutoFocus={!expense && assistantProposal ? focusAssistantNotice : undefined}>
        <DialogHeader>
          <DialogTitle>{expense ? t("EditExpense" as any) : t("RecordExpense" as any)}</DialogTitle>
          <DialogDescription>
            {expense
              ? t("UpdateExpenseDetails" as any)
              : t("LogNewExpense" as any)}
            {!expense && assistantProposal && <ExpenseAssistantNotice proposal={assistantProposal} />}
          </DialogDescription>
        </DialogHeader>

        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <FormField
                control={form.control}
                name="title"
                render={({ field }) => (
                  <FormItem className="md:col-span-2">
                    <FormLabel>{t("TitleDesc" as any)} <span className="text-red-500">*</span></FormLabel>
                    <FormControl>
                      <Input placeholder="e.g. Brake pad replacement" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="amount"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("Amount" as any)} ({money.label}) <span className="text-red-500">*</span></FormLabel>
                    <FormControl>
                      <Input type="number" step="0.01" placeholder="250" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="taxAmount"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("VatAmount" as any)} ({t("Optional" as any)})</FormLabel>
                    <FormControl>
                      <Input type="number" step="0.01" placeholder="0" disabled={isSupplierBorne} {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="date"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("Date" as any)} <span className="text-red-500">*</span></FormLabel>
                    <FormControl>
                      <Input type="date" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="category"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("Category" as any)}</FormLabel>
                    <Select onValueChange={field.onChange} defaultValue={field.value} value={field.value}>
                      <FormControl>
                        <SelectTrigger>
                          <SelectValue placeholder={t("SelectCategory" as any)} />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="REPAIR">{t("Repair" as any)}</SelectItem>
                        <SelectItem value="MAINTENANCE">{t("Maintenance" as any)}</SelectItem>
                        <SelectItem value="DETAILING">{t("Detailing" as any)}</SelectItem>
                        <SelectItem value="TRANSPORT">{t("Transport" as any)}</SelectItem>
                        <SelectItem value="MARKETING">{t("Marketing" as any)}</SelectItem>
                        <SelectItem value="OFFICE">{t("Office" as any)}</SelectItem>
                        <SelectItem value="RENT">{t("Rent" as any)}</SelectItem>
                        <SelectItem value="UTILITIES">{t("Utilities" as any)}</SelectItem>
                        <SelectItem value="SALARIES">{t("Salaries" as any)}</SelectItem>
                        <SelectItem value="FEES">{t("ProfessionalFees" as any)}</SelectItem>
                        <SelectItem value="OTHER">{t("Other" as any)}</SelectItem>
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="vehicleId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("AssociatedVehicle" as any)}</FormLabel>
                    <FormControl>
                      <SearchableSelect
                        value={field.value}
                        onValueChange={field.onChange}
                        placeholder={t("SelectVehicle" as any)}
                        noneLabel={t("GeneralNoVehicle" as any)}
                        options={availableVehicles?.map((v: Doc<"vehicles">) => ({
                          value: v._id,
                          label: `${v.year} ${v.make} ${v.model}`,
                          subLabel: (v.vin ?? "").slice(-6),
                        })) ?? []}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              {showCostBearer && (
                <FormField
                  control={form.control}
                  name="costBearer"
                  render={({ field }) => (
                    <FormItem className="md:col-span-2">
                      <FormLabel>{t("CostBearerLabel" as any)}</FormLabel>
                      <CostBearerSelect
                        t={t}
                        testId="expense-cost-bearer"
                        value={field.value ?? "SHOWROOM"}
                        disabled={paidExpenseLocked}
                        supplierDisabled={supplierIdentityUnavailable}
                        onValueChange={(value) => {
                          field.onChange(value);
                          // A supplier-borne cost carries no VAT and is never
                          // prepaid; clear both rather than let the server refuse.
                          if (value === "SUPPLIER") {
                            form.setValue("taxAmount", 0);
                            form.setValue("isPrepaid", false);
                            form.setValue("amortizationMonths", undefined);
                          }
                        }}
                      />
                      <p className="text-xs text-muted-foreground">
                        {costBearerHint(t, paidExpenseLocked, supplierIdentityUnavailable, isSupplierBorne)}
                      </p>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              )}

              <FormField
                control={form.control}
                name="status"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("PaymentStatus" as any)}</FormLabel>
                    <Select onValueChange={field.onChange} defaultValue={field.value} value={field.value}>
                      <FormControl>
                        <SelectTrigger>
                          <SelectValue placeholder={t("SelectStatus" as any)} />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="PAID">{t("Paid" as any)}</SelectItem>
                        <SelectItem value="PENDING">{t("Pending" as any)}</SelectItem>
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />

              {isSupplierBorne ? (
                <ExpensePartyFields form={form} orgId={activeOrgId} locked={paidExpenseLocked} bearerName={selectedVehicle?.sourcedFromName} />
              ) : (
              <FormField
                control={form.control}
                name="vendor"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("VendorPayee" as any)}</FormLabel>
                    <FormControl>
                      <Input placeholder="e.g. Joe's Repair Shop" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              )}

              {paymentStatus === "PAID" && (
                <FormField
                  control={form.control}
                  name="paymentMethod"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("PaymentMethodLabel" as any)}</FormLabel>
                      <FormControl>
                        {paidExpenseLocked ? (
                          <p className="rounded-md border border-input px-3 py-2 text-sm">
                            {t(`PaymentMethod_${field.value}` as any)}
                          </p>
                        ) : (
                          <PaymentMethodSelect
                            t={t as any}
                            value={field.value as PaymentMethod}
                            onValueChange={field.onChange}
                          />
                        )}
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              )}

              {needsBank && paidExpenseLocked && (
                <div className="md:col-span-2 space-y-1">
                  <p className="text-sm font-medium">{t("ExpenseBankLabel" as any)}</p>
                  <p className="text-sm" role="status">
                    {offeredBank
                      ? <><bdi>{offeredBank.name}</bdi> · {offeredBank.currency}</>
                      : t(expense?.bankAccountId ? "ExpenseBankPreviouslyRecorded" as any : "ExpenseBankHistoricalMissing" as any)}
                  </p>
                  <p className="text-xs text-muted-foreground">{t("ExpenseBankLocked" as any)}</p>
                </div>
              )}

              {needsBank && !paidExpenseLocked && (
                <FormField
                  control={form.control}
                  name="bankAccountId"
                  render={({ field }) => (
                    <FormItem className="md:col-span-2">
                      <FormLabel>{t("ExpenseBankLabel" as any)}</FormLabel>
                      <Select
                        value={offeredBank?._id ?? ""}
                        onValueChange={field.onChange}
                        disabled={bankOptions === undefined || bankOptions.truncated || bankOptions.banks.length === 0 || isSubmitting}
                      >
                        <FormControl>
                          <SelectTrigger aria-label={t("ExpenseBankLabel" as any)}>
                            <SelectValue placeholder={t("ExpenseBankChoose" as any)} />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          {(bankOptions?.banks ?? []).map((bank) => (
                            <SelectItem key={bank._id} value={bank._id}>
                              <bdi>{bank.name}</bdi> · {bank.currency}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {bankOptions?.truncated && <p role="alert" className="text-xs text-amber-700 dark:text-amber-300">{t("ExpenseBankTooMany" as any)}</p>}
                      {uncertainSubmission.current?.bankAccountId === bankAccountId && !offeredBank && lastOfferedBank.current?.id === bankAccountId && (
                        <p role="status" className="text-xs text-muted-foreground">
                          {t("ExpenseRetryBank" as any)} <bdi>{lastOfferedBank.current.name}</bdi> · {lastOfferedBank.current.currency}
                        </p>
                      )}
                      {bankOptions && !bankOptions.truncated && bankOptions.banks.length === 0 && <p role="alert" className="text-xs text-amber-700 dark:text-amber-300">{t("ExpenseBankUnavailable" as any)}</p>}
                      <FormMessage />
                    </FormItem>
                  )}
                />
              )}

              <FormField
                control={form.control}
                name="payerId"
                render={({ field }) => (
                  <FormItem className="md:col-span-2">
                    <FormLabel>{t("PaidByPerson" as any)}</FormLabel>
                    <FormControl>
                      <SearchableSelect
                        value={field.value}
                        onValueChange={field.onChange}
                        placeholder={t("SelectTeamMember" as any)}
                        noneLabel={t("NotSpecified" as any)}
                        options={memberships?.map((m) => ({
                          value: m.userId,
                          label: m.userName,
                          subLabel: m.roleName || undefined,
                        })) ?? []}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              {paymentStatus === "PAID" && !isSupplierBorne && (
                <div className="md:col-span-2 rounded-md border p-3 space-y-3">
                  <FormField
                    control={form.control}
                    name="isPrepaid"
                    render={({ field }) => (
                      <FormItem className="flex flex-row items-start gap-3 space-y-0">
                        <FormControl>
                          <Checkbox
                            checked={!!field.value}
                            onCheckedChange={(checked) => {
                              const on = checked === true;
                              field.onChange(on);
                              if (!on) form.setValue("amortizationMonths", undefined);
                            }}
                          />
                        </FormControl>
                        <div className="space-y-0.5 leading-tight">
                          <FormLabel className="font-normal">{t("PrepaidExpenseLabel" as any)}</FormLabel>
                          <p className="text-xs text-muted-foreground">{t("PrepaidExpenseHint" as any)}</p>
                        </div>
                      </FormItem>
                    )}
                  />

                  {isPrepaid && (
                    <div className="flex flex-wrap gap-3">
                      <FormField
                        control={form.control}
                        name="amortizationMonths"
                        render={({ field }) => (
                          <FormItem className="max-w-[220px]">
                            <FormLabel>{t("AmortizationMonthsLabel" as any)} <span className="text-red-500">*</span></FormLabel>
                            <FormControl>
                              <Input
                                type="number"
                                min="1"
                                step="1"
                                placeholder={t("AmortizationMonthsPlaceholder" as any)}
                                value={field.value ?? ""}
                                onChange={(e) => field.onChange(e.target.value === "" ? undefined : Number(e.target.value))}
                              />
                            </FormControl>
                            <FormMessage />
                          </FormItem>
                        )}
                      />

                      <FormField
                        control={form.control}
                        name="amortizationStartDate"
                        render={({ field }) => (
                          <FormItem className="max-w-[220px]">
                            <FormLabel>{t("AmortizationStartDateLabel" as any)}</FormLabel>
                            <FormControl>
                              <Input type="date" min={expenseDateValue || undefined} {...field} />
                            </FormControl>
                            <p className="text-xs text-muted-foreground">{t("AmortizationStartDateHint" as any)}</p>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                    </div>
                  )}
                </div>
              )}

              <FormField
                control={form.control}
                name="notes"
                render={({ field }) => (
                  <FormItem className="md:col-span-2">
                    <FormLabel>{t("Notes" as any)}</FormLabel>
                    <FormControl>
                      <textarea
                        className="flex min-h-[80px] w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
                        placeholder={t("AnyExtraDetails" as any)}
                        {...field}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            <div className="flex justify-end gap-2 pt-4">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                {t("Cancel" as any)}
              </Button>
              <Button type="submit" disabled={isSubmitting}>
                {isSubmitting ? t("Saving" as any) : expense ? t("SaveChanges" as any) : t("RecordExpense" as any)}
              </Button>
            </div>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

/** The hint under the cost-bearer control, in priority order: paid lock, missing supplier link, supplier-borne. */
function costBearerHint(
  t: (key: any) => string,
  paidExpenseLocked: boolean,
  supplierIdentityUnavailable: boolean,
  isSupplierBorne: boolean,
): string | null {
  if (paidExpenseLocked) return t("CostBearerLockedHint");
  if (supplierIdentityUnavailable) return t("CostBearerSupplierLinkRequired");
  if (isSupplierBorne) return t("CostBearerSupplierHint");
  return null;
}

function ExpensePartyFields({ form, orgId, locked, bearerName }: Readonly<{
  form: ReturnType<typeof useForm<ExpenseFormValues>>;
  orgId: Id<"organizations"> | null | undefined;
  locked: boolean;
  bearerName: string | undefined;
}>) {
  const { t } = useLanguage();
  return (
    <FormField
      control={form.control}
      name="vendorSupplierId"
      render={({ field }) => (
        <FormItem className="md:col-span-2">
          <FormLabel>{t("ExpenseServicePayee")}</FormLabel>
          <FormControl>
            <SupplierSelect
              orgId={orgId}
              value={field.value}
              valueLabel={form.getValues("vendor")}
              onChange={party => {
                field.onChange(party.id);
                form.setValue("vendor", party.displayName);
              }}
              disabled={locked}
              ariaLabel={t("ExpenseServicePayee")}
            />
          </FormControl>
          <ExpenseBearerField name={bearerName} />
          <p className="text-xs text-muted-foreground">{t("ExpenseBearerExplanation")}</p>
          {locked && <p className="text-xs text-muted-foreground">{t("ExpensePayeeLocked")}</p>}
          <FormMessage />
        </FormItem>
      )}
    />
  );
}

function ExpenseBearerField({ name }: Readonly<{ name: string | undefined }>) {
  const { t } = useLanguage();
  return (
    <label className="block space-y-2">
      <span className="text-sm font-medium">{t("ExpenseBearerSupplier")}</span>
      <Input readOnly value={name || t("ExpenseBearerUnavailable")} />
    </label>
  );
}
