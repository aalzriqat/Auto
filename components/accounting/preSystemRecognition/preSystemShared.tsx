"use client";

import { useEffect, useRef } from "react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { toast } from "@/components/ui/sonner";
import { serverErrorMessageKey } from "@/lib/errors";
import { interpolate } from "@/lib/i18n/interpolate";
import { Figure } from "../prepaidReclassification/reclassShared";
import { storedFigures } from "./preSystemEntry";

/**
 * SCRUM-997 part C shared pieces for the "sales before the system started" screen. Every figure comes from the backend.
 * The one derived number, the margin of a sales-and-cost row, is computed by the backend's own pure rule (through
 * lib/preSystemRecognition), so the screen cannot show a margin the ledger would not post.
 */
export type PreSystemStatusResult = FunctionReturnType<typeof api.openingPreSystemRecognition.recognitionStatus>;
export type PreSystemView = PreSystemStatusResult["recognised"][number];
export type PreSystemPreview = FunctionReturnType<typeof api.openingPreSystemRecognition.previewRecognition>;
export type Translate = (key: string) => string;
export type MinorFormatter = (minor: number) => string;

/** The translated `ServerError_<code>` text, or the generic refusal when the code has no entry. Never the raw text. */
export function preSystemCodeMessage(code: string | null | undefined, t: Translate): string {
  if (code) {
    const key = serverErrorMessageKey(code);
    const text = t(key);
    if (text && text !== key) return text;
  }
  return t(serverErrorMessageKey("PRE_SYSTEM_UNAVAILABLE"));
}

/**
 * A calendar date in the user's locale (ar-JO / en-US). The window and the opening date are UTC midnights on the server,
 * so they are shown in UTC: a viewer west of UTC must not see the previous day.
 */
export function usePreSystemDate(): (ms: number | null | undefined) => string {
  const { locale } = useLanguage();
  const localeCode = locale === "ar" ? "ar-JO" : "en-US";
  return (ms) => (typeof ms === "number" && Number.isFinite(ms) ? new Date(ms).toLocaleDateString(localeCode, { timeZone: "UTC" }) : "—");
}

/**
 * The stored figures of a recognition, whichever the row holds (sales, cost and margin, or the net result alone), and
 * the days it covers, as `Figure` rows inside a `<dl>`. A row this screen cannot read shows a dash, never a zero.
 */
export function RecognitionFigureRows({ view, format }: Readonly<{ view: PreSystemView; format: MinorFormatter }>) {
  const { t } = useLanguage();
  const formatDate = usePreSystemDate();
  const figures = storedFigures(view);
  return (
    <>
      {figures.kind === "gross" && (
        <>
          <Figure label={t("PreSystemSales")} value={format(figures.salesMinor)} />
          <Figure label={t("PreSystemCost")} value={format(figures.costMinor)} />
          <Figure label={t("PreSystemMargin")} value={figures.marginMinor === null ? "—" : format(figures.marginMinor)} />
        </>
      )}
      {figures.kind === "net" && <Figure label={t("PreSystemNetResult")} value={format(figures.netMinor)} />}
      {figures.kind === "unreadable" && <Figure label={t("PreSystemNetResult")} value="—" />}
      <Figure
        label={t("PreSystemWindow")}
        value={interpolate(t("PreSystemWindowValue"), { start: formatDate(view?.windowStart), end: formatDate(view?.windowEnd) })}
      />
    </>
  );
}

/**
 * Where a dialog's refusal goes. While the dialog is open it is shown inline; if the dialog was closed while the call was
 * in flight (for example the request it was about disappeared and the item remounted), it is shown as a toast, so a
 * refusal is never lost.
 */
export function useRefusalOutlet(showInline: (message: string) => void): (message: string) => void {
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  return (message) => {
    if (mounted.current) showInline(message);
    else toast.error(message);
  };
}

/** A backend amount, or a dash when the backend has none: an unknown figure is never shown as zero. */
export function formatOrDash(format: MinorFormatter, minor: number | null | undefined): string {
  return typeof minor === "number" && Number.isFinite(minor) ? format(minor) : "—";
}

/** Who asked: the status reader says only whether it was the viewer. */
export function requesterLabel(byMe: boolean, t: Translate): string {
  return byMe ? t("PreSystemByYou") : t("PreSystemByOther");
}

export const NOTICE_CLASS =
  "rounded-md border border-amber-500/20 bg-amber-500/10 px-3 py-2 text-amber-700 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300";
export const REFUSAL_CLASS = "rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-destructive";
