"use client";

import { useLanguage } from "@/components/providers/LanguageProvider";
import { Badge } from "@/components/ui/badge";
import { TableCell } from "@/components/ui/table";
import { AdvanceOriginBadge } from "./AdvanceOriginBadge";

/**
 * The status cell of the payroll advances list: the advance's status badge (unchanged from the page it came from) and,
 * for an advance moved out of an opening prepaid schedule (SCRUM-961), the badge that says so.
 */
export function AdvanceStatusCell({
  advance,
}: Readonly<{
  advance: { status: string; prepaidReclassificationId?: string | null };
}>) {
  const { t } = useLanguage();
  return (
    <TableCell className="max-md:col-start-2 max-md:row-start-1">
      <Badge
        variant="outline"
        className={
          advance.status === "OUTSTANDING"
            ? "text-orange-600 border-orange-300 dark:text-orange-300 bg-orange-500/10"
            : "text-green-600 border-green-300 dark:text-green-300 bg-green-500/10"
        }
      >
        {t(`AdvanceStatus_${advance.status}`)}
      </Badge>
      <AdvanceOriginBadge
        prepaidReclassificationId={advance.prepaidReclassificationId}
      />
    </TableCell>
  );
}
