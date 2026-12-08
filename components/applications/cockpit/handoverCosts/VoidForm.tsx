"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useFeeInputLimits } from "./feeInputLimitsContext";

export function VoidForm({
  t,
  onCancel,
  onSubmit,
  copy = {
    title: "RemoveHandoverCost",
    note: "VoidCostNote",
    confirm: "ConfirmRemoveCost",
  },
}: Readonly<{
  t: (key: string) => string;
  onCancel: () => void;
  onSubmit: (reason: string) => Promise<void>;
  /** Translation keys, for a reasoned action that is not removing the cost. */
  copy?: { title: string; note: string; confirm: string };
}>) {
  const limits = useFeeInputLimits();
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="space-y-3"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!reason.trim()) {
          setError(t("VoidReasonRequired"));
          return;
        }
        setSubmitting(true);
        setError(null);
        try {
          await onSubmit(reason.trim());
        } catch (caught) {
          setError(
            caught instanceof Error ? caught.message : t("UnexpectedError"),
          );
        } finally {
          setSubmitting(false);
        }
      }}
    >
      <p className="font-medium text-destructive">{t(copy.title)}</p>
      <p className="text-xs text-muted-foreground">{t(copy.note)}</p>
      <div className="space-y-1.5">
        <Label htmlFor="void-reason">{t("VoidReasonLabel")}</Label>
        <Input
          id="void-reason"
          maxLength={limits.voidReason}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
      </div>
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
          variant="destructive"
          disabled={submitting || !reason.trim()}
        >
          {submitting && <Loader2 className="h-4 w-4 me-1.5 animate-spin" />}
          {t(copy.confirm)}
        </Button>
      </div>
    </form>
  );
}
