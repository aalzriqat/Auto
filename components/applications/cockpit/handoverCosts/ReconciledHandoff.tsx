/** The note shown in place of an undo button the viewer may not use on a RECONCILED line. */
export function ReconciledHandoff({
  feeId,
  t,
}: Readonly<{ feeId: string; t: (key: string) => string }>) {
  return (
    <span
      className="text-xs text-muted-foreground"
      data-testid={`deal-handover-cost-${feeId}-reconciled-handoff`}
    >
      {t("ReconciledNeedsAccountant")}
    </span>
  );
}
