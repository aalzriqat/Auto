"use client";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { useOrg } from "@/components/providers/OrgProvider";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { ActionDialog } from "@/components/ui/ActionDialog";
import { History } from "lucide-react";
import type { Task } from "./useTaskQueue";
const labels: Record<string, string> = {
  CREATE: "Created",
  UPDATE: "Updated",
  RESCHEDULE: "Rescheduled",
  CANCEL: "Cancelled",
  STATUS_CHANGE: "StatusChanged",
};
export function TaskHistoryDialog({
  open,
  onOpenChange,
  task,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  task: Task;
}) {
  const { activeOrgId } = useOrg();
  const { t, locale } = useLanguage();
  const history = useQuery(
    api.tasks.getHistory,
    activeOrgId && task ? { orgId: activeOrgId, taskId: task._id } : "skip",
  );
  return (
    <ActionDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("TaskHistory")}
      icon={History}
      description={task.title}
    >
      {!history?.length ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t(history ? "NoHistoryFound" : "LoadingHistory")}
        </p>
      ) : (
        <ol className="ms-2 space-y-6 border-s ps-5">
          {history.map((entry) => (
            <li key={entry._id} className="relative text-sm">
              <span className="absolute -start-[26px] top-1.5 size-2.5 rounded-full bg-indigo-500 ring-4 ring-card" />
              <div className="flex flex-wrap items-center gap-2">
                <strong>{t(labels[entry.action] ?? entry.action)}</strong>
                <bdi>{entry.userName}</bdi>
              </div>
              <time className="text-xs text-muted-foreground">
                {new Date(entry._creationTime).toLocaleString(
                  locale === "ar" ? "ar-JO" : "en-GB",
                  {
                    dateStyle: "medium",
                    timeStyle: "short",
                    numberingSystem: "latn",
                  },
                )}
              </time>
              <p className="mt-2">
                <bdi>{entry.details}</bdi>
              </p>
              {entry.note && (
                <p className="mt-2 rounded-lg bg-muted p-3">
                  {t("QueueNote")} · <bdi>{entry.note}</bdi>
                </p>
              )}
            </li>
          ))}
        </ol>
      )}
    </ActionDialog>
  );
}
