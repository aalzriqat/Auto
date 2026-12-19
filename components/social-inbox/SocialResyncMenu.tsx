import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { SocialQueue } from "./useSocialQueue";
// Manager-only (approve:requests) "Resync" menu in the queue header: one
// trigger, two named repairs. align="end" follows the trigger's own edge, so
// the menu opens inward in both LTR and RTL and stays on screen on a phone.
export function SocialResyncMenu({ q }: { q: SocialQueue }) {
  const { t, resync } = q;
  if (!q.isManager) return null;
  const busy = resync.resyncing !== null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          data-testid="social-resync-menu"
          variant="outline"
          className="h-10 shrink-0 rounded-xl text-xs"
          disabled={busy}
        >
          <RefreshCw className={busy ? "animate-spin" : undefined} />
          {resync.resyncing === "names"
            ? t("ResyncingNames")
            : resync.resyncing === "vehicles"
              ? t("ResyncingVehicleLinks")
              : t("ResyncMaintenance")}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64 max-w-[calc(100vw-1.5rem)]">
        <DropdownMenuItem
          data-testid="social-resync-names"
          onClick={() => void resync.names()}
        >
          <span className="flex flex-col gap-0.5">
            <span className="text-xs font-medium">{t("ResyncContactNames")}</span>
            <span className="text-[11px] text-muted-foreground">
              {t("ResyncContactNamesHint")}
            </span>
          </span>
        </DropdownMenuItem>
        <DropdownMenuItem
          data-testid="social-resync-vehicles"
          onClick={() => void resync.vehicles()}
        >
          <span className="flex flex-col gap-0.5">
            <span className="text-xs font-medium">{t("ResyncVehicleLinks")}</span>
            <span className="text-[11px] text-muted-foreground">
              {t("ResyncVehicleLinksHint")}
            </span>
          </span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}