import type { ReactNode } from "react";

/**
 * Money semantics as a SECOND channel (SCRUM-372): the label already says what
 * the figure is; the tone only lets the eye group receipts, outlays, dealer
 * commitments and the result. Teal is for money actually received, never for a
 * plan; red is for a loss, never for an ordinary cost.
 */
export type FactTone = "in" | "out" | "dealer" | "profit" | "loss";
const TONE_CLASS: Record<FactTone, string> = {
  in: "text-money-in",
  out: "text-money-out",
  dealer: "text-dealer-side",
  profit: "text-profit-positive",
  loss: "text-profit-negative",
};

/**
 * One overview fact as a ROW: the label and its one quiet note at the start,
 * the served figure at the end, LTR-isolated and tabular. A row, not a tile: a
 * two-column grid wrapped every Arabic label under its own figure. A `null`
 * figure is a dash with the reason under the label — never a zero.
 */
export function Fact({
  label,
  value,
  note,
  emphasis,
  tone,
  testId,
}: Readonly<{
  label: string;
  /** Already formatted; `null` renders a dash and the note says why. */
  value: string | null;
  /** Text, or text with an isolated figure in it (SCRUM-1068: the set-off amount). */
  note?: ReactNode;
  emphasis?: boolean;
  tone?: FactTone;
  testId: string;
}>) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1.5" data-testid={testId}>
      <dt className={`min-w-0 text-sm ${emphasis ? "font-medium" : "text-muted-foreground"}`}>
        {label}
        {note && <span className="block text-xs font-normal text-muted-foreground">{note}</span>}
      </dt>
      <dd className="shrink-0 whitespace-nowrap">
        {value === null ? (
          <span className="text-sm text-muted-foreground">—</span>
        ) : (
          <bdi
            dir="ltr"
            className={`tabular-nums ${emphasis ? "text-base font-semibold" : "text-sm font-medium"} ${tone ? TONE_CLASS[tone] : ""}`}
            data-tone={tone}
          >
            {value}
          </bdi>
        )}
      </dd>
    </div>
  );
}
