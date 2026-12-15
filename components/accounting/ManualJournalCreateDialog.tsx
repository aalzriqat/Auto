"use client";

import { useMemo, useState } from "react";
import { useForm, useFieldArray } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useOrg } from "@/components/providers/OrgProvider";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { toast } from "@/components/ui/sonner";
import { AlertTriangle, Loader2, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter, DialogTrigger,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { createManualJournalSchema, type ManualJournalFormValues } from "./manualJournal.schema";
import { resolveJournalCurrency } from "./manualJournalCurrency";
import { formatMinorExact, parseAmountToMinor, sumMinor, type AmountParse } from "./manualJournalAmount";
import { ManualJournalTotals } from "./ManualJournalTotals";
import { localizedAccountName } from "./journalEntryDisplay";
import { useManualJournalLookups } from "./useManualJournalLookups";
import { dateInputToUtcMs } from "@/lib/dateInput";
import { getLocalizedErrorMessage } from "@/lib/errors";
import { interpolate } from "@/lib/i18n/interpolate";

const BANK_CONTROL_KEY = "BANK_ACCOUNT";

function emptyLine() {
  return { id: crypto.randomUUID(), accountId: "", side: "DEBIT" as const, amount: "", bankAccountId: undefined as string | undefined };
}

/**
 * "New manual journal" (SCRUM-1057 D8). The screen builds a request and calls createManualJournal; it decides no money rule.
 *  - the memo is the reason (trimmed, required); the accounting date has no default and no cap at today;
 *  - every active account is listed; an account that is not for manual posting gets a warning, never a refusal;
 *  - a line on the bank control account names a bank (any active bank, whatever its currency);
 *  - the journal currency is the one the server resolves (accounts' currencyRestriction, bank currency, else the
 *    organization currency): amounts are scaled with that currency's minor-unit scale, and a mix the server would
 *    refuse is refused here first (manualJournalCurrency.ts, pinned to the server by a parity test).
 * Arrow-key and typeahead behaviour of the pickers is the shared SearchableSelect combobox (WAI-ARIA combobox + listbox).
 */
export function ManualJournalCreateDialog() {
  const { activeOrgId } = useOrg();
  const { t, locale, isRtl } = useLanguage();
  const lookups = useManualJournalLookups(activeOrgId);
  const createDraft = useMutation(api.financialAudit.createManualJournal);

  const [open, setOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const schema = useMemo(
    () =>
      createManualJournalSchema({
        accountRequired: t("ManualJournalAccountRequired"),
        amountPositive: t("ManualJournalAmountPositive"),
        memoRequired: t("ManualJournalMemoRequired"),
        dateRequired: t("ManualJournalDateRequired"),
        minLines: t("ManualJournalLinesMinTwo"),
      }),
    [t]
  );

  const accountsById = new Map(lookups.accounts.map((a) => [a._id as string, a]));
  const banksById = new Map(lookups.banks.map((b) => [b._id as string, b]));
  const accountOptions = lookups.activeAccounts.map((a) => ({
    value: a._id as string,
    label: localizedAccountName(a, locale),
    subLabel: a.allowManualPosting ? a.code : `${a.code} · ${t("ManualJournalSystemPostedTag")}`,
  }));
  // Any active bank: its currency may be the journal's currency (the server resolves it, see manualJournalCurrency.ts).
  const bankOptions = lookups.banks
    .filter((b) => b.isActive)
    .map((b) => ({ value: b._id as string, label: b.name, subLabel: [b.bankName, b.currency].filter(Boolean).join(" · ") }));

  const form = useForm<ManualJournalFormValues, unknown, ManualJournalFormValues>({
    resolver: zodResolver(schema) as never,
    // No pre-filled accounting date (D8): the user chooses the date the entry belongs to.
    defaultValues: { memo: "", accountingDate: "", lines: [emptyLine(), emptyLine()] },
  });
  const { fields, append, remove } = useFieldArray({ control: form.control, name: "lines" });
  const watchLines = form.watch("lines") ?? [];

  // The journal currency exactly as the server resolves it; a bank counts only on a bank-control line.
  const resolution = resolveJournalCurrency({
    lines: watchLines.map((l) => ({
      accountId: l?.accountId ?? "",
      bankAccountId: accountsById.get(l?.accountId ?? "")?.systemKey === BANK_CONTROL_KEY ? l?.bankAccountId : undefined,
    })),
    accountsById,
    banksById,
    // The organization's real currency or null: never a guess (useCurrency would assume JOD for a role without view:settings).
    orgCurrency: lookups.orgCurrency,
  });
  // The amounts keep the currency they were entered in. It is recorded once amounts exist and the journal's currency is
  // settled (every line has its account, and its bank on a bank-control line), and forgotten when every amount is
  // cleared. If the live resolution later differs (an account's restriction or the organization currency changed under
  // the open form, or the user changed an account), the typed text would silently be re-read in the new currency's scale:
  // Submit is blocked until the user confirms the amounts in the new currency or clears them. React's documented
  // "adjust state while rendering" pattern, guarded so it settles in one extra render.
  const [enteredCurrency, setEnteredCurrency] = useState<string | null>(null);
  const anyAmountTyped = watchLines.some((l) => String(l?.amount ?? "").trim() !== "");
  const currencySettled = watchLines.every((l) => {
    const account = accountsById.get(l?.accountId ?? "");
    return !!account && (account.systemKey !== BANK_CONTROL_KEY || !!l?.bankAccountId);
  });
  if (!anyAmountTyped && enteredCurrency !== null) setEnteredCurrency(null);
  else if (anyAmountTyped && enteredCurrency === null && resolution.ok && currencySettled) setEnteredCurrency(resolution.currency);
  const currencyDrifted = anyAmountTyped && enteredCurrency !== null && resolution.ok && resolution.currency !== enteredCurrency;
  const journalCurrency = resolution.ok ? resolution.currency : (lookups.orgCurrency ?? "");
  const scale = resolution.ok ? resolution.scale : 0;
  const currencyError = resolution.ok
    ? null
    : resolution.reason === "MIXED_CURRENCY"
      ? t("ManualJournalMixedCurrency")
      : resolution.reason === "ORG_CURRENCY_UNKNOWN"
        ? t(lookups.orgCurrencyLoading || lookups.permissionsLoading ? "ManualJournalOrgCurrencyLoading" : "ManualJournalOrgCurrencyUnknown")
        : t("ManualJournalUnsupportedCurrency");

  // Every amount is parsed from its typed text by exact string arithmetic (manualJournalAmount.ts): no floating point
  // touches the money path, and the totals and the balance check use the same integer minor units that are sent.
  const parsedLines: Array<{ side: "DEBIT" | "CREDIT"; parse: AmountParse | null }> = watchLines.map((l) => ({
    side: l?.side === "CREDIT" ? "CREDIT" : "DEBIT",
    parse: resolution.ok ? parseAmountToMinor(String(l?.amount ?? ""), scale) : null,
  }));
  const minorOf = (parse: AmountParse | null) => (parse?.ok ? parse.minor : 0);
  const totalOf = (side: "DEBIT" | "CREDIT") => sumMinor(parsedLines.filter((p) => p.side === side).map((p) => minorOf(p.parse)));
  const debitTotal = totalOf("DEBIT");
  const creditTotal = totalOf("CREDIT");
  const totalTooLarge = !debitTotal.ok || !creditTotal.ok;
  const amountMessage = (parse: AmountParse | null): string | null => {
    if (!parse || parse.ok || parse.reason === "EMPTY") return null;
    if (parse.reason === "PRECISION") return t("ManualJournalAmountPrecision");
    if (parse.reason === "TOO_LARGE") return t("ManualJournalAmountTooLarge");
    if (parse.reason === "NOT_POSITIVE") return t("ManualJournalAmountPositive");
    return t("ManualJournalAmountInvalid");
  };
  const allAmountsValid = parsedLines.every((p) => p.parse?.ok === true);
  const balanced =
    resolution.ok && allAmountsValid && debitTotal.ok && creditTotal.ok && debitTotal.minor > 0 && debitTotal.minor === creditTotal.minor;
  const shownTotal = (total: { ok: true; minor: number } | { ok: false }) =>
    total.ok && resolution.ok ? formatMinorExact(total.minor, scale, journalCurrency, isRtl ? "ar" : "en-US") : "-";

  function resetForm() {
    setEnteredCurrency(null);
    form.reset({ memo: "", accountingDate: "", lines: [emptyLine(), emptyLine()] });
  }

  async function onSubmit(values: ManualJournalFormValues) {
    if (!activeOrgId) return;
    if (!resolution.ok) return;
    // Never send amounts scaled in a currency other than the one they were entered in.
    if (currencyDrifted) return;
    if (!balanced) {
      toast.error(t("JournalOutOfBalance"));
      return;
    }
    // A bank-control line must name its bank; ask for it here so the user is not refused after submitting.
    let missingBank = false;
    values.lines.forEach((l, i) => {
      if (accountsById.get(l.accountId)?.systemKey === BANK_CONTROL_KEY && !l.bankAccountId) {
        missingBank = true;
        form.setError(`lines.${i}.bankAccountId`, { type: "required", message: t("ManualJournalBankRequired") });
      }
    });
    if (missingBank) return;
    setIsSubmitting(true);
    try {
      await createDraft({
        orgId: activeOrgId,
        memo: values.memo,
        accountingDate: dateInputToUtcMs(values.accountingDate),
        lines: values.lines.map((l) => {
          const isBank = accountsById.get(l.accountId)?.systemKey === BANK_CONTROL_KEY;
          return {
            accountId: l.accountId as Id<"chartOfAccounts">,
            ...(isBank && l.bankAccountId ? { bankAccountId: l.bankAccountId as Id<"bankAccounts"> } : {}),
            debitMinor: l.side === "DEBIT" ? minorOf(parseAmountToMinor(String(l.amount), scale)) : 0,
            creditMinor: l.side === "CREDIT" ? minorOf(parseAmountToMinor(String(l.amount), scale)) : 0,
          };
        }),
        // The currency the amounts above were scaled with: the server refuses the create if it resolves another one.
        expectedCurrency: resolution.currency,
        idempotencyKey: crypto.randomUUID(),
      });
      toast.success(t("ManualJournalCreated"));
      setOpen(false);
      resetForm();
    } catch (error) {
      toast.error(getLocalizedErrorMessage(error, t as (key: string) => string));
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) resetForm();
      }}
    >
      <DialogTrigger asChild>
        <Button data-testid="new-manual-journal-btn" size="sm" className="gap-2">
          <Plus className="w-4 h-4" />
          {t("NewManualJournal")}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("NewManualJournal")}</DialogTitle>
          <DialogDescription>{t("ManualJournalDesc")}</DialogDescription>
        </DialogHeader>

        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="space-y-4">
            <FormField
              control={form.control}
              name="memo"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("ManualJournalMemo")}</FormLabel>
                  <FormControl>
                    <Textarea data-testid="manual-journal-memo" placeholder={t("ManualJournalMemoPlaceholder")} {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="accountingDate"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("AccountingDate")}</FormLabel>
                  <FormControl>
                    <Input data-testid="manual-journal-accounting-date" type="date" dir="ltr" {...field} />
                  </FormControl>
                  <p className="text-xs text-muted-foreground">{t("ManualJournalDateHint")}</p>
                  <FormMessage />
                </FormItem>
              )}
            />

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label>{t("JournalLines")}</Label>
                <Button
                  data-testid="add-line-btn"
                  type="button"
                  variant="outline"
                  size="sm"
                  className="gap-1"
                  onClick={() => append(emptyLine())}
                >
                  <Plus className="w-3.5 h-3.5" />
                  {t("AddLine")}
                </Button>
              </div>

              {fields.map((field, index) => {
                const account = accountsById.get(watchLines[index]?.accountId ?? "");
                const isBankLine = account?.systemKey === BANK_CONTROL_KEY;
                const warnsManual = !!account && !account.allowManualPosting;
                return (
                  <div key={field.id} className="space-y-2 rounded-md border p-2" data-testid={`journal-line-${index}`}>
                    <div className="grid grid-cols-12 gap-2 items-start">
                      <div className="col-span-12 sm:col-span-6">
                        <FormField
                          control={form.control}
                          name={`lines.${index}.accountId`}
                          render={({ field: f }) => (
                            <FormItem>
                              <FormControl>
                                <SearchableSelect
                                  dataTestId={`journal-line-account-${index}`}
                                  ariaLabel={`${t("Account")} ${index + 1}`}
                                  value={f.value}
                                  onValueChange={(value) => {
                                    f.onChange(value);
                                    // A bank belongs only to a bank-control line.
                                    if (accountsById.get(value)?.systemKey !== BANK_CONTROL_KEY) {
                                      form.setValue(`lines.${index}.bankAccountId`, undefined);
                                      form.clearErrors(`lines.${index}.bankAccountId`);
                                    }
                                  }}
                                  options={accountOptions}
                                  placeholder={t("SelectAccount")}
                                  searchPlaceholder={t("ManualJournalSearchAccounts")}
                                  loading={lookups.accountsLoading}
                                  loadingLabel={t("Loading")}
                                />
                              </FormControl>
                              <FormMessage />
                            </FormItem>
                          )}
                        />
                      </div>
                      <div className="col-span-5 sm:col-span-3">
                        <FormField
                          control={form.control}
                          name={`lines.${index}.side`}
                          render={({ field: f }) => (
                            <FormItem>
                              <Select value={f.value} onValueChange={f.onChange}>
                                <FormControl>
                                  <SelectTrigger data-testid={`journal-line-side-${index}`}>
                                    <SelectValue />
                                  </SelectTrigger>
                                </FormControl>
                                <SelectContent className="max-h-72">
                                  <SelectItem value="DEBIT">{t("Debit")}</SelectItem>
                                  <SelectItem value="CREDIT">{t("Credit")}</SelectItem>
                                </SelectContent>
                              </Select>
                            </FormItem>
                          )}
                        />
                      </div>
                      <div className="col-span-5 sm:col-span-2">
                        <FormField
                          control={form.control}
                          name={`lines.${index}.amount`}
                          render={({ field: f }) => (
                            <FormItem>
                              <FormControl>
                                <Input
                                  data-testid={`journal-line-amount-${index}`}
                                  aria-label={t("ManualJournalAmount")}
                                  type="text"
                                  inputMode="decimal"
                                  autoComplete="off"
                                  dir="ltr"
                                  aria-invalid={!!amountMessage(parsedLines[index]?.parse ?? null)}
                                  {...f}
                                />
                              </FormControl>
                              {amountMessage(parsedLines[index]?.parse ?? null) && (
                                <p role="alert" data-testid={`journal-line-amount-error-${index}`} className="text-xs font-medium text-destructive">
                                  {amountMessage(parsedLines[index]?.parse ?? null)}
                                </p>
                              )}
                              <FormMessage />
                            </FormItem>
                          )}
                        />
                      </div>
                      <div className="col-span-2 sm:col-span-1 flex justify-end pt-0.5">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label={t("ManualJournalRemoveLine")}
                          title={t("ManualJournalRemoveLine")}
                          disabled={fields.length <= 2}
                          onClick={() => remove(index)}
                        >
                          <Trash2 className="w-4 h-4 text-rose-500" />
                        </Button>
                      </div>
                    </div>

                    {warnsManual && (
                      <p
                        role="status"
                        data-testid={`manual-journal-account-warning-${index}`}
                        className="flex gap-2 text-xs text-amber-700 dark:text-amber-400"
                      >
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>{t("ManualJournalAccountWarning")}</span>
                      </p>
                    )}

                    {isBankLine && (
                      <FormField
                        control={form.control}
                        name={`lines.${index}.bankAccountId`}
                        render={({ field: f }) => (
                          <FormItem>
                            <FormLabel className="text-xs">{t("ManualJournalBank")}</FormLabel>
                            {!lookups.canViewBanks ? (
                              <p className="text-xs text-muted-foreground">{t("ManualJournalBanksNoAccess")}</p>
                            ) : !lookups.banksLoading && bankOptions.length === 0 ? (
                              <p className="text-xs text-muted-foreground">{t("ManualJournalNoBanks")}</p>
                            ) : (
                              <FormControl>
                                <SearchableSelect
                                  dataTestId={`journal-line-bank-${index}`}
                                  ariaLabel={`${t("ManualJournalBank")} ${index + 1}`}
                                  value={f.value}
                                  onValueChange={f.onChange}
                                  options={bankOptions}
                                  placeholder={t("ManualJournalSelectBank")}
                                  searchPlaceholder={t("ManualJournalSearchBanks")}
                                  loading={lookups.banksLoading}
                                  loadingLabel={t("Loading")}
                                  invalid={!!form.formState.errors.lines?.[index]?.bankAccountId}
                                />
                              </FormControl>
                            )}
                            <p className="text-xs text-muted-foreground">{t("ManualJournalBankHint")}</p>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                    )}
                  </div>
                );
              })}
            </div>

            <ManualJournalTotals
              currency={journalCurrency}
              debits={shownTotal(debitTotal)}
              credits={shownTotal(creditTotal)}
              balanced={balanced}
              totalTooLarge={totalTooLarge}
              currencyError={currencyError}
            />

            {currencyDrifted && resolution.ok && enteredCurrency !== null && (
              <div
                role="alert"
                data-testid="manual-journal-currency-drift"
                className="space-y-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-800 dark:text-amber-300"
              >
                <p>{interpolate(t("ManualJournalCurrencyDrifted"), { from: enteredCurrency, to: resolution.currency })}</p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid="manual-journal-currency-drift-confirm"
                  onClick={() => setEnteredCurrency(resolution.currency)}
                >
                  {interpolate(t("ManualJournalCurrencyDriftConfirm"), { currency: resolution.currency })}
                </Button>
              </div>
            )}

            <DialogFooter>
              <Button data-testid="submit-manual-journal-btn" type="submit" disabled={isSubmitting || !balanced || !resolution.ok || currencyDrifted} className="gap-2">
                {isSubmitting && <Loader2 className="w-4 h-4 animate-spin" />}
                {t("SubmitForApproval")}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
