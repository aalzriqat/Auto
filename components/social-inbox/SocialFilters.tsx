import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Search, SlidersHorizontal } from "lucide-react";
import { useState } from "react";
import { Choice } from "@/components/leads/LeadFilters";
import { leadSource } from "@/components/leads/leadDisplay";
import type { SocialQueue } from "./useSocialQueue";
export function SocialFilters({ q }: { q: SocialQueue }) {
  const { t, locale } = q;
  const [show, toggle] = useState(false);
  const count =
    Number(!!q.filterKind) +
    Number(q.filterHasVehicle !== undefined) +
    Number(!!q.filterPlatform);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute start-3 top-3 size-4 text-muted-foreground" />
          <Input
            type="search"
            className="h-10 rounded-xl ps-9 text-sm placeholder:text-xs"
            placeholder={t("ChatInboxSearch")}
            aria-label={t("ChatInboxSearch")}
            value={q.search}
            onChange={(e) => q.setSearch(e.target.value)}
          />
        </div>
        <Button
          variant="outline"
          className="h-10 rounded-xl px-2 @[40rem]:hidden"
          aria-expanded={show}
          onClick={() => toggle(!show)}
        >
          <SlidersHorizontal />
          {t("QueueFilters")}
          {count || ""}
        </Button>
        <div
          className={
            (show ? "grid" : "hidden") +
            " w-full grid-cols-2 gap-2 sm:grid-cols-3 @[40rem]:grid @[40rem]:w-[60%] @[58rem]:w-[52%]"
          }
        >
          <Choice
            q={q}
            value={q.filterPlatform ?? "all"}
            label={t("InboxChannel")}
            options={[
              ["all", t("InboxChannel") + " · " + t("FilterAll")],
              ["instagram", leadSource("Instagram", locale)],
              ["facebook", leadSource("Facebook", locale)],
            ]}
            onChange={(v) =>
              q.setFilterPlatform(
                v === "all" ? undefined : (v as "instagram" | "facebook"),
              )
            }
          />
          <Choice
            q={q}
            value={q.filterKind ?? "all"}
            label={t("FilterType")}
            options={[
              ["all", t("FilterType") + " · " + t("FilterAll")],
              ["comment", t("Comments")],
              ["dm", t("DirectMessages")],
            ]}
            onChange={(v) =>
              q.setFilterKind(v === "all" ? undefined : (v as "comment" | "dm"))
            }
          />
          <Choice
            q={q}
            value={
              q.filterHasVehicle === undefined
                ? "all"
                : q.filterHasVehicle
                  ? "yes"
                  : "no"
            }
            label={t("FilterVehicle")}
            options={[
              ["all", t("FilterVehicle") + " · " + t("FilterAll")],
              ["yes", t("FilterWithVehicle")],
              ["no", t("FilterWithoutVehicle")],
            ]}
            onChange={(v) =>
              q.setFilterHasVehicle(v === "all" ? undefined : v === "yes")
            }
          />
        </div>
      </div>
      {(q.search || q.hasActiveFilters) && (
        <Button size="sm" variant="ghost" className="ms-auto" onClick={q.reset}>
          {t("ClearFilters")}
        </Button>
      )}
    </>
  );
}
