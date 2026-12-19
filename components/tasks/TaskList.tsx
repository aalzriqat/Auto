import {
  Check,
  CalendarClock,
  History,
  Ellipsis,
  Mail,
  Phone,
  Printer,
  Trash2,
  Pencil,
  RotateCcw,
  UserRound,
  UserRoundCheck,
  Ban,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { taskBucket, type Queue, type Task } from "./useTaskQueue";

function TaskActions({ q, task }: { q: Queue; task: Task }) {
  const { t, select } = q,
    done = task.status === "COMPLETED",
    Toggle = done ? RotateCcw : Check;
  const label = (key: string) => t(key) + " · " + task.title;
  return (
    <div className="flex flex-wrap items-center justify-end gap-1 max-xl:col-span-2 xl:flex-nowrap">
      {q.canEdit && (
        <>
          <Button
            variant="outline"
            size="sm"
            className="xl:px-2 rounded-lg text-indigo-700 dark:text-indigo-300 max-xl:me-auto max-xl:h-10"
            disabled={!!q.busy}
            aria-label={label(done ? "QueueReopen" : "QueueComplete")}
            title={t(done ? "QueueReopen" : "QueueComplete")}
            onClick={() => q.change(task, "toggle")}
          >
            <Toggle />
            <span>{t(done ? "QueueReopen" : "QueueComplete")}</span>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="max-xl:h-10 px-2"
            title={t("QueueMove")}
            aria-label={label("QueueMove")}
            onClick={() => select({ kind: "move", task })}
          >
            <CalendarClock />
            {t("QueueMove")}
          </Button>
        </>
      )}
      <DropdownMenu dir={q.locale === "ar" ? "rtl" : "ltr"}>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" aria-label={label("QueueMore")}>
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="min-w-44 rounded-xl p-1.5 [&_[role=menuitem]]:min-h-10"
        >
          {q.canEdit && (
            <DropdownMenuItem onSelect={() => select({ kind: "edit", task })}>
              <Pencil />
              {t("EditTask")}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={() => select({ kind: "history", task })}>
            <History />
            {t("TaskHistory")}
          </DropdownMenuItem>
          {(q.canEdit || q.canDelete) && <DropdownMenuSeparator />}
          {q.canEdit && (
            <DropdownMenuItem
              className="text-rose-700 focus:text-rose-800 dark:text-rose-300 dark:focus:text-rose-200"
              onSelect={() => select({ kind: "cancel", task })}
            >
              <Ban />
              {t("CancelTask")}
            </DropdownMenuItem>
          )}
          {q.canDelete && (
            <DropdownMenuItem
              className="text-rose-700 focus:text-rose-800 dark:text-rose-300 dark:focus:text-rose-200"
              onSelect={() => select({ kind: "delete", task })}
            >
              <Trash2 />
              {t("DeleteTask")}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
function Customer({ q, task }: { q: Queue; task: Task }) {
  const method = task.communicationMethod;
  const Icon =
    method === "EMAIL"
      ? Mail
      : method === "FAX"
        ? Printer
        : method === "PHONE"
          ? Phone
          : UserRound;
  const name = task.customerName;
  const label =
    method === "PHONE"
      ? q.t("Call")
      : method === "EMAIL"
        ? q.t("QueueEmail")
        : method === "FAX"
          ? q.t("Fax")
          : q.t("QueueContact");
  if (!q.canContact || !name || !task.customerId) {
    return (
      <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
        <Icon className="size-4 shrink-0" />
        <span>
          <bdi>{name || q.t("QueueGeneral")}</bdi>
          {method && (
            <span className="ms-1 text-xs">
              {q.t(
                method === "PHONE"
                  ? "Phone"
                  : method === "EMAIL"
                    ? "Email"
                    : "Fax",
              )}
            </span>
          )}
        </span>
      </span>
    );
  }
  // The task list carries only the customer ID and display name. Contact
  // addresses are available inside the permission-guarded details dialog.
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      aria-label={[label, name, q.t("CustomerDetails")].join(" · ")}
      onClick={() => q.select({ kind: "customer", task })}
      className="group flex min-h-9 min-w-0 flex-wrap items-center gap-x-2 rounded-md text-start text-sm font-medium xl:flex-col xl:items-start"
    >
      <bdi>{name}</bdi>
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-700 underline underline-offset-2 group-hover:decoration-2 dark:text-indigo-300">
        <Icon className="size-3.5 shrink-0" />
        {label}
      </span>
    </button>
  );
}

const columns =
  "xl:grid-cols-[7rem_minmax(0,1.9fr)_minmax(7rem,1fr)_minmax(7rem,0.9fr)_17rem] xl:gap-3";

export function TaskList({ q }: { q: Queue }) {
  const { t, today } = q;
  const language = q.locale === "ar" ? "ar-JO" : "en-GB";
  const time = new Intl.DateTimeFormat(language, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    numberingSystem: "latn",
  });
  const date = new Intl.DateTimeFormat(language, {
    month: "short",
    day: "numeric",
    numberingSystem: "latn",
  });
  const fullDate = new Intl.DateTimeFormat(language, {
    month: "short",
    day: "numeric",
    year: "numeric",
    numberingSystem: "latn",
  });
  const currentYear = new Date(today).getFullYear();
  const header = (
    <div
      aria-hidden="true"
      className={
        columns +
        " hidden xl:grid border-b border-s-2 border-s-transparent px-2 py-1.5 text-xs font-semibold text-muted-foreground"
      }
    >
      <span>{t("QueueDue")}</span>
      <span>{t("Task")}</span>
      <span>{t("QueueCustomer")}</span>
      <span>{t("AssignedTo")}</span>
      <span className="text-center">{t("Actions")}</span>
    </div>
  );
  if (q.controls.sortKey !== "dueDate")
    return (
      <>
        {header}
        {renderRows(q.rows)}
      </>
    );
  const groups = new Map<string, Task[]>();
  for (const task of q.rows) {
    const bucket = taskBucket(task, today);
    const group = groups.get(bucket) ?? [];
    group.push(task);
    groups.set(bucket, group);
  }
  return (
    <>
      {header}
      {Array.from(groups, ([bucket, rows]) => (
        <section key={bucket}>
          <h3
            className={
              "flex items-center gap-2 border-b py-1 text-sm font-bold " +
              (bucket === "Late" ? "text-rose-700 dark:text-rose-300" : "")
            }
          >
            {t("Queue" + bucket)}
            <span className="rounded-full bg-muted px-2 text-xs leading-5 tabular-nums">
              {rows.length}
            </span>
          </h3>
          {renderRows(rows)}
        </section>
      ))}
    </>
  );

  function renderRows(rows: Task[]) {
    return (
      <ul
        aria-label={t("QueueHeading")}
        className="divide-y [overflow-wrap:anywhere]"
      >
        {rows.map((task) => {
          const bucket = taskBucket(task, today),
            valid = Number.isFinite(new Date(task.dueDate).getTime());
          const formatter =
            new Date(task.dueDate).getFullYear() === currentYear
              ? date
              : fullDate;
          const day = valid ? formatter.format(task.dueDate) : "—";
          const priority = task.priority;
          return (
            <li
              data-task={task._id}
              data-overdue={bucket === "Late"}
              key={task._id}
              className={
                columns +
                " grid border-s-2 border-s-transparent data-[overdue=true]:border-s-rose-500 data-[overdue=true]:bg-rose-500/[0.04] px-2 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-0.5 py-2 sm:gap-y-2 xl:py-1.5"
              }
            >
              <div className="flex flex-wrap items-center gap-2 text-xs xl:col-span-1 xl:flex-col xl:items-start xl:gap-0.5">
                <span
                  className={
                    q.controls.sortKey === "dueDate"
                      ? "sr-only"
                      : "inline-flex items-center gap-1.5 font-semibold " +
                        {
                          Late: "text-rose-700 dark:text-rose-300",
                          Today: "text-indigo-700 dark:text-indigo-300",
                          Later: "text-slate-600 dark:text-slate-300",
                          Closed: "text-emerald-700 dark:text-emerald-300",
                          Cancelled: "text-muted-foreground",
                        }[bucket]
                  }
                >
                  <span className="size-1.5 rounded-full bg-current" />
                  {bucket === "Today" ? t("Today") : t("Queue" + bucket)}
                </span>
                <time
                  className="font-medium tabular-nums"
                  dateTime={
                    valid ? new Date(task.dueDate).toISOString() : undefined
                  }
                >
                  {bucket !== "Today" && day + " · "}
                  <bdi dir="ltr">{valid ? time.format(task.dueDate) : "—"}</bdi>
                </time>
                {priority && (
                  <span
                    className={
                      "whitespace-nowrap rounded-md px-1.5 py-px text-xs font-semibold " +
                      {
                        HIGH: "bg-rose-500/10 text-rose-800 dark:text-rose-300",
                        MEDIUM:
                          "bg-amber-500/10 text-amber-900 dark:text-amber-300",
                        LOW: "bg-slate-500/10 text-slate-600 dark:text-slate-300",
                      }[priority]
                    }
                  >
                    {t(
                      priority === "HIGH"
                        ? "High"
                        : priority === "MEDIUM"
                          ? "Medium"
                          : "Low",
                    )}
                  </span>
                )}
              </div>
              <div className="col-span-2 min-w-0 xl:col-span-1">
                <div className="flex min-w-0 items-center gap-1">
                  <h3
                    className={
                      "text-[15px] font-semibold " +
                      (bucket === "Cancelled" ? "line-through" : "")
                    }
                  >
                    {q.canEdit ? (
                      <button
                        className="inline-flex min-h-7 items-center gap-1.5 rounded text-start hover:underline"
                        aria-label={t("EditTask") + " · " + task.title}
                        onClick={() => q.select({ kind: "edit", task })}
                      >
                        <bdi>{task.title}</bdi>
                        <Pencil className="size-3.5 shrink-0 text-muted-foreground" />
                      </button>
                    ) : (
                      <bdi>{task.title}</bdi>
                    )}
                  </h3>
                  <button
                    title={t("TaskHistory")}
                    aria-label={t("TaskHistory") + " · " + task.title}
                    onClick={() => q.select({ kind: "history", task })}
                    className="grid size-7 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    <History className="size-4" />
                  </button>
                </div>
                {task.description && (
                  <p className="text-sm text-muted-foreground xl:text-[13px] xl:leading-4">
                    <bdi>{task.description}</bdi>
                  </p>
                )}
                {task.statusNote && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {t("QueueNote")} · <bdi>{task.statusNote}</bdi>
                  </p>
                )}
              </div>
              <div className="min-w-0 max-xl:col-span-2">
                <Customer task={task} q={q} />
              </div>
              <div className="flex items-center gap-2 text-sm max-xl:col-start-2 max-xl:row-start-1 max-xl:justify-end max-xl:text-xs xl:col-auto">
                <UserRoundCheck className="size-4 shrink-0 text-muted-foreground" />
                <span className="sr-only">{t("AssignedTo")}</span>
                <bdi>{task.assigneeName || t("NoAssigned")}</bdi>
              </div>
              <TaskActions q={q} task={task} />
            </li>
          );
        })}
      </ul>
    );
  }
}
