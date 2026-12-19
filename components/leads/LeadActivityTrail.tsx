"use client";

import {leadSource} from "./leadDisplay";
import {leadDate} from "./leadDates";
import { useState } from "react";
import { useQuery, useMutation } from "convex/react";
import { Bot, PlusCircle, ArrowRightLeft, UserCheck, UserMinus, Pencil, Trash2, RotateCcw, MessageSquare, Loader2 } from "lucide-react";

import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { toast } from "@/components/ui/sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { translatePipelineStageLabel } from "@/lib/i18n/defaultLabels";
import { cn } from "@/lib/utils";
import { getCodedErrorMessage } from "@/lib/errors";

interface LeadActivityTrailProps {
  orgId: Id<"organizations">;
  leadId: Id<"leads">;
  /** Hidden for a deleted lead, whose trail is history rather than a working log. */
  canAddUpdates?: boolean;
}

/** Mirrors MAX_NOTE_LENGTH in convex/utils/leadActivity.ts. */
const MAX_NOTE_LENGTH = 2000;

type TrailAction =
  | "CREATED"
  | "STAGE_CHANGED"
  | "ASSIGNED"
  | "UNASSIGNED"
  | "UPDATED"
  | "DELETED"
  | "RESTORED"
  | "NOTE";

const ACTION_ICONS: Record<TrailAction, typeof PlusCircle> = {
  CREATED: PlusCircle,
  STAGE_CHANGED: ArrowRightLeft,
  ASSIGNED: UserCheck,
  UNASSIGNED: UserMinus,
  UPDATED: Pencil,
  DELETED: Trash2,
  RESTORED: RotateCcw,
  NOTE: MessageSquare,
};

const ACTION_LABEL_KEYS: Record<TrailAction, string> = {
  CREATED: "ActivityCreated",
  STAGE_CHANGED: "ActivityStageChanged",
  ASSIGNED: "ActivityAssigned",
  UNASSIGNED: "ActivityUnassigned",
  UPDATED: "ActivityUpdated",
  DELETED: "ActivityDeleted",
  RESTORED: "ActivityRestored",
  NOTE: "ActivityNote",
};

const FIELD_LABEL_KEYS: Record<string, string> = {
  stage: "ActivityFieldStage",
  assignedUserId: "ActivityFieldAssignedUserId",
  customerId: "ActivityFieldCustomerId",
  vehicleId: "ActivityFieldVehicleId",
  source: "ActivityFieldSource",
  notes: "ActivityFieldNotes",
};

/**
 * Read-only audit trail for one lead. There is no mutation behind this panel —
 * rows are written server-side by convex/utils/leadActivity.ts and can't be
 * authored, edited or removed from the client.
 */
export function LeadActivityTrail({ orgId, leadId, canAddUpdates = true }: LeadActivityTrailProps) {
  const { t, locale, isRtl } = useLanguage();

  const activities = useQuery(api.leadActivities.listForLead, { orgId, leadId });
  const addNote = useMutation(api.leads.addNote);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);

  const handleAddNote = async () => {
    const note = draft.trim();
    if (!note || saving) return;
    setSaving(true);
    try {
      await addNote({ orgId, leadId, note });
      setDraft("");
      toast.success(t("UpdateAdded") || "Update added");
    } catch (error) {
      toast.error(getCodedErrorMessage(error,t)??t("LeadSaveError"));
    } finally {
      setSaving(false);
    }
  };

  const formatTimestamp = (ts:number)=>leadDate(ts,locale,true);

  // Stage is stored as a raw key ("NEGOTIATION"); every other field was already
  // rendered to a display string when the row was written.
  const renderValue = (field: string | undefined, value: string | undefined) => {
    if (!value) return t("ActivityEmptyValue") || "(none)";
    if(field==="source")return leadSource(value,locale);
    return field === "stage" ? translatePipelineStageLabel(value, locale) : value;
  };

  const composer = canAddUpdates ? (
    <div className="space-y-1.5 mb-1 rounded-xl bg-muted/40 p-2">
      <p className="text-xs font-semibold text-muted-foreground">{t("LeadPrivate")}</p>
      <Textarea
        value={draft} dir={draft?"auto":isRtl?"rtl":"ltr"} aria-label={t("AddUpdatePlaceholder")}
        onChange={(e) => setDraft(e.target.value.slice(0, MAX_NOTE_LENGTH))}
        placeholder={
          t("AddUpdatePlaceholder") ||
          "Log an update — what you did and what happens next"
        }
        rows={2}
        className="min-h-11 field-sizing-content max-h-40 resize-none bg-card"
      />
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">
          {t("UpdatesArePermanent") || "Updates are permanent and can't be edited."}
        </span>
        <Button
          type="button"
          size="sm"
          className="h-10 rounded-xl bg-indigo-600 text-white hover:bg-indigo-700" onClick={handleAddNote}
          disabled={saving || !draft.trim()}
        >
          {saving && <Loader2 className="h-3.5 w-3.5 me-1 animate-spin" />}
          {t("AddUpdate") || "Add update"}
        </Button>
      </div>
    </div>
  ) : null;

  if (activities === undefined) {
    return (
      <div>
        {composer}
        <div className="space-y-2" aria-busy="true">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-10 rounded-md bg-muted animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  if (!activities?.length) {
    return (
      <div>
        {composer}
        <p className="text-sm text-muted-foreground py-1">
          {t("NoActivityYet") || "No activity recorded yet."}
        </p>
      </div>
    );
  }

  return (
    <div>
      {composer}
      <ol className="divide-y [&>li]:py-2">
      {(activities ?? []).map((activity) => {
        const action = activity.action as TrailAction;
        const Icon = ACTION_ICONS[action] ?? Pencil;
        const fieldKey = activity.field ? FIELD_LABEL_KEYS[activity.field] : undefined;
        const fieldLabel = fieldKey ? t(fieldKey) || activity.field : activity.field;

        // A value pair only reads as a transition when there was a previous
        // value; a first-time set (or a creation row) shows just the new one.
        const showTransition = Boolean(activity.fromValue) && action !== "CREATED";

        return (
          <li key={activity._id} className="flex gap-3">
            <div
              className={cn(
                "mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full",
                activity.isSystemActor
                  ? "bg-slate-100 text-slate-600 dark:bg-zinc-800 dark:text-zinc-300"
                  : "bg-blue-50 text-blue-600 dark:bg-blue-950 dark:text-blue-300"
              )}
            >
              <Icon className="h-3.5 w-3.5" />
            </div>

            <div className="min-w-0 flex-1">
              <p className="text-sm">
                <span className="font-medium">
                  {t(ACTION_LABEL_KEYS[action]) || action}
                </span>
                {action !== "CREATED" && action !== "DELETED" && action !== "RESTORED" && fieldLabel && (
                  <span className="text-muted-foreground"> · {fieldLabel}</span>
                )}
              </p>

              {(activity.toValue || activity.fromValue) && (
                <p className="text-sm text-foreground/80 break-words">
                  {showTransition && (
                    <>
                      <span className="line-through opacity-60">
                        {renderValue(activity.field, activity.fromValue)}
                      </span>{" "}
                      <span aria-hidden="true">{isRtl ? "←" : "→"}</span>{" "}
                    </>
                  )}
                  <span className="font-medium">
                    {renderValue(activity.field, activity.toValue)}
                  </span>
                </p>
              )}

              {activity.note && (
                <p
                  className={cn(
                    "break-words whitespace-pre-wrap mt-0.5",
                    // On a NOTE row the note is the point, not a footnote.
                    action === "NOTE"
                      ? "text-sm text-foreground"
                      : "text-xs text-muted-foreground"
                  )}
                >
                  {activity.note}
                </p>
              )}

              <p className="text-xs text-muted-foreground mt-0.5 flex items-center gap-1 flex-wrap">
                {activity.isSystemActor && <Bot className="h-3 w-3 shrink-0" />}
                <bdi>{activity.actorName}</bdi>
                <span aria-hidden="true">·</span>
                <span>{formatTimestamp(activity.createdAt)}</span>
              </p>
            </div>
          </li>
        );
      })}
      </ol>
    </div>
  );
}
