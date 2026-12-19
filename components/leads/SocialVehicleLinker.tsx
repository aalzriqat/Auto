import { Car, Loader2 } from "lucide-react";

import { Doc } from "@/convex/_generated/dataModel";
import type { Id } from "@/convex/_generated/dataModel";
import type { useLanguage } from "@/components/providers/LanguageProvider";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export type VehicleSuggestion = {
  source: "message" | "post";
  detectedDetails: string[];
  missingDetails: string[];
  candidates: Array<{
    vehicleId: Id<"vehicles">;
    summary: string;
    status?: string;
  }>;
};

interface SocialVehicleLinkerProps {
  vehicles: Doc<"vehicles">[];
  conversationVehicleId: Id<"vehicles"> | undefined;
  vehicleSuggestion: VehicleSuggestion | null;
  linkingVehicle: boolean;
  linkVehicle?: boolean;
  handleLinkVehicle: (vehicleId: string) => void | Promise<void>;
  t: ReturnType<typeof useLanguage>["t"];
  locale: ReturnType<typeof useLanguage>["locale"];
}

export function SocialVehicleLinker({
  vehicles,
  conversationVehicleId,
  vehicleSuggestion,
  linkingVehicle,
  linkVehicle,
  handleLinkVehicle,
  t,
  locale,
}: SocialVehicleLinkerProps) {
  return (
    <div className="px-4 py-2 bg-muted/40 border-b shrink-0 max-h-[28dvh] overflow-y-auto">
      <div className="flex items-center gap-2">
        <Car className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
        <span className="text-xs text-muted-foreground flex-1">
          {conversationVehicleId
            ? t("VehicleAutoLinked")
            : t("LinkVehiclePrompt")}
        </span>
        <Select
          defaultOpen={linkVehicle}
          dir={locale === "ar" ? "rtl" : "ltr"}
          onValueChange={handleLinkVehicle}
          disabled={linkingVehicle}
          value={conversationVehicleId ?? ""}
        >
          <SelectTrigger
            aria-label={t("SelectVehicle")}
            className="h-10 rounded-xl text-xs w-44 shrink-0"
          >
            <SelectValue placeholder={t("SelectVehicle")} />
          </SelectTrigger>
          <SelectContent>
            {vehicles.map((v: Doc<"vehicles">) => (
              <SelectItem key={v._id} value={v._id}>
                <bdi>
                  {v.year} {v.make} {v.model}
                </bdi>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {linkingVehicle && (
          <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
        )}
      </div>

      {!conversationVehicleId && vehicleSuggestion && (
        <div className="mt-2 ms-5 rounded-md border bg-background/80 px-2.5 py-2">
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
            <span className="font-medium text-foreground">
              {vehicleSuggestion.source === "post"
                ? t("VehicleSuggestionFromPost")
                : t("VehicleSuggestionFromMessage")}
            </span>
            {vehicleSuggestion.detectedDetails.length > 0 && (
              <span>
                {t("VehicleSuggestionDetected")}:{" "}
                {vehicleSuggestion.detectedDetails.join(", ")}
              </span>
            )}
            {vehicleSuggestion.missingDetails.length > 0 && (
              <span>
                {t("VehicleSuggestionMissing")}:{" "}
                {vehicleSuggestion.missingDetails.join(", ")}
              </span>
            )}
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {vehicleSuggestion.candidates.map((candidate) => (
              <Button
                key={candidate.vehicleId}
                type="button"
                variant="outline"
                size="sm"
                className="h-7 px-2 text-[11px]"
                disabled={linkingVehicle}
                onClick={() => handleLinkVehicle(candidate.vehicleId)}
              >
                <Car className="h-3 w-3 me-1" />
                {candidate.summary}
                {candidate.status && (
                  <span className="ms-1 text-xs text-muted-foreground">
                    {candidate.status}
                  </span>
                )}
              </Button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
