import { useState } from "react";
import { SlidersHorizontal, Search } from "lucide-react";
import type { Id } from "@/convex/_generated/dataModel";
import { LEAD_STAGES } from "@/convex/constants";
import { leadSource } from "./leadDisplay";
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
  short,
  disabled,
}: {
  label: string;
  value?: string;
  options: [string, string][];
  onChange: (v: string) => void;
  q: Pick<LeadQueue, "locale">;
  short?: string;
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
        className="h-10 min-w-0 rounded-xl max-sm:text-xs max-sm:px-2 [&>span]:truncate"
      >
        <SelectValue placeholder={label}>
          {short && value === "ALL" ? (
            <>
              <span className="sm:hidden">{short}</span>
              <span className="hidden sm:inline">{options[0]?.[1]}</span>
            </>
          ) : undefined}
        </SelectValue>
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
  const count = [q.owner !== "ALL", !!q.sortKey].filter(Boolean).length;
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
      <div className="mb-2 xl:mb-0 grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-1.5 min-[370px]:grid-cols-[minmax(0,1fr)_4.75rem_5rem_auto] sm:grid-cols-[minmax(0,1fr)_8rem_8rem_auto] xl:grid-cols-[minmax(17rem,2.35fr)_repeat(4,minmax(0,1fr))]">
        <div className="relative min-w-0 col-span-3 min-[370px]:col-span-1">
          <Search className="absolute start-3 top-3 size-4 text-muted-foreground" />
          <Input
            type="search"
            aria-label={t("SearchLeads")}
            placeholder={t("LeadSearchShort")}
            title={t("LeadSearchShort")}
            value={q.searchQuery}
            onChange={(e) => q.setSearchQuery(e.target.value)}
            className="peer h-10 rounded-xl ps-9 placeholder:text-xs min-[370px]:max-sm:placeholder:text-transparent"
          />
          {!q.searchQuery && (
            <span
              aria-hidden
              className="pointer-events-none absolute start-9 top-3 hidden text-xs text-muted-foreground min-[370px]:max-sm:block peer-focus:invisible"
            >
              {t("LeadSearchMini")}
            </span>
          )}
        </div>
        <Choice
          q={q}
          label={t("Stage")}
          short={t("LeadStageShort")}
          value={q.stageFilter}
          options={[["ALL", t("AllStages")], ...stages]}
          onChange={(v) => q.setStageFilter(v as LeadStage | "ALL")}
        />
        <Choice
          q={q}
          label={t("LeadSource")}
          short={t("LeadSourceShort")}
          value={q.sourceFilter}
          options={[
            ["ALL", t("AllSources")],
            ...q.sourceOptions.map((s): [string, string] => [
              s,
              leadSource(s, q.locale),
            ]),
          ]}
          onChange={q.setSourceFilter}
        />
        <Button
          variant="outline"
          aria-expanded={show}
          aria-controls="lead-filters"
          onClick={() => setShow(!show)}
          className="h-10 rounded-xl px-2 text-xs xl:hidden"
        >
          <SlidersHorizontal />
          <span className="min-[370px]:max-sm:sr-only">
            {t("QueueFilters")}
          </span>
          {count || ""}
        </Button>
        <div
          id="lead-filters"
          className={
            show
              ? "col-span-full grid grid-cols-2 gap-2 xl:contents"
              : "hidden xl:contents"
          }
        >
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
      {(count > 0 ||
        q.stageFilter !== "ALL" ||
        q.sourceFilter !== "ALL" ||
        q.searchQuery ||
        q.scope !== "all") && (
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
