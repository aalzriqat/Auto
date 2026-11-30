"use client";

import { useEffect, useRef, useState } from "react";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { toast } from "@/components/ui/sonner";
import type { DealCockpitViewProps } from "./DealCockpitViewProps";
import { ManualFinanceLetterDialog } from "./ManualFinanceLetterDialog";
import { manualLetterIdentity, type ManualFinanceWiring } from "./manualFinanceLetterActions";

type Track = NonNullable<DealCockpitViewProps["recordedFeedback"]>["track"];

/**
 * SCRUM-1067: the approval-letter dialog, pinned to the deal AND the letter it was opened on (the usePinnedReview
 * precedent in OpeningExpensePrepaidSection). It is shown only while that same letter is live, so a letter someone
 * else changed meanwhile can never be overwritten from a form that showed the old one; when that happens the dialog
 * closes and the person is told. The person's own write also changes the letter; that is not announced as a change.
 *
 * The pin is cleared while rendering, the pattern React documents for adjusting state when its inputs change
 * (react.dev/learn/you-might-not-need-an-effect); only the toast, an outside system, is shown from an effect.
 */
export function useManualLetterDialog(manual: ManualFinanceWiring | undefined, track: Track) {
  const { t } = useLanguage();
  const [pinned, setPinned] = useState<string | null>(null);
  // The letter this person is writing right now, set from the dialog's own submit.
  const [deciding, setDeciding] = useState<string | null>(null);
  const [changes, setChanges] = useState(0);
  const live = manual ? manualLetterIdentity(manual) : null;

  if (pinned !== null && pinned !== live) {
    setPinned(null);
    setDeciding(null);
    if (deciding !== pinned) setChanges((count) => count + 1);
  }

  const announced = useRef(0);
  useEffect(() => {
    if (changes <= announced.current) return;
    announced.current = changes;
    toast.info(t("ManualLetterChanged"));
  }, [changes, t]);

  const close = () => {
    setDeciding(null);
    setPinned(null);
  };
  const open = () => {
    if (live === null) return;
    setDeciding(null);
    setPinned(live);
  };
  // Not even the render that notices the change shows a different letter under the pinned dialog.
  const request = manual && pinned !== null && pinned === live ? manual : undefined;
  const dialog = request ? (
    // Keyed by the pin, so no typed text, busy flag or refusal can carry over to another letter.
    <ManualFinanceLetterDialog
      key={pinned ?? undefined}
      manual={request}
      track={track}
      onClose={close}
      onDeciding={(active) => setDeciding(active ? pinned : null)}
    />
  ) : null;

  return { open, dialog };
}
