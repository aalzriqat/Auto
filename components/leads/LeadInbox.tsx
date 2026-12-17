import {
  Plus,
  Users,
  Clock3,
  Handshake,
  UserRoundPlus,
  LayoutList,
  Kanban,
  Trophy,
  Activity,
  SearchX,
} from "lucide-react";
import { OverviewPanel, IconTile } from "@/components/ui/OverviewPanel";
import { QueueTile } from "@/components/ui/QueueTile";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { LEAD_STAGES } from "@/convex/constants";

import { LeadColumns, LeadRow } from "./LeadRow";
import { LeadDialogs } from "./LeadDialogs";
import { useLeadQueue, type LeadQueue } from "./useLeadQueue";
import { LeadFilters } from "./LeadFilters";
import { StageBadge } from "./LeadStage";
import Loading from "@/app/(dashboard)/[orgId]/leads/loading";
const tiles = [
  ["all", "LeadTotalTile", Users, "text-indigo-100"],
  ["active", "LeadActiveTile", Activity, "text-sky-200"],
  ["new", "LeadFresh", UserRoundPlus, "text-teal-200"],
  ["quiet", "LeadQuietTile", Clock3, "text-amber-200"],
  ["closing", "LeadClosingTile", Handshake, "text-violet-200"],
  ["won", "LeadWonTile", Trophy, "text-emerald-200"],
] as const;
function Pipeline({ q }: { q: LeadQueue }) {
  return (
    <div
      className="flex snap-x gap-3 overflow-x-auto pb-3"
      role="region"
      aria-label={q.t("LeadProgress")}
      tabIndex={0}
    >
      {LEAD_STAGES.filter(
        (stage) => q.stageFilter === "ALL" || stage === q.stageFilter,
      ).map((stage) => (
        <section
          key={stage}
          className="w-72 max-w-[95%] shrink-0 snap-start rounded-2xl bg-muted/60 p-2"
        >
          <h3 className="flex items-center justify-between px-2 py-2 text-sm font-semibold">
            <StageBadge stage={stage} />
            {q.leadsByStage[stage].length}
          </h3>
          <ul className="space-y-2">
            {q.leadsByStage[stage].map((lead) => (
              <LeadRow key={lead._id} lead={lead} q={q} />
            ))}
          </ul>
          {!q.leadsByStage[stage].length && (
            <p className="p-4 text-center text-sm text-muted-foreground">
              {q.t("EmptyStage")}
            </p>
          )}
        </section>
      ))}
    </div>
  );
}
export function LeadInbox() {
  const q = useLeadQueue();
  const { t } = q;
  if (q.loading) return <Loading />;
  const more = q.leadsStatus !== "Exhausted";
  return (
    <div className="mx-auto max-w-[1400px] space-y-3 pb-8 sm:space-y-4 [overflow-wrap:anywhere]">
      <header className="flex items-center justify-between gap-2">
        <h1 className="text-2xl font-bold tracking-tight rtl:tracking-normal">
          {t("LeadProgress")}
        </h1>
        {q.canCreateLeads && (
          <Button
            className="h-10 rounded-xl bg-indigo-600 text-white hover:bg-indigo-700"
            onClick={q.handleAddNew}
          >
            <Plus />
            {t("AddLead")}
          </Button>
        )}
      </header>
      <OverviewPanel
        featured
        className="grid grid-cols-3 auto-rows-fr gap-1 rtl:[&_button>span:last-child>span]:whitespace-nowrap rtl:max-sm:[&_button>span:last-child>span]:text-[11px] rtl:[&_button>span:last-child]:justify-center rtl:[&_button>span:last-child>span]:leading-5 p-1.5 sm:p-2 lg:grid-cols-6 max-xl:[&_button>span:first-child]:hidden max-xl:[&_button]:justify-center max-xl:[&_button]:text-center [&_button]:px-1.5 max-sm:[&_button]:py-1"
      >
        {tiles.map(([k, label, icon, color]) => (
          <QueueTile
            key={k}
            controls="lead-results"
            active={q.scope === k}
            icon={icon}
            color={color}
            label={t(label)}
            count={String(q.counts[k]) + (more ? "+" : "")}
            onClick={() => {
              q.setScope(k);
              q.setStageFilter("ALL");
            }}
          />
        ))}
      </OverviewPanel>
      <OverviewPanel className="min-w-0 gap-3 p-3 sm:gap-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-1.5 text-base sm:text-lg font-semibold">
            {t("LeadQueue")}
            <span
              role="status"
              className="rounded-full bg-muted px-2 text-sm tabular-nums"
            >
              {q.filteredLeads.length}
              {more && "+"}
            </span>
          </h2>
          <div className="flex items-center gap-2">
            {q.canEditLeads && (q.filteredLeads.length > 0 || q.selecting) && (
              <Button
                variant="outline"
                size="sm"
                className="rounded-xl px-2"
                disabled={q.isBulkUpdating}
                aria-pressed={q.selecting}
                onClick={q.toggleSelecting}
              >
                {t(q.selecting ? "LeadDoneSelecting" : "LeadSelectMode")}
              </Button>
            )}
            <div className="flex items-center gap-1 rounded-xl bg-muted p-1">
              {(
                [
                  ["table", "LeadListView", LayoutList],
                  ["kanban", "LeadBoardView", Kanban],
                ] as const
              ).map(([v, key, Icon]) => (
                <Button
                  key={v}
                  aria-pressed={q.view === v}
                  variant="ghost"
                  size="sm"
                  className="rounded-lg px-2 max-sm:[&_svg]:hidden aria-pressed:bg-card aria-pressed:shadow-xs"
                  onClick={() => q.setView(v)}
                >
                  <Icon />
                  {t(key)}
                </Button>
              ))}
            </div>
          </div>
        </div>
        <LeadFilters q={q} />
        {more && (
          <p className="text-xs text-muted-foreground">{t("LeadLoaded")}</p>
        )}
        <div id="lead-results">
          {!q.filteredLeads.length ? (
            <div className="flex flex-col items-center gap-3 py-12 text-center">
              <IconTile
                icon={SearchX}
                color="bg-indigo-500/10 text-indigo-700 dark:text-indigo-300"
              />
              <h3 className="font-semibold">
                {t(
                  !q.counts.all && q.canCreateLeads && !more
                    ? "NoLeadsFoundDescription"
                    : "NoLeadsFound",
                )}
              </h3>
            </div>
          ) : (
            <>
              {q.canEditLeads && q.selecting && (
                <label className="mb-3 flex w-fit items-center gap-2 text-xs text-muted-foreground">
                  <Checkbox
                    className="size-6"
                    disabled={q.isBulkUpdating}
                    checked={q.allFilteredSelected}
                    onCheckedChange={q.toggleAllFilteredLeads}
                    aria-label={t("SelectAllFilteredLeads")}
                  />
                  {t("SelectAllFilteredLeads")}
                </label>
              )}
              {q.view === "table" && <LeadColumns q={q} />}
              {q.view === "kanban" ? (
                <Pipeline q={q} />
              ) : (
                q.groups.map(
                  (group) =>
                    group.rows.length > 0 && (
                      <section key={group.label}>
                        {group.label && (
                          <h3
                            className={
                              "flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-semibold " +
                              (group.label === "LeadRevisit"
                                ? "bg-amber-500/10 text-amber-900 dark:text-amber-200"
                                : group.label === "LeadContact"
                                  ? "bg-teal-500/10 text-teal-800 dark:text-teal-200"
                                  : "bg-muted text-muted-foreground")
                            }
                          >
                            {t(group.label)}
                            <span className="rounded-full bg-card px-2">
                              {group.rows.length}
                            </span>
                          </h3>
                        )}
                        <ul className="divide-y">
                          {group.rows.map((lead) => (
                            <LeadRow key={lead._id} lead={lead} q={q} />
                          ))}
                        </ul>
                      </section>
                    ),
                )
              )}
            </>
          )}
          {more && (
            <Button
              className="mt-3 w-full"
              variant="outline"
              disabled={q.leadsStatus !== "CanLoadMore"}
              onClick={() => q.loadMoreLeads(25)}
            >
              {t(q.leadsStatus === "LoadingMore" ? "Loading" : "LoadMore")}
            </Button>
          )}
        </div>
      </OverviewPanel>
      <LeadDialogs q={q} />
    </div>
  );
}
