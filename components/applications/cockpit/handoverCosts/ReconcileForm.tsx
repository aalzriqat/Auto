"use client";

import { useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useFeeInputLimits } from "./feeInputLimitsContext";

export function ReconcileForm({
  t,
  onCancel,
  onSubmit,
  currentActualMinor,
  currentEvidenceRevision,
  formatAmount,
  figures,
  differs = false,
  testId,
}: Readonly<{
  t: (key: string) => string;
  onCancel: () => void;
  /** The check is submitted PINNED to the actual and evidence revision the form opened on. */
  onSubmit: (
    notes: string,
    actualMinor: number,
    evidenceRevision: number,
  ) => Promise<void>;
  /** The line's actual as it stands now; if it moves, the check no longer describes it. */
  currentActualMinor: number;
  /** The line's evidence revision as it stands now: a same-amount re-record moves this and not the amount. */
  currentEvidenceRevision: number;
  formatAmount: (minor: number) => string;
  /** Expected / actual / variance, kept visible while the note is typed. */
  figures?: ReactNode;
  /** The actual differs from the expectation: say what to write in the note. */
  differs?: boolean;
  testId?: string;
}>) {
  const limits = useFeeInputLimits();
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checkedActualMinor] = useState(currentActualMinor);
  const [checkedEvidenceRevision] = useState(currentEvidenceRevision);
  const amountChanged = currentActualMinor !== checkedActualMinor;
  const changed =
    amountChanged || currentEvidenceRevision !== checkedEvidenceRevision;

  return (
    <form
      className="space-y-3"
      data-testid={testId}
      onSubmit={async (event) => {
        event.preventDefault();
        if (changed) return;
        if (!notes.trim()) {
          setError(t("ReconcileNotesRequired"));
          return;
        }
        setSubmitting(true);
        setError(null);
        try {
          await onSubmit(
            notes.trim(),
            checkedActualMinor,
            checkedEvidenceRevision,
          );
        } catch (caught) {
          setError(
            caught instanceof Error ? caught.message : t("UnexpectedError"),
          );
        } finally {
          setSubmitting(false);
        }
      }}
    >
      <p className="font-medium text-emerald-600">{t("ReconcileDealFee")}</p>
      {figures}
      <p className="text-xs text-muted-foreground">{t("ReconcileFeeNote")}</p>
      {differs && (
        <p className="text-xs text-muted-foreground">
          {t("ReconcileVarianceNotesHint")}
        </p>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="reconcile-notes">{t("ReconcileNotes")}</Label>
        <Input
          id="reconcile-notes"
          maxLength={limits.reconciliationNotes}
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
          placeholder={t("ReconcileNotesPlaceholder")}
          required
        />
      </div>
      {changed && (
        <p role="alert" className="text-xs font-medium text-destructive">
          {amountChanged ? (
            <>
              {t("ReconcileAmountChanged")}{" "}
              <bdi dir="ltr">{formatAmount(currentActualMinor)}</bdi>
            </>
          ) : (
            t("ReconcileEvidenceChanged")
          )}
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs font-medium text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={submitting}
          onClick={onCancel}
        >
          {t("Cancel")}
        </Button>
        <Button
          type="submit"
          size="sm"
          disabled={submitting || changed || !notes.trim()}
        >
          {submitting && <Loader2 className="h-4 w-4 me-1.5 animate-spin" />}
          {t("ConfirmReconcile")}
        </Button>
      </div>
    </form>
  );
}
