"use client";
import { useEffect, useState } from "react";
import { useForm, Controller } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery, useMutation, usePaginatedQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useOrg } from "@/components/providers/OrgProvider";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { toast } from "@/components/ui/sonner";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { ActionDialog } from "@/components/ui/ActionDialog";
import { CalendarPlus, Pencil } from "lucide-react";
import {
  taskSchema,
  type TaskFormValues,
  type TaskDialogProps,
} from "./task.schema";
import { DueField, TaskLookup } from "./TaskFields";
import { getCodedErrorMessage } from "@/lib/errors";

export function TaskDialog({ open, onOpenChange, task }: TaskDialogProps) {
  const { activeOrgId } = useOrg();
  const { t } = useLanguage();
  const { results: memberships, status } = usePaginatedQuery(
    api.memberships.list,
    activeOrgId ? { orgId: activeOrgId } : "skip",
    { initialNumItems: 100 },
  );
  const { results: customers } = usePaginatedQuery(
    api.customers.list,
    activeOrgId ? { orgId: activeOrgId } : "skip",
    { initialNumItems: 100 },
  );
  const vehicles = useQuery(
    api.vehicles.listAll,
    activeOrgId ? { orgId: activeOrgId } : "skip",
  );
  const createTask = useMutation(api.tasks.create);
  const updateTask = useMutation(api.tasks.update);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const {
    register,
    control,
    setValue,
    getValues,
    handleSubmit,
    formState: { errors },
  } = useForm<TaskFormValues>({
    resolver: zodResolver(taskSchema),
    defaultValues: {
      title: task?.title ?? "",
      description: task?.description || "",
      dueDate: task ? new Date(task.dueDate) : new Date(),
      assignedTo: task?.assignedTo ?? "",
      customerId: task?.customerId || "none",
      vehicleId: task?.vehicleId || "none",
      communicationMethod: task?.communicationMethod || "none",
      priority: task?.priority || "none",
      status: task?.status ?? "PENDING",
    },
  });
  const firstMember = memberships?.find((m) => m.userId)?.userId;
  useEffect(() => {
    if (!task && firstMember && !getValues("assignedTo"))
      setValue("assignedTo", firstMember);
  }, [task, firstMember, getValues, setValue]);
  const onSubmit = async (values: TaskFormValues) => {
    if (!activeOrgId) return;
    setIsSubmitting(true);
    try {
      const dueDate = values.dueDate.getTime();
      const status = values.status as "PENDING" | "COMPLETED" | "CANCELLED";
      const customerId =
        values.customerId === "none"
          ? undefined
          : (values.customerId as Id<"customers">);
      const vehicleId =
        values.vehicleId === "none"
          ? undefined
          : (values.vehicleId as Id<"vehicles">);
      const communicationMethod =
        values.communicationMethod === "none"
          ? undefined
          : (values.communicationMethod as "PHONE" | "EMAIL" | "FAX");
      const priority =
        values.priority === "none"
          ? undefined
          : (values.priority as "HIGH" | "MEDIUM" | "LOW");

      if (task) {
        await updateTask({
          orgId: activeOrgId,
          taskId: task._id,
          title: values.title,
          description: values.description,
          dueDate: dueDate,
          assignedTo: values.assignedTo as Id<"users">,
          customerId: customerId === undefined ? null : customerId,
          vehicleId: vehicleId === undefined ? null : vehicleId,
          status: status,
          priority: priority,
          communicationMethod: communicationMethod,
        });
        toast.success(t("TaskUpdatedSuccess") || "Task updated successfully");
      } else {
        await createTask({
          orgId: activeOrgId,
          title: values.title,
          description: values.description,
          dueDate: dueDate,
          assignedTo: values.assignedTo as Id<"users">,
          customerId: customerId,
          vehicleId: vehicleId,
          status: status,
          priority: priority,
          communicationMethod: communicationMethod,
        });
        toast.success(t("TaskCreatedSuccess") || "Task created successfully!");
      }
      onOpenChange(false);
    } catch (error) {
      toast.error(getCodedErrorMessage(error, t) ?? t("TaskSaveFail"));
    } finally {
      setIsSubmitting(false);
    }
  };

  const submit = t(task ? "SaveChanges" : "CreateTask");
  const choice =
    "h-9 w-full min-w-0 rounded-md border bg-background px-2 font-normal dark:[color-scheme:dark]";
  return (
    <ActionDialog
      open={open}
      onOpenChange={onOpenChange}
      wide
      icon={task ? Pencil : CalendarPlus}
      title={t(task ? "EditTask" : "CreateTask")}
      description={t(task ? "UpdateTaskDesc" : "CreateTaskDesc")}
      actions={
        <>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            {t("Cancel")}
          </Button>
          <Button
            type="submit"
            form="task-editor"
            disabled={isSubmitting || status === "LoadingFirstPage"}
          >
            {isSubmitting ? t("Saving") : submit}
          </Button>
        </>
      }
    >
      <form
        id="task-editor"
        onSubmit={handleSubmit(onSubmit)}
        className="grid grid-cols-2 gap-3 text-sm font-medium [&_label]:grid [&_label]:min-w-0 [&_label]:gap-2"
      >
        <label className="col-span-2">
          {t("TaskTitle")}
          <Input
            placeholder={t("TaskTitlePlaceholder")}
            {...register("title")}
            required
            aria-invalid={!!errors.title}
          />
          {errors.title && <span role="alert">{t("QueueRequired")}</span>}
        </label>
        <div className="col-span-2 grid gap-4 sm:grid-cols-2">
          <Controller
            name="dueDate"
            control={control}
            render={({ field }) => (
              <DueField value={field.value} change={field.onChange} />
            )}
          />
          {status === "LoadingFirstPage" ? (
            <p role="status">{t("Loading")}</p>
          ) : (
            <Controller
              control={control}
              name="assignedTo"
              render={({ field }) => (
                <TaskLookup
                  label={t("AssignTo")}
                  placeholder={t("SelectTeamMember")}
                  value={field.value}
                  change={field.onChange}
                  error={!!errors.assignedTo}
                  options={(memberships ?? []).map((m) => ({
                    id: m.userId,
                    name: m.userName,
                    detail: m.roleName,
                  }))}
                />
              )}
            />
          )}
        </div>
        <label>
          {t("Priority")}
          <select className={choice} {...register("priority")}>
            <option value="none">{t("QueueUnspecified")}</option>
            <option value="HIGH">{t("High")}</option>
            <option value="MEDIUM">{t("Medium")}</option>
            <option value="LOW">{t("Low")}</option>
          </select>
        </label>
        <label>
          {t("Status")}
          <select className={choice} {...register("status")}>
            <option value="PENDING">{t("TaskPending")}</option>
            <option value="COMPLETED">{t("TaskCompleted")}</option>
            {task?.status === "CANCELLED" && (
              <option value="CANCELLED">{t("Cancelled")}</option>
            )}
          </select>
        </label>
        <fieldset className="col-span-2 grid min-w-0 gap-3 rounded-xl border bg-muted/25 p-3 grid-cols-2">
          <legend className="px-1 font-semibold">{t("QueueLinks")}</legend>
          <Controller
            name="customerId"
            control={control}
            render={({ field }) => (
              <TaskLookup
                clearable
                label={t("RelatedCustomer")}
                placeholder={t("SelectCustomer")}
                value={field.value}
                change={field.onChange}
                options={(customers ?? []).map((c) => ({
                  id: c._id,
                  name: c.firstName + " " + c.lastName,
                  detail: c.phone,
                }))}
              />
            )}
          />
          <Controller
            name="vehicleId"
            control={control}
            render={({ field }) => (
              <TaskLookup
                clearable
                label={t("RelatedVehicle")}
                placeholder={t("SelectVehicle")}
                value={field.value}
                change={field.onChange}
                options={(vehicles ?? []).map((v) => ({
                  id: v._id,
                  name: [v.year, v.make, v.model].join(" "),
                  detail: v.vin,
                }))}
              />
            )}
          />
          <label className="col-span-2">
            {t("PreferredCommunication")}
            <select className={choice} {...register("communicationMethod")}>
              <option value="none">{t("QueueUnspecified")}</option>
              <option value="PHONE">{t("Phone")}</option>
              <option value="EMAIL">{t("Email")}</option>
              <option value="FAX">{t("Fax")}</option>
            </select>
          </label>
        </fieldset>
        <label className="col-span-2">
          {t("DescriptionNotes")}
          <textarea
            className="min-h-16 w-full rounded-lg border bg-background px-3 py-2 font-normal"
            placeholder={t("TaskDetailsPlaceholder")}
            {...register("description")}
          />
        </label>
      </form>
    </ActionDialog>
  );
}
