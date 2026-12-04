"use client";

import { useEffect } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Loader2, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { dateInputToMs } from "@/components/accounting/AccountingTabShared";
import {
  registerExpectedPaymentSchema,
  type RegisterExpectedPaymentFormValues,
} from "./expectedPayment.schema";

export type ExpectedPaymentMethod = "CASH" | "INTERNAL_INSTALLMENT" | "CHEQUE" | "BANK_TRANSFER";

/** yyyy-mm-dd for today from local date parts — toISOString() is UTC and can be off by a day near midnight. */
function todayLocalInput(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

type RegisterExpectedPaymentDialogProps = {
  open: boolean;
  disabled: boolean;
  submitting: boolean;
  /**
   * Whether this dialog owns its own opener.
   *
   * The review dialog stacks its actions as a column of buttons, so the trigger
   * belongs to the dialog. The deal cockpit opens it from the next-step block
   * instead — the button there is the one the stage rail names — and a second
   * trigger rendered inside the cockpit would be an orphan button under the
   * page's own action.
   */
  withTrigger?: boolean;
  /**
   * Whether the finance-company cheque is offered. A cheque here is the finance company's cheque, and the server
   * refuses one on a deal without a finance company (registerExpectedPayment), so a cash deal passes false. Defaults
   * to true: every financed caller keeps all four methods. Precedent: ResolveGapDialog's `allowFinanceCompany`.
   */
  allowCheque?: boolean;
  /** Shown above the form when a submit was refused, alongside the toast. */
  error?: string | null;
  t: (key: string) => string;
  onOpenChange: (open: boolean) => void;
  onConfirm: (values: {
    method: ExpectedPaymentMethod;
    expectedDate: number;
    chequeDetails?: { bank: string; chequeNumber: string };
    faceAmount?: string;
  }) => void;
};

/** Registers cash/in-house-installment/cheque/bank-transfer as the expected settlement, before finalizeDeal. */
export function RegisterExpectedPaymentDialog({
  open,
  disabled,
  submitting,
  withTrigger = true,
  allowCheque = true,
  error = null,
  t,
  onOpenChange,
  onConfirm,
}: Readonly<RegisterExpectedPaymentDialogProps>) {
  const form = useForm<RegisterExpectedPaymentFormValues>({
    resolver: zodResolver(registerExpectedPaymentSchema),
    defaultValues: {
      method: "BANK_TRANSFER",
      expectedDate: todayLocalInput(),
      bank: "",
      chequeNumber: "",
      faceAmount: "",
    },
  });

  const method = form.watch("method");

  useEffect(() => {
    if (method !== "CHEQUE") {
      form.clearErrors(["bank", "chequeNumber", "faceAmount"]);
    }
  }, [method, form]);

  function handleOpenChange(nextOpen: boolean) {
    onOpenChange(nextOpen);
    if (!nextOpen) form.reset();
  }

  function onSubmit(values: RegisterExpectedPaymentFormValues) {
    onConfirm({
      method: values.method,
      expectedDate: dateInputToMs(values.expectedDate),
      chequeDetails:
        values.method === "CHEQUE"
          ? { bank: values.bank ?? "", chequeNumber: values.chequeNumber ?? "" }
          : undefined,
      faceAmount: values.method === "CHEQUE" ? values.faceAmount?.trim() : undefined,
    });
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      {withTrigger && (
        <DialogTrigger asChild>
          <Button variant="outline" className="border-indigo-500/40 text-indigo-600 hover:bg-indigo-500/10" disabled={disabled}>
            <Wallet className="h-4 w-4 me-2" />
            {t("RegisterExpectedPayment")}
          </Button>
        </DialogTrigger>
      )}
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("RegisterExpectedPayment")}</DialogTitle>
          <DialogDescription>{t("RegisterExpectedPaymentDesc")}</DialogDescription>
        </DialogHeader>

        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-3">
            <FormField
              control={form.control}
              name="method"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("PaymentMethodLabel")}</FormLabel>
                  <Select onValueChange={field.onChange} defaultValue={field.value} value={field.value}>
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      <SelectItem value="CASH">{t("PaymentMethodCash")}</SelectItem>
                      <SelectItem value="INTERNAL_INSTALLMENT">{t("PaymentMethodInternalInstallment")}</SelectItem>
                      {allowCheque && <SelectItem value="CHEQUE">{t("PaymentMethodCheque")}</SelectItem>}
                      <SelectItem value="BANK_TRANSFER">{t("PaymentMethodBankTransfer")}</SelectItem>
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="expectedDate"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("ExpectedPaymentDateLabel")}</FormLabel>
                  <FormControl>
                    <Input type="date" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            {method === "CHEQUE" && (
              <>
                <FormField
                  control={form.control}
                  name="bank"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("Bank")}</FormLabel>
                      <FormControl>
                        <Input {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="chequeNumber"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("ChequeNumber")}</FormLabel>
                      <FormControl>
                        <Input {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="faceAmount"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("FcChequeFaceLabel")}</FormLabel>
                      <FormControl>
                        <Input {...field} inputMode="decimal" dir="ltr" autoComplete="off" />
                      </FormControl>
                      <p className="text-xs text-muted-foreground">{t("FcChequeFaceHelp")}</p>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </>
            )}

            {/* The server's refusal, kept on the form that caused it. A toast
                is gone by the time the operator looks back at the fields. */}
            {error && (
              <p role="alert" className="text-sm font-medium text-destructive">
                {error}
              </p>
            )}

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => handleOpenChange(false)}>
                {t("Cancel")}
              </Button>
              <Button
                type="submit"
                disabled={submitting}
                className="bg-indigo-600 hover:bg-indigo-700 text-white"
              >
                {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                {t("Confirm")}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
