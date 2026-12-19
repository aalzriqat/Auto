import { Badge } from "@/components/ui/badge";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { translateLeadStage } from "@/lib/i18n/statusLabels";
import type { TranslationKey } from "@/lib/i18n/dictionaries";
import type { LEAD_STAGES } from "@/convex/constants";
export type LeadStage = (typeof LEAD_STAGES)[number];

export const NEXT_ACTION_TRANSLATION_KEYS: Record<LeadStage, TranslationKey> = {
  NEW: "NextActionMakeFirstContact",
  CONTACTED: "NextActionConfirmInterest",
  INTERESTED: "NextActionScheduleTestDrive",
  TEST_DRIVE: "NextActionCaptureTestDrive",
  NEGOTIATION: "NextActionFollowUpQuote",
  RESERVED: "NextActionConfirmDeal",
  WON: "NextActionCompleteHandover",
  LOST: "NextActionRecordLoss",
};

export function StageBadge({ stage }: { stage: LeadStage }) {
  const { t } = useLanguage();
  const color =
    stage === "WON" || stage === "RESERVED"
      ? "bg-teal-500/10 text-teal-800 dark:text-teal-300"
      : stage === "LOST"
        ? "bg-muted text-muted-foreground"
        : stage === "NEGOTIATION" || stage === "TEST_DRIVE"
          ? "bg-amber-500/10 text-amber-900 dark:text-amber-200"
          : "bg-indigo-500/10 text-indigo-700 dark:text-indigo-200";
  return (
    <Badge
      variant="outline"
      className={"border-transparent px-2 py-1 text-xs " + color}
    >
      {translateLeadStage(stage, t)}
    </Badge>
  );
}
export function isSocial(source?: string) {
  return source?.startsWith("Instagram") || source?.startsWith("Facebook");
}
