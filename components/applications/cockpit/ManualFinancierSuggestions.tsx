"use client";

import { useQuery } from "convex/react";
import { Loader2 } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { MoneySurfaceErrorBoundary } from "@/components/accounting/MoneySurfaceErrorBoundary";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { Button } from "@/components/ui/button";

/** Enough to pick from without turning the dialog into a list. */
const MAX_SHOWN = 8;

/**
 * SCRUM-1067: the finance company names this organisation already used on an approval letter
 * (`manualFinancierNames.suggestManualFinancierNames`), offered as plain buttons that fill the name field. Plain
 * buttons rather than a hand-built combobox: native controls carry their own semantics and keyboard behaviour, and
 * the WAI-ARIA Authoring Practices put a custom combobox's correctness on the author (w3.org/WAI/ARIA/apg/practices/
 * read-me-first, "No ARIA is better than bad ARIA"). The server takes the spelling already in use for the same company
 * either way; this only spares a second spelling.
 *
 * Mounted only inside the letter dialog, which opens only for a caller holding the permission the query requires.
 * A failed read degrades to one line; typing the name still works.
 */
export function ManualFinancierSuggestions(props: Readonly<{
  orgId: Id<"organizations">;
  typed: string;
  onPick: (name: string) => void;
}>) {
  const { t } = useLanguage();
  return (
    <MoneySurfaceErrorBoundary
      key={props.orgId}
      fallback={<p className="text-xs text-muted-foreground">{t("ManualLetterSuggestionsUnavailable")}</p>}
    >
      <SuggestionList {...props} />
    </MoneySurfaceErrorBoundary>
  );
}

function SuggestionList({ orgId, typed, onPick }: Readonly<{
  orgId: Id<"organizations">;
  typed: string;
  onPick: (name: string) => void;
}>) {
  const { t } = useLanguage();
  const names = useQuery(api.manualFinancierNames.suggestManualFinancierNames, { orgId });

  if (names === undefined) {
    return (
      <output className="flex items-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
        {t("ManualLetterSuggestionsLoading")}
      </output>
    );
  }
  const all = names ?? [];
  if (all.length === 0) return <p className="text-xs text-muted-foreground">{t("ManualLetterSuggestionsEmpty")}</p>;

  const needle = typed.trim().toLocaleLowerCase();
  const shown = all
    .filter((name) => name.toLocaleLowerCase() !== needle && name.toLocaleLowerCase().includes(needle))
    .slice(0, MAX_SHOWN);
  if (shown.length === 0) return null;
  return (
    <div role="group" aria-label={t("ManualLetterSuggestionsLabel")} className="space-y-1">
      <p className="text-xs text-muted-foreground">{t("ManualLetterSuggestionsLabel")}</p>
      <div className="flex flex-wrap gap-1.5">
        {shown.map((name) => (
          <Button key={name} type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => onPick(name)}>
            <bdi>{name}</bdi>
          </Button>
        ))}
      </div>
    </div>
  );
}
