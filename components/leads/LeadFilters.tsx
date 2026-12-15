import { useState } from "react";
import { SlidersHorizontal, Search } from "lucide-react";
import type { Id } from "@/convex/_generated/dataModel";
import { LEAD_STAGES } from "@/convex/constants";
import { translateLeadSourceLabel } from "@/lib/i18n/defaultLabels";
import { interpolate } from "@/lib/i18n/interpolate";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { LeadQueue } from "./useLeadQueue";
import type { LeadStage } from "./LeadStage";

export function Choice({
  label,
  value,
  options,
  onChange,
  q,
  disabled,
}: {
  label: string;
  value?: string;
  options: [string, string][];
  onChange: (v: string) => void;
  q: Pick<LeadQueue, "locale">;
  disabled?: boolean;
}) {
  return (
    <Select
      dir={q.locale === "ar" ? "rtl" : "ltr"}
      value={value}
      onValueChange={onChange}
      disabled={disabled}
    >
      <SelectTrigger
        aria-label={label}
        className="h-10 min-w-0 rounded-xl [&>span]:truncate"
      >
        <SelectValue placeholder={label} />
      </SelectTrigger>
      <SelectContent>
        {options.map(([k, v]) => (
          <SelectItem key={k} value={k}>
            {v}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
export function LeadFilters({ q }: { q: LeadQueue }) {
  const { t } = q;
  const [show, setShow] = useState(false);
  const count = [
    q.stageFilter !== "ALL",
    q.sourceFilter !== "ALL",
    q.owner !== "ALL",
    !!q.sortKey,
  ].filter(Boolean).length;
  const stages: [string, string][] = LEAD_STAGES.map((s) => [
    s,
    q.translateStage(s),
  ]);
  const orders: [string, string][] = [["priority", t("LeadOrder")]];
  for (const [key, label] of [
    ["customer", "Customer"],
    ["stage", "Stage"],
    ["owner", "LeadOwner"],
    ["createdAt", "CreatedAt"],
    ["updatedAt", "LeadLastActivity"],
  ]) {
    orders.push(
      [key + "-asc", t(label) + " ↑"],
      [key + "-desc", t(label) + " ↓"],
    );
  }
  return (
    <>
      <div className="flex flex-wrap gap-2">
        <div className="relative min-w-0 flex-1 xl:min-w-60">
          <Search className="absolute start-3 top-3 size-4 text-muted-foreground" />
          <Input
            type="search"
            aria-label={t("SearchLeads")}
            placeholder={t("LeadSearchShort")}
            value={q.searchQuery}
            onChange={(e) => q.setSearchQuery(e.target.value)}
            className="h-10 rounded-xl ps-9 placeholder:text-xs"
          />
        </div>
        <Button
          variant="outline"
          aria-expanded={show}
          aria-controls="lead-filters"
          onClick={() => setShow(!show)}
          className="h-10 rounded-xl xl:hidden"
        >
          <SlidersHorizontal />
          {t("QueueFilters")}
          {count || ""}
        </Button>
        <div
          id="lead-filters"
          className={
            "grid-cols-2 gap-2 basis-full sm:grid-cols-4 xl:grid xl:basis-[62%] " +
            (show ? "grid" : "hidden")
          }
        >
          <Choice
            q={q}
            label={t("Stage")}
            value={q.stageFilter}
            options={[["ALL", t("AllStages")], ...stages]}
            onChange={(v) => q.setStageFilter(v as LeadStage | "ALL")}
          />
          <Choice
            q={q}
            label={t("LeadSource")}
            value={q.sourceFilter}
            options={[
              ["ALL", t("AllSources")],
              ...q.sourceOptions.map((s): [string, string] => [
                s,
                translateLeadSourceLabel(s, q.locale),
              ]),
            ]}
            onChange={q.setSourceFilter}
          />
          {q.canViewUsers && (
            <Choice
              q={q}
              label={t("LeadOwner")}
              value={q.owner}
              options={[
                ["ALL", t("LeadOwners")],
                ["none", t("NoAssigned")],
                ...q.owners,
              ]}
              onChange={q.setOwner}
            />
          )}
          <Choice
            q={q}
            label={t("LeadSort")}
            value={q.sortKey ? q.sortKey + "-" + q.sortDir : "priority"}
            options={orders}
            onChange={(v) => {
              const [k, d] = v.split("-");
              q.setSort(
                k === "priority" ? undefined : k,
                d === "desc" ? "desc" : "asc",
              );
            }}
          />
        </div>
      </div>
      {(count > 0 || q.searchQuery || q.scope !== "all") && (
        <Button
          variant="ghost"
          size="sm"
          className="self-start"
          onClick={() => {
            q.setSearchQuery("");
            q.setStageFilter("ALL");
            q.setOwner("ALL");
            q.setSourceFilter("ALL");
            q.setSort(undefined);
            q.setScope("all");
          }}
        >
          {t("ClearFilters")}
        </Button>
      )}
      {q.canEditLeads && q.selecting && q.selectedLeadIds.size > 0 && (
        <div className="sticky top-20 z-20 grid grid-cols-2 items-center gap-2 rounded-xl border border-indigo-400 bg-card p-2 text-sm shadow-md sm:flex sm:flex-wrap sm:[&>button]:w-auto">
          <strong role="status">
            {interpolate(t("SelectedCount"), { count: q.selectedLeadIds.size })}
          </strong>
          <Choice
            q={q}
            value=""
            label={t("MoveToStage")}
            disabled={q.isBulkUpdating}
            options={stages}
            onChange={(s) => q.handleBulkStageChange(s as LeadStage)}
          />
          {q.canViewUsers && (
            <Choice
              q={q}
              value=""
              label={t("AssignSalesperson")}
              disabled={q.isBulkUpdating}
              options={(q.memberships ?? []).map((m) => [
                m.userId,
                m.userName || t("Unknown"),
              ])}
              onChange={(u) => q.handleBulkAssignment(u as Id<"users">)}
            />
          )}
          <Button
            variant="ghost"
            size="sm"
            className="col-start-2 row-start-1 sm:ms-auto"
            disabled={q.isBulkUpdating}
            onClick={() => q.setSelectedLeadIds(new Set())}
          >
            {t("ClearSelection")}
          </Button>
        </div>
      )}
    </>
  );
}
