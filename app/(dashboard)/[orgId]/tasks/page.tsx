"use client";
import { useState } from "react";
import { RoleGuard } from "@/components/auth/RoleGuard";
import { MoneySurfaceErrorBoundary } from "@/components/accounting/MoneySurfaceErrorBoundary";
import { useOrg } from "@/components/providers/OrgProvider";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { Button } from "@/components/ui/button";
import { useTaskQueue } from "@/components/tasks/useTaskQueue";
import { TaskWorkspace } from "@/components/tasks/TaskWorkspace";
import { TaskDialogs } from "@/components/tasks/TaskDialogs";

export default function TasksPage() {
  return (
    <RoleGuard permissions={["view:tasks"]}>
      <TasksContent />
    </RoleGuard>
  );
}
function TasksContent() {
  const { activeOrgId } = useOrg(),
    { t } = useLanguage();
  const [attempt, retry] = useState(0);
  return (
    <MoneySurfaceErrorBoundary
      key={activeOrgId + "-" + attempt}
      fallback={
        <div
          role="alert"
          className="grid justify-items-start gap-3 rounded-xl border bg-card p-5"
        >
          {t("QueueError")}
          <Button variant="outline" onClick={() => retry((n) => n + 1)}>
            {t("QueueRetry")}
          </Button>
        </div>
      }
    >
      <QueuePage />
    </MoneySurfaceErrorBoundary>
  );
}
function QueuePage() {
  const q = useTaskQueue();
  return (
    <>
      <TaskWorkspace q={q} />
      {q.selection && (
        <MoneySurfaceErrorBoundary
          fallback={
            <div role="alert" className="rounded-xl border bg-card p-4">
              {q.t("QueueError")}{" "}
              <Button onClick={() => q.select(null)}>{q.t("Close")}</Button>
            </div>
          }
        >
          <TaskDialogs q={q} />
        </MoneySurfaceErrorBoundary>
      )}
    </>
  );
}
