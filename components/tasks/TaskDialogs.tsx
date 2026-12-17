import { useState } from "react";
import { Ban, Trash2, CalendarClock } from "lucide-react";
import { RoleGuard } from "@/components/auth/RoleGuard";
import { CustomerDetailsDialog } from "@/components/customers/CustomerDetailsDialog";
import { ActionDialog } from "@/components/ui/ActionDialog";
import { Button } from "@/components/ui/button";
import { TaskDialog } from "./TaskDialog";
import { TaskHistoryDialog } from "./TaskHistoryDialog";
import { DueField } from "./TaskFields";
import type { Queue } from "./useTaskQueue";

export function TaskDialogs({ q }: { q: Queue }) {
  const { selection, t, busy } = q;
  const [note, setNote] = useState("");
  const [date, setDate] = useState<Date | undefined>(() =>
    selection?.task ? new Date(selection.task.dueDate) : undefined,
  );
  if (!selection) return null;
  const { task, kind } = selection;
  const close = () => {
    if (!busy) q.select(null);
  };
  if (kind === "create" || kind === "edit")
    return (kind === "create" ? q.canCreate : q.canEdit) ? (
      <TaskDialog open onOpenChange={close} task={task} />
    ) : null;
  if (kind === "history")
    return <TaskHistoryDialog open onOpenChange={close} task={task} />;
  if (kind === "customer")
    return (
      <RoleGuard permissions={["view:customers"]}>
        <CustomerDetailsDialog
          taskContext={task.title}
          customerId={task.customerId ?? null}
          open
          onOpenChange={close}
        />
      </RoleGuard>
    );
  const move = kind === "move",
    remove = kind === "delete";
  if (remove ? !q.canDelete : !q.canEdit) return null;
  const title = t(
    move ? "RescheduleTask" : remove ? "DeleteTask" : "CancelTask",
  );
  return (
    <ActionDialog
      open
      onOpenChange={close}
      title={title}
      icon={move ? CalendarClock : remove ? Trash2 : Ban}
      danger={!move}
      description={task.title}
      actions={
        <>
          <Button variant="outline" onClick={close} disabled={!!busy}>
            {t(kind === "cancel" ? "KeepTask" : "Cancel")}
          </Button>
          <Button
            variant={move ? "default" : "destructive"}
            disabled={!!busy}
            form="task-change"
            type="submit"
          >
            {t(
              move
                ? "SaveChanges"
                : remove
                  ? "DeleteTaskConfirm"
                  : "CancelTask",
            )}
          </Button>
        </>
      }
    >
      <form
        id="task-change"
        className="grid gap-4 text-sm"
        onSubmit={(e) => {
          e.preventDefault();
          void q.change(task, kind, note, date);
        }}
      >
        <p>
          {t(
            move
              ? "RescheduleTaskDesc"
              : remove
                ? "DeleteTaskDesc"
                : "CancelTaskDesc",
          )}
        </p>
        {move && <DueField value={date} change={setDate} />}
        {!remove && (
          <label className="grid gap-2 font-medium">
            {t("NoteReason")} *
            <textarea
              required
              value={note}
              className="min-h-24 rounded-lg border bg-background p-3 font-normal"
              placeholder={t(move ? "RescheduleReason" : "CancelReason")}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
        )}
      </form>
    </ActionDialog>
  );
}
