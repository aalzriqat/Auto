"use client";

import type { Control } from "react-hook-form";
import { Input } from "@/components/ui/input";
import { FormControl, FormField, FormItem, FormMessage } from "@/components/ui/form";
import type { ManualJournalFormValues } from "./manualJournal.schema";

/**
 * One line's amount input of the manual journal form. `locked` is the closed state of the currency drift guard
 * (manualJournalCurrencyDrift.tsx): while the displayed currency differs from the one the amounts were entered in, nothing
 * can be typed, so no amount can be re-read in another currency's scale.
 */
export function ManualJournalAmountField(props: {
  control: Control<ManualJournalFormValues, unknown, ManualJournalFormValues>;
  index: number;
  label: string;
  message: string | null;
  locked: boolean;
}) {
  const { control, index, label, message, locked } = props;
  return (
    <FormField
      control={control}
      name={`lines.${index}.amount`}
      render={({ field }) => (
        <FormItem>
          <FormControl>
            <Input
              data-testid={`journal-line-amount-${index}`}
              aria-label={label}
              type="text"
              inputMode="decimal"
              autoComplete="off"
              dir="ltr"
              disabled={locked}
              aria-invalid={!!message}
              {...field}
            />
          </FormControl>
          {message && (
            <p role="alert" data-testid={`journal-line-amount-error-${index}`} className="text-xs font-medium text-destructive">
              {message}
            </p>
          )}
          <FormMessage />
        </FormItem>
      )}
    />
  );
}
