"use client";

import { leadSource } from "./leadDisplay";
import { leadDate } from "./leadDates";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";
import { useQuery } from "convex/react";
import { Lock, CheckCheck } from "lucide-react";

import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

interface LeadCustomerMessagesProps {
  orgId: Id<"organizations">;
  leadId: Id<"leads">;
}

/** Enough to see what they're asking about without turning the dialog into an inbox. */
const COLLAPSED_COUNT = 3;

/**
 * What the customer actually said, verbatim and read-only.
 *
 * The lead's `notes` field only ever captured the truncated first message, so
 * before this panel a rep opening a social lead had no way to see the rest of
 * the conversation from the lead itself. Nothing here is editable — these are
 * the customer's own words, and there is no mutation behind the query.
 */
export function LeadCustomerMessages({
  orgId,
  leadId,
}: LeadCustomerMessagesProps) {
  const data = useQuery(api.leads.customerMessages, { orgId, leadId });
  return <CustomerMessageList data={data} />;
}
export function CustomerMessageList({
  data,
  showEmpty,
  target,
}: {
  data: FunctionReturnType<typeof api.leads.customerMessages> | undefined;
  showEmpty?: boolean;
  target?: string;
}) {
  const { t, locale } = useLanguage();
  const [expanded, setExpanded] = useState(false);

  if (data === undefined) {
    return (
      <div
        className="h-16 rounded-md bg-muted animate-pulse"
        aria-busy="true"
      />
    );
  }

  // Not every lead comes from social — a walk-in has nothing to show here.
  if (!data?.messages?.length)
    return showEmpty ? (
      <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">
        {t("LeadNoMessages")}
      </p>
    ) : null;

  const preview =
    data.messages.find((message) => message.id === target) ?? data.messages[0];
  const shown = expanded
    ? data.messages
    : showEmpty
      ? [preview]
      : data.messages.filter(
          (message, index) => index < COLLAPSED_COUNT || message.id === target,
        );
  const hiddenCount = data.messages.length - shown.length;

  const formatTimestamp = (ts: number) => leadDate(ts, locale, true);

  return (
    <div className="rounded-xl border bg-muted/20">
      {showEmpty ? (
        <div className="flex items-center justify-between px-3 pt-1 text-xs">
          <span className="font-semibold text-indigo-700 dark:text-indigo-300">
            {data.unansweredCount > 0
              ? data.unansweredCount + " " + t("Unanswered")
              : t("CustomerMessages")}
          </span>
          {data.messages.length > 1 && (
            <button
              type="button"
              className="min-h-7 underline underline-offset-2"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded
                ? t("LeadLess")
                : t("ShowAllMessages").replace(
                    "{count}",
                    String(data.messages.length),
                  )}
            </button>
          )}
        </div>
      ) : (
        <div className="flex items-center flex-wrap gap-2 px-3 py-2 border-b">
          <Lock className="h-3 w-3 text-muted-foreground shrink-0" />
          <span className="text-sm font-medium">
            {t("CustomerMessages") || "What the customer asked"}
          </span>
          {data.unansweredCount > 0 && (
            <Badge variant="secondary" className="text-xs py-0 px-1.5">
              {data.unansweredCount} {t("Unanswered") || "unanswered"}
            </Badge>
          )}
          <span className="ms-auto text-xs text-muted-foreground">
            {t("ReadOnly") || "Read-only"}
          </span>
        </div>
      )}

      <ul className="divide-y">
        {shown.map((message) => {
          // lucide dropped its brand icons, so the platform is named in text.
          const platformLabel =
            message.platform === "instagram" ? "Instagram" : "Facebook";
          return (
            <li
              key={message.id}
              tabIndex={message.id === target ? -1 : undefined}
              id={message.id === target ? "lead-reply-target" : undefined}
              className="scroll-mt-24 px-3 pt-1 pb-2 target:bg-indigo-500/10 target:ring-2 target:ring-inset target:ring-indigo-500"
            >
              <div className="flex items-center gap-1.5 flex-wrap text-xs text-muted-foreground">
                <span className="font-medium">
                  {leadSource(platformLabel, locale)}
                </span>
                <span aria-hidden="true">·</span>
                <span className="uppercase">
                  {message.kind === "dm"
                    ? t("DM") || "DM"
                    : t("Comment") || "Comment"}
                </span>
                <span aria-hidden="true">·</span>
                <span>{formatTimestamp(message.createdAt)}</span>
                {message.manualRepliedAt && (
                  <span className="inline-flex items-center gap-0.5 text-emerald-600 dark:text-emerald-400">
                    <CheckCheck className="h-3 w-3" />
                    {t("Replied") || "Replied"}
                  </span>
                )}
              </div>
              <p
                dir="auto"
                className="text-sm mt-1 break-words whitespace-pre-wrap"
              >
                {message.text}
              </p>
            </li>
          );
        })}
      </ul>

      {!showEmpty && hiddenCount > 0 && (
        <div className="px-3 py-1.5 border-t">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-9 px-1.5 text-xs"
            onClick={() => setExpanded(true)}
          >
            {(t("ShowAllMessages") || "Show all {count}").replace(
              "{count}",
              String(data.messages.length),
            )}
          </Button>
        </div>
      )}
    </div>
  );
}
