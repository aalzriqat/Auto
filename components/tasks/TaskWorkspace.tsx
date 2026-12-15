import { useState } from "react";
import { createPortal, flushSync } from "react-dom";
import {
  CalendarDays,
  ClipboardList,
  AlarmClock,
  Clock3,
  Search,
  Printer,
  Plus,
  CheckCheck,
  ChevronDown,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { OverviewPanel, IconTile } from "@/components/ui/OverviewPanel";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/sonner";
import { TaskList } from "./TaskList";
import { taskBucket, type Queue, type TaskView } from "./useTaskQueue";

const shortcuts = [
  ["Open", ClipboardList, "text-teal-200"],
  ["Late", AlarmClock, "text-rose-200"],
  ["Today", Clock3, "text-amber-200"],
  ["Later", CalendarDays, "text-sky-200"],
] as const;
function Summary({ q }: { q: Queue }) {
  return (
    <OverviewPanel
      featured
      className="grid grid-cols-2 gap-1 p-1 sm:p-2 sm:grid-cols-4"
    >
      {shortcuts.map(([key, icon, color]) => (
        <button
          key={key}
          type="button"
          aria-pressed={q.view === key}
          aria-controls="task-queue"
          onClick={() => q.setView(key)}
          className="rounded-xl hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-white aria-pressed:bg-white/20 aria-pressed:ring-1 aria-pressed:ring-inset aria-pressed:ring-white/70 flex min-w-0 items-center gap-2 p-1.5 text-start sm:gap-3 lg:px-4 lg:py-2"
        >
          <IconTile icon={icon} color={"bg-white/10 " + color} />
          <span className="flex flex-col gap-0.5">
            <span className="text-xs font-medium text-indigo-100 sm:text-sm">
              {q.t("Queue" + key)}
            </span>
            <strong className="text-xl leading-tight tabular-nums sm:text-2xl">
              {q.counts[key]}
            </strong>
          </span>
        </button>
      ))}
    </OverviewPanel>
  );
}
function Choice({
  label,
  options,
  value,
  change,
}: {
  label: string;
  options: [string, string][];
  value: string;
  change: (key: string) => void;
}) {
  return (
    <label className="relative block min-w-0">
      <span className="sr-only">{label}</span>
      <select
        className="h-10 w-full appearance-none truncate rounded-lg border bg-card ps-3 pe-8 text-sm focus-visible:ring-2 focus-visible:ring-ring dark:[color-scheme:dark]"
        value={value}
        onChange={(e) => change(e.target.value)}
      >
        {options.map(([key, text]) => (
          <option value={key} key={key}>
            {text}
          </option>
        ))}
      </select>
      <ChevronDown className="pointer-events-none absolute end-2 top-3 size-4 text-muted-foreground" />
    </label>
  );
}
function Controls({ q }: { q: Queue }) {
  const [expanded, setExpanded] = useState(false);
  const { t, controls } = q;
  const staff: [string, string][] = [
    ["all", t("QueueEveryone")],
    ...q.people.map(([id, name]): [string, string] => [
      id,
      name || t("NoAssigned"),
    ]),
  ];
  const priorities: [string, string][] = [
    ["all", t("AllPriorities")],
    ["HIGH", t("High")],
    ["MEDIUM", t("Medium")],
    ["LOW", t("Low")],
  ];
  const order: [string, string][] = [
    ["dueDate-asc", t("QueueSoon")],
    ["dueDate-desc", t("QueueLast")],
    ["priority-desc", t("QueueHigh")],
    ["priority-asc", t("QueueLow")],
  ];
  const active = [
    {
      label: t("AssignedTo"),
      options: staff,
      value: q.assignee,
      clear: () => q.setAssignee("all"),
    },
    {
      label: t("Priority"),
      options: priorities,
      value: q.priority,
      clear: () => q.setPriority("all"),
    },
    {
      label: t("QueueSort"),
      options: order,
      value: controls.sortKey + "-" + controls.sortDir,
      clear: () => controls.setSort("dueDate", "asc"),
    },
  ].filter((item) => item.value !== item.options[0][0]);
  const count = active.length;
  return (
    <div className="grid grid-cols-2 gap-2 md:grid-cols-4 xl:grid-cols-[minmax(14rem,2fr)_repeat(4,minmax(0,1fr))]">
      <div className="relative col-span-2 md:col-span-4 xl:col-span-1">
        <Search className="absolute start-3 top-3 size-4 text-muted-foreground" />
        <Input
          type="search"
          aria-label={t("QueueSearch")}
          placeholder={t("QueueSearch")}
          value={controls.search}
          onChange={(e) => controls.setSearch(e.target.value)}
          className="h-10 rounded-lg ps-9"
        />
      </div>
      {count > 0 && (
        <div className="col-span-2 flex flex-wrap gap-1 md:hidden">
          {active.map(({ label, options, value, clear }) => {
            const text = options.find(([id]) => id === value)?.[1] || label;
            return (
              <button
                key={label}
                type="button"
                aria-label={[t("QueueRemoveFilter"), label, text].join(" · ")}
                className="inline-flex min-h-8 max-w-full items-center gap-1 rounded-full bg-indigo-500/10 px-2.5 text-xs font-medium text-indigo-800 dark:text-indigo-200"
                onClick={clear}
              >
                <bdi className="[overflow-wrap:anywhere]">{text}</bdi>
                <X className="size-3.5 shrink-0" />
              </button>
            );
          })}
        </div>
      )}
      <Choice
        label={t("QueueView")}
        value={q.view}
        change={(v) => q.setView(v as TaskView)}
        options={[
          "Open",
          "Late",
          "Today",
          "Later",
          "Closed",
          "Cancelled",
          "All",
        ].map((v) => [v, t("Queue" + v)])}
      />
      <Button
        type="button"
        variant={count ? "secondary" : "outline"}
        className="h-10 rounded-lg md:hidden"
        aria-controls="queue-filters"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <SlidersHorizontal />
        {t("QueueFilters")}
        {count > 0 && (
          <span className="rounded-full bg-primary px-2 text-primary-foreground">
            {count}
          </span>
        )}
      </Button>
      <div
        id="queue-filters"
        className={expanded ? "contents" : "hidden md:contents"}
      >
        <Choice
          label={t("AssignedTo")}
          value={q.assignee}
          change={q.setAssignee}
          options={staff}
        />
        <Choice
          label={t("Priority")}
          value={q.priority}
          change={q.setPriority}
          options={priorities}
        />
        <Choice
          label={t("QueueSort")}
          value={controls.sortKey + "-" + controls.sortDir}
          change={(v) => {
            const [key, dir] = v.split("-");
            controls.setSort(key, dir === "desc" ? "desc" : "asc");
          }}
          options={order}
        />
      </div>
    </div>
  );
}
function PrintTasks({ q }: { q: Queue }) {
  const [printing, setPrinting] = useState(false);
  const { t } = q;
  async function print() {
    try {
      flushSync(() => setPrinting(true));
      await document.fonts.ready;
      if (document.getElementById("tasks-print")) window.print();
    } catch {
      toast.error(t("QueuePrintFail"));
    } finally {
      setPrinting(false);
    }
  }
  return (
    <>
      <Button
        disabled={!q.rows.length || printing}
        variant="outline"
        aria-label={t("QueuePrint")}
        title={t("QueuePrint")}
        className="h-10 rounded-xl max-sm:w-10"
        onClick={print}
      >
        <Printer />
        <span className="max-sm:hidden">{t("QueuePrint")}</span>
      </Button>
      {printing &&
        createPortal(
          <div
            id="tasks-print"
            className="hidden"
            dir={q.locale === "ar" ? "rtl" : "ltr"}
          >
            <style>{`@media print{body>:not(#tasks-print){display:none!important}html,body{overflow:visible!important;height:auto!important;background:white!important}#tasks-print{display:block!important;color:black}#tasks-print li{break-inside:avoid}}`}</style>
            <h1 className="text-xl font-bold">
              {t("Tasks")} · {t("Queue" + q.view)} ({q.rows.length})
            </h1>
            {q.status !== "Exhausted" && <p>{t("QueueLoaded")}</p>}
            <ol className="divide-y">
              {q.rows.map((task) => (
                <li
                  className="py-3 text-sm [overflow-wrap:anywhere]"
                  key={task._id}
                >
                  <strong>{task.title}</strong> ·{" "}
                  {t("Queue" + taskBucket(task, q.today))} ·{" "}
                  {new Date(task.dueDate).toLocaleString(
                    q.locale === "ar" ? "ar-JO" : "en-GB",
                  )}
                  <p>
                    {task.assigneeName} · {task.customerName}{" "}
                    {task.priority &&
                      t(
                        task.priority === "HIGH"
                          ? "High"
                          : task.priority === "LOW"
                            ? "Low"
                            : "Medium",
                      )}
                  </p>
                  <p>{task.description}</p>
                  <p>{task.statusNote}</p>
                </li>
              ))}
            </ol>
          </div>,
          document.body,
        )}
    </>
  );
}
export function TaskWorkspace({ q }: { q: Queue }) {
  const { t, controls } = q;
  const loading = q.status === "LoadingFirstPage" || !q.orgId;
  return (
    <div className="mx-auto max-w-[1400px] space-y-4 pb-6">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-bold tracking-tight rtl:tracking-normal">
          {t("Tasks")}
        </h1>
        <div className="flex items-center gap-2">
          {!loading && !q.empty && <PrintTasks q={q} />}
          {q.canCreate && (
            <Button
              className="h-10 rounded-xl bg-indigo-700 font-semibold text-white hover:bg-indigo-800"
              onClick={() => q.select({ kind: "create" })}
            >
              <Plus />
              {t("ScheduleTask")}
            </Button>
          )}
        </div>
      </header>
      {loading ? (
        <OverviewPanel>
          <p role="status">{t("LoadingTasks")}</p>
        </OverviewPanel>
      ) : q.empty ? (
        <OverviewPanel featured className="items-start gap-3 sm:p-8">
          <IconTile icon={CalendarDays} color="bg-teal-300/10 text-teal-200" />
          <h2 className="text-xl font-bold">{t("QueueEmpty")}</h2>
          {q.canCreate && (
            <p className="text-sm text-indigo-100">{t("QueueEmptyHint")}</p>
          )}
        </OverviewPanel>
      ) : (
        <>
          <Summary q={q} />
          <OverviewPanel className="p-3 sm:p-5">
            <div className="mb-2 sm:mb-2 flex flex-wrap items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 text-lg font-semibold">
                {t("QueueHeading")}
                <span
                  role="status"
                  className="rounded-full bg-muted px-2 text-sm tabular-nums"
                >
                  {q.rows.length}
                </span>
              </h2>
              {q.status !== "Exhausted" && (
                <span role="status" className="text-xs text-muted-foreground">
                  {t(
                    controls.isAutoLoading || q.status === "LoadingMore"
                      ? "QueueLoading"
                      : "QueueLoaded",
                  )}
                </span>
              )}
              {q.filters && (
                <Button size="sm" variant="ghost" onClick={q.clear}>
                  {t("QueueReset")}
                </Button>
              )}
            </div>
            <Controls q={q} />
            <div id="task-queue" className="mt-2 border-t">
              {q.rows.length ? (
                <TaskList q={q} />
              ) : (
                !controls.isAutoLoading && (
                  <div className="grid justify-items-center gap-3 py-10 text-sm">
                    <CheckCheck className="text-teal-600" />
                    {t("QueueNone")}
                    <Button variant="outline" onClick={q.clear}>
                      {t("QueueReset")}
                    </Button>
                  </div>
                )
              )}
            </div>
            {!controls.isAutoLoading && q.status === "CanLoadMore" && (
              <Button
                className="mt-2 w-full"
                variant="outline"
                onClick={() => q.loadMore(100)}
              >
                {t("LoadMore")}
              </Button>
            )}
          </OverviewPanel>
        </>
      )}
    </div>
  );
}
