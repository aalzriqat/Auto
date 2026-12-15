import { useEffect, useState } from "react";
import { usePaginatedQuery, useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { useOrg } from "@/components/providers/OrgProvider";
import { useTableControls } from "@/hooks/useTableControls";
import { usePermissions } from "@/hooks/use-permissions";
import { getCodedErrorMessage } from "@/lib/errors";
import { toast } from "@/components/ui/sonner";

export type Task = FunctionReturnType<typeof api.tasks.list>["page"][number];
export type TaskView =
  | "Open"
  | "Today"
  | "Late"
  | "Later"
  | "Closed"
  | "Cancelled"
  | "All";
type Action = "move" | "cancel" | "delete" | "edit" | "history" | "customer";
type Selection =
  | { kind: Action; task: Task }
  | { kind: "create"; task?: undefined };
const rank = { HIGH: 3, MEDIUM: 2, LOW: 1 };
const midnight = () => new Date().setHours(0, 0, 0, 0);

export function taskBucket(task: Task, today: number) {
  if (task.status === "COMPLETED") return "Closed";
  if (task.status === "CANCELLED") return "Cancelled";
  if (task.dueDate < today) return "Late";
  return task.dueDate < new Date(today).setHours(24, 0, 0, 0)
    ? "Today"
    : "Later";
}
export function useTaskQueue() {
  const { activeOrgId: orgId } = useOrg();
  const { locale, t } = useLanguage();
  const { hasPermission } = usePermissions();
  const canDelete = hasPermission("delete:tasks"),
    canCreate = hasPermission("create:tasks"),
    canEdit = hasPermission("edit:tasks"),
    canContact = hasPermission("view:customers");
  const {
    results: tasks,
    status,
    loadMore,
  } = usePaginatedQuery(api.tasks.list, orgId ? { orgId } : "skip", {
    initialNumItems: 100,
  });
  const updateTask = useMutation(api.tasks.update),
    softDeleteTask = useMutation(api.tasks.softDelete);
  const [view, setView] = useState<TaskView>("Open"),
    [priority, setPriority] = useState("all"),
    [assignee, setAssignee] = useState("all");
  const [selection, select] = useState<Selection | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [today, setToday] = useState(midnight);
  useEffect(() => {
    const refresh = () => setToday(midnight());
    const timer = setTimeout(
      refresh,
      Math.max(1, new Date(today).setHours(24, 0, 0, 0) - Date.now() + 50),
    );
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [today]);
  const controls = useTableControls<Task>({
    data: tasks,
    searchFields: (task) => [
      task.title,
      task.customerName,
      task.assigneeName,
      task.description,
      task.statusNote,
    ],
    defaultSortKey: "dueDate",
    sortAccessors: {
      dueDate: (task) => task.dueDate,
      priority: (task) => (task.priority ? rank[task.priority] : null),
    },
    pagination: { status, loadMore, batchSize: 100 },
  });
  const counts = {
    Open: 0,
    Today: 0,
    Late: 0,
    Later: 0,
    Closed: 0,
    Cancelled: 0,
    All: 0,
  };
  const rows = (controls.rows ?? []).filter((task) => {
    if (
      (priority !== "all" && task.priority !== priority) ||
      (assignee !== "all" && task.assignedTo !== assignee)
    )
      return false;
    const bucket = taskBucket(task, today);
    counts[bucket]++;
    counts.All++;
    if (task.status === "PENDING") counts.Open++;
    return (
      view === "All" ||
      view === bucket ||
      (view === "Open" && task.status === "PENDING")
    );
  });
  const people = Array.from(
    new Map((tasks ?? []).map((task) => [task.assignedTo, task.assigneeName])),
  );
  const filters =
    controls.sortKey !== "dueDate" ||
    controls.sortDir !== "asc" ||
    !!controls.search ||
    priority !== "all" ||
    assignee !== "all";
  function clear() {
    controls.setSearch("");
    controls.setSort("dueDate", "asc");
    setPriority("all");
    setAssignee("all");
    setView("All");
  }
  async function change(
    task: Task,
    action: "toggle" | "move" | "cancel" | "delete",
    reason = "",
    date?: Date,
  ) {
    if (!orgId || busy || (action === "delete" ? !canDelete : !canEdit)) return;
    const taskId = task._id,
      statusNote = reason.trim();
    if ((action === "move" || action === "cancel") && !statusNote) {
      toast.error(
        t(
          action === "move"
            ? "RescheduleReasonRequired"
            : "CancelReasonRequired",
        ),
      );
      return;
    }
    setBusy(taskId);
    try {
      switch (action) {
        case "toggle":
          await updateTask({
            orgId,
            taskId,
            status: task.status === "COMPLETED" ? "PENDING" : "COMPLETED",
          });
          if (task.status === "COMPLETED") {
            toast.success(t("QueueReopened"), { description: task.title });
          } else {
            toast.success(t("QueueDone"), {
              description: task.title,
              duration: 9000,
              action: {
                label: t("QueueUndo"),
                onClick: () =>
                  void change({ ...task, status: "COMPLETED" }, "toggle"),
              },
            });
          }
          break;
        case "move":
          if (!date || !Number.isFinite(date.getTime())) {
            toast.error(t("NewDateRequired"));
            return;
          }
          await updateTask({
            orgId,
            taskId,
            dueDate: date.getTime(),
            statusNote,
          });
          toast.success(t("TaskRescheduleSuccess"));
          break;
        case "cancel":
          await updateTask({ orgId, taskId, status: "CANCELLED", statusNote });
          toast.success(t("TaskCancelledSuccess"));
          break;
        case "delete":
          await softDeleteTask({ orgId, taskId });
          toast.success(t("TaskDeletedSuccess"));
          break;
      }
      if (action !== "toggle") select(null);
    } catch (error) {
      toast.error(getCodedErrorMessage(error, t) ?? t("TaskSaveFail"));
    } finally {
      setBusy(null);
    }
  }
  return {
    orgId,
    locale,
    t,
    canCreate,
    canEdit,
    canDelete,
    canContact,
    selection,
    select,
    busy,
    change,
    view,
    setView,
    priority,
    setPriority,
    assignee,
    setAssignee,
    people,
    counts,
    filters,
    clear,
    rows,
    today,
    controls,
    status,
    loadMore,
    empty: !tasks?.length && status === "Exhausted",
  };
}
export type Queue = ReturnType<typeof useTaskQueue>;
