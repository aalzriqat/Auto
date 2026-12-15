import Link from "next/link";
import {
  Car,
  MessageCircle,
  ExternalLink,
  ArrowUpDown,
  MessagesSquare,
  Clock3,
  CheckCheck,
  ChevronRight,
  Inbox,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { QueueTile } from "@/components/ui/QueueTile";
import { OverviewPanel, IconTile } from "@/components/ui/OverviewPanel";
import { InboxLoading, useInboxTime } from "@/components/messages/InboxShared";
import { leadSource } from "@/components/leads/leadDisplay";
import { SocialConversationDialog } from "@/components/leads/SocialConversationDialog";
import { Maintenance, SocialFilters } from "./SocialFilters";
import {
  useSocialQueue,
  type SocialQueue,
  type ConversationRow,
} from "./useSocialQueue";
function buildRowLink(
  row: ConversationRow,
): { url: string; label: "post" | "inbox" } | null {
  if (row.conversationKind === "comment") {
    if (row.platform === "facebook" && row.conversationPostId) {
      return {
        url: `https://www.facebook.com/${row.conversationPostId}`,
        label: "post",
      };
    }
    if (row.platform === "instagram" && row.latestSenderHandle) {
      return {
        url: `https://www.instagram.com/${row.latestSenderHandle}/`,
        label: "post",
      };
    }
  }
  if (row.conversationKind === "dm") {
    if (row.platform === "instagram" && row.latestSenderHandle) {
      return {
        url: `https://ig.me/m/${row.latestSenderHandle}`,
        label: "inbox",
      };
    }
    if (row.platform === "facebook") {
      return { url: `https://www.facebook.com/messages/`, label: "inbox" };
    }
  }
  return null;
}

function leadUrl(row: ConversationRow, q: SocialQueue) {
  if (row.leadId) return "/" + q.activeOrgId + "/leads/" + row.leadId;
  return q.canCreateLead
    ? "/" +
        q.activeOrgId +
        "/leads?customerId=" +
        encodeURIComponent(row.customerId)
    : undefined;
}
function Thread({
  row,
  q,
  time,
}: {
  row: ConversationRow;
  q: SocialQueue;
  time: ReturnType<typeof useInboxTime>;
}) {
  const { t, locale } = q,
    link = buildRowLink(row);
  const href = leadUrl(row, q);
  const instagram = row.platform === "instagram";
  return (
    <li className="relative grid items-center gap-1 px-1 py-3 sm:px-3 @[54rem]:grid-cols-[minmax(0,1fr)_minmax(10rem,0.47fr)_auto] @[54rem]:gap-4 hover:bg-muted/40 focus-within:bg-muted/50">
      <button
        type="button"
        onClick={() => q.setActiveConversation(row)}
        className="group flex min-w-0 items-start gap-3 text-start after:absolute after:inset-0"
      >
        <span
          aria-hidden
          className={
            "grid size-10 shrink-0 place-items-center rounded-2xl font-bold " +
            (instagram
              ? "bg-fuchsia-500/10 text-fuchsia-700 dark:text-fuchsia-300"
              : "bg-blue-500/10 text-blue-700 dark:text-blue-300")
          }
        >
          {row.senderDisplayName?.slice(0, 2).toUpperCase() || "?"}
        </span>
        <span className="min-w-0 flex-1 space-y-1">
          <span className="sr-only">
            {t(row.needsReply ? "InboxThread" : "ViewConversation")} ·{" "}
          </span>
          <span className="flex items-center gap-2">
            <bdi className="truncate text-sm font-semibold">
              {row.senderDisplayName || t("UnknownCustomer")}
            </bdi>
            {!row.needsReply && (
              <span className="ms-auto text-xs text-muted-foreground">
                <span className="sr-only">{t("InboxLatest")} </span>
                {time(row.latestCreationTime)}
              </span>
            )}
          </span>
          {row.needsReply && time(row.latestCreationTime, true)}
          <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            <span
              className={
                instagram
                  ? "font-medium text-fuchsia-700 dark:text-fuchsia-300"
                  : "font-medium text-blue-700 dark:text-blue-300"
              }
            >
              {leadSource(instagram ? "Instagram" : "Facebook", locale)}
            </span>{" "}
            · {t(row.conversationKind === "dm" ? "LeadSendAs" : "InboxPublic")}{" "}
            ·{" "}
            <span className="inline-flex items-center gap-1">
              <MessageCircle className="size-3" />
              {row.eventCount}
              <span className="sr-only">{t("Messages")}</span>
            </span>
          </span>
          <bdi className="line-clamp-2 break-words text-sm text-muted-foreground">
            {row.latestText || "—"}
          </bdi>
        </span>
      </button>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 text-xs @max-[54rem]:ms-[52px] @[54rem]:flex-col @[54rem]:items-start">
        <span className="flex max-w-full items-center gap-1.5">
          <Car className="size-4 shrink-0 text-muted-foreground" />
          <bdi className="truncate">
            {row.vehicleSummary || t("FilterWithoutVehicle")}
          </bdi>
          {row.vehicleCount > 1 && "+" + (row.vehicleCount - 1)}
        </span>
        {!row.vehicleCount && q.isManager && (
          <button
            className="relative min-h-8 font-semibold text-indigo-700 hover:underline dark:text-indigo-300"
            onClick={() => q.setActiveConversation(row, true)}
          >
            {t("ChatVehicle")}
          </button>
        )}
        {href && (
          <Link
            className="relative inline-flex min-h-7 items-center font-medium text-indigo-700 hover:underline dark:text-indigo-300"
            href={href}
          >
            {t(row.leadId ? "InboxLead" : "ChatCreateLead")}
            <ChevronRight className="size-3 rtl:rotate-180" />
          </Link>
        )}
      </div>
      <div className="flex items-center justify-between gap-3 text-xs @max-[54rem]:ms-[52px]">
        {link && (
          <a
            href={link.url}
            target="_blank"
            rel="noopener noreferrer"
            className="relative inline-flex min-h-8 items-center gap-1 text-muted-foreground hover:underline"
          >
            <ExternalLink className="size-3.5" />
            {t(link.label === "post" ? "ViewPost" : "OpenInbox")}
          </a>
        )}
        <span
          aria-hidden="true"
          className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-500/10 px-2.5 py-2 font-semibold text-indigo-700 dark:text-indigo-200"
        >
          <MessageCircle className="size-4" />
          {t(row.needsReply ? "InboxThread" : "ViewConversation")}
        </span>
      </div>
    </li>
  );
}
export function SocialQueueView() {
  const q = useSocialQueue(),
    time = useInboxTime();
  const { t, locale, stats } = q;
  const more = q.status !== "Exhausted";
  return (
    <div className="social-queue @container mx-auto max-w-[1400px] space-y-3 pb-6 sm:space-y-4">
      <header className="flex items-center justify-between gap-2">
        <h1 className="text-xl font-bold sm:text-2xl">{t("SocialInbox")}</h1>
        <Maintenance key={q.activeOrgId} q={q} />
      </header>
      <OverviewPanel
        featured
        className="grid grid-cols-3 gap-1 p-2 max-sm:[&_button>span:first-child]:hidden max-sm:[&_button]:justify-center max-sm:[&_button]:text-center"
      >
        {(
          [
            [undefined, "ChatInboxQueue", MessagesSquare, q.rows.length],
            [true, "NeedsReply", Clock3, q.waiting.length],
            [false, "Replied", CheckCheck, q.replied.length],
          ] as const
        ).map(([value, key, icon, num]) => (
          <QueueTile
            key={key}
            controls="threads"
            active={q.filterNeedsReply === value}
            onClick={() => q.setFilterNeedsReply(value)}
            icon={icon}
            label={t(value === undefined ? "ChatInboxAll" : key)}
            color={value === true ? "text-amber-200" : "text-teal-200"}
            count={
              q.status === "LoadingFirstPage"
                ? "…"
                : q.filterNeedsReply !== undefined &&
                    value !== q.filterNeedsReply
                  ? "—"
                  : String(num) + (more ? "+" : "")
            }
          />
        ))}
      </OverviewPanel>
      <OverviewPanel className="space-y-3 p-3 sm:p-5">
        <SocialFilters q={q} />
        <div id="threads">
          {more && (
            <p className="mb-2 text-xs text-muted-foreground">
              {t("ChatInboxScope")}
            </p>
          )}
          {q.status === "LoadingFirstPage" || !q.activeOrgId ? (
            <InboxLoading />
          ) : !q.rows.length ? (
            <div className="flex flex-col items-center gap-3 py-12 text-center">
              <IconTile
                icon={Inbox}
                color="bg-indigo-500/10 text-indigo-600 dark:text-indigo-300"
              />
              <p>
                {t(
                  q.search || q.hasActiveFilters
                    ? "InboxNoMatch"
                    : "NoSocialEvents",
                )}
              </p>
            </div>
          ) : (
            [q.waiting, q.replied].map((rows, index) =>
              rows.length ? (
                <section key={index}>
                  <h2
                    className={
                      "flex min-h-9 items-center gap-2 rounded-lg px-3 text-xs font-semibold " +
                      (index
                        ? "bg-muted"
                        : "bg-amber-500/10 text-amber-900 dark:text-amber-200")
                    }
                  >
                    {t(index ? "Replied" : "NeedsReply")}
                    <span className="rounded-full bg-card px-2">
                      {rows.length}
                    </span>
                    {!index && (
                      <button
                        className="ms-auto flex min-h-9 items-center gap-1 font-medium"
                        onClick={() => q.setOldest(!q.oldest)}
                      >
                        <ArrowUpDown className="size-3.5" />
                        {t(q.oldest ? "InboxOldest" : "InboxLatestSort")}
                      </button>
                    )}
                  </h2>
                  <ul className="divide-y">
                    {rows.map((row) => (
                      <Thread
                        key={[
                          row.customerId,
                          row.platform,
                          row.conversationKind,
                          row.conversationPostId,
                        ].join(":")}
                        row={row}
                        q={q}
                        time={time}
                      />
                    ))}
                  </ul>
                </section>
              ) : null,
            )
          )}
          {more && q.status !== "LoadingFirstPage" && (
            <Button
              className="w-full"
              variant="outline"
              disabled={q.status !== "CanLoadMore"}
              onClick={() => q.loadMore(25)}
            >
              {t("LoadMore")}
            </Button>
          )}
        </div>
      </OverviewPanel>
      {stats && (
        <details className="rounded-2xl border bg-card p-4">
          <summary className="cursor-pointer font-semibold">
            {t("PlatformBreakdown")}
          </summary>
          {(["instagram", "facebook"] as const).map((channel) => (
            <div
              key={channel}
              className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4"
            >
              <strong>
                {leadSource(
                  channel === "instagram" ? "Instagram" : "Facebook",
                  locale,
                )}
              </strong>
              <span>
                {t("UniqueContacts")} · {stats[channel]?.uniqueContacts ?? "—"}
              </span>
              <span>
                {t("Comments")} · {stats[channel]?.comments ?? "—"}
              </span>
              <span>
                {t("DirectMessages")} · {stats[channel]?.dms ?? "—"}
              </span>
            </div>
          ))}
        </details>
      )}
      <SocialConversationDialog
        conversationKey={q.conversationKey}
        linkVehicle={q.linkVehicle}
        leadHref={
          q.activeConversation ? leadUrl(q.activeConversation, q) : undefined
        }
        creatingLead={!q.activeConversation?.leadId}
        recipient={q.activeConversation?.senderDisplayName}
        open={!!q.activeConversation}
        onOpenChange={(open) => !open && q.setActiveConversation(null)}
      />
    </div>
  );
}
