import { leadDate } from "./leadDates";
import {
  Clock3,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  Phone,
  Mail,
  MoreHorizontal,
  Pencil,
  MessageCircle,
  Trash2,
  FileText,
  UserRound,
  ArrowUpRight,
} from "lucide-react";
import { interpolate } from "@/lib/i18n/interpolate";
import { leadSource, activityAge } from "./leadDisplay";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { LEAD_STAGES } from "@/convex/constants";
import { StageBadge, isSocial, type LeadStage } from "./LeadStage";
import { Choice } from "./LeadFilters";
import type { Lead, LeadQueue } from "./useLeadQueue";
const columns =
  "xl:grid-cols-[minmax(0,1.18fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.2fr)_15rem] xl:gap-3 ";
export function LeadColumns({ q }: { q: LeadQueue }) {
  const { t } = q;
  return (
    <div
      className={
        "hidden xl:grid items-center px-1 pb-1 text-xs font-medium text-muted-foreground " +
        columns
      }
    >
      {(
        [
          ["customer", "LeadColumn"],
          ["owner", "LeadOwnerSource"],
          ["updatedAt", "LeadLastActivity"],
          ["stage", "LeadStageStep"],
        ] as const
      ).map(([key, label]) => {
        const active = q.sortKey === key;
        const Icon = !active
          ? ArrowUpDown
          : q.sortDir === "asc"
            ? ArrowUp
            : ArrowDown;
        return (
          <button
            key={key}
            type="button"
            className="flex min-h-8 items-center gap-1 text-start hover:text-foreground aria-pressed:text-indigo-700 dark:aria-pressed:text-indigo-300"
            aria-pressed={active}
            onClick={() => q.toggleSort(key)}
          >
            {t(label)}
            <Icon className="size-3 shrink-0" aria-hidden />
            {active && (
              <span className="sr-only">
                {t(q.sortDir === "asc" ? "LeadSortUp" : "LeadSortDown")}
              </span>
            )}
          </button>
        );
      })}
      <span className="text-end">{t("Actions")}</span>
    </div>
  );
}
type Props = { lead: Lead; q: LeadQueue };
function Actions({ lead, q }: { lead: Lead; q: LeadQueue }) {
  const { t } = q;
  return (
    <div className="flex items-center justify-end gap-1.5">
      {isSocial(lead.source) && (
        <Button
          size="sm"
          variant="outline"
          className="h-9 rounded-xl border-indigo-500/25 text-indigo-700 dark:text-indigo-300"
          aria-label={t("ViewConversation") + " · " + lead.customerName}
          onClick={() => q.setConversationCustomerId(lead.customerId)}
        >
          <MessageCircle />
          {t("Messages")}
        </Button>
      )}
      {lead.phone ? (
        <Button asChild size="sm" variant="outline" className="h-9 rounded-xl">
          <a
            dir={q.locale === "ar" ? "rtl" : "ltr"}
            aria-label={t("Call") + " · " + lead.customerName}
            href={"tel:" + lead.phone}
          >
            <Phone />
            {t("Call")}
          </a>
        </Button>
      ) : lead.email ? (
        <Button asChild variant="outline" size="sm">
          <a href={"mailto:" + lead.email}>
            <Mail />
            {t("Email")}
          </a>
        </Button>
      ) : null}
      <DropdownMenu dir={q.locale === "ar" ? "rtl" : "ltr"}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="outline"
            size="icon"
            className="size-9 rounded-xl"
            aria-label={t("LeadActions") + " · " + lead.customerName}
          >
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="min-w-44 rounded-xl [&>*]:gap-2 [&_svg]:size-4"
        >
          <DropdownMenuItem onSelect={() => q.openLeadWorkspace(lead._id)}>
            <ArrowUpRight />
            {t("LeadDetails")}
          </DropdownMenuItem>
          {q.canEditLeads && (
            <DropdownMenuItem onSelect={() => q.handleEdit(lead)}>
              <Pencil />
              {t("EditLead")}
            </DropdownMenuItem>
          )}
          {lead.phone && lead.email && (
            <DropdownMenuItem asChild>
              <a href={"mailto:" + lead.email}>
                <Mail />
                {t("Email")}
              </a>
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            disabled={!!q.printingLead}
            onSelect={() => void q.handleDownloadLeadQuote(lead)}
          >
            <FileText />
            {t("DownloadPDF")}
          </DropdownMenuItem>
          {q.canDeleteLeads && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className="text-destructive focus:text-destructive"
                onSelect={() => q.setLeadToDelete(lead)}
              >
                <Trash2 />
                {t("RemoveLead")}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
export function LeadRow({ lead, q }: Props) {
  const { t } = q;
  const customer = lead.customerName || t("UnknownCustomer");
  const age = q.getDaysSinceActivity(lead),
    stale = q.isStaleLead(lead),
    board = q.view === "kanban";
  return (
    <li
      id={"row-" + lead._id}
      className={
        "grid min-w-0 items-center gap-2 text-sm " +
        (board
          ? "rounded-xl border bg-card p-3 shadow-xs"
          : "px-1 py-2 max-xl:gap-1 xl:py-3 " + columns) +
        (q.highlightedLeadId === lead._id ? " ring-2 ring-amber-400" : "")
      }
    >
      <div className="flex min-w-0 items-center gap-2">
        {q.canEditLeads && q.selecting && (
          <Checkbox
            disabled={q.isBulkUpdating}
            className="size-6"
            checked={q.selectedLeadIds.has(lead._id)}
            onCheckedChange={() => q.toggleLeadSelection(lead._id)}
            aria-label={interpolate(t("SelectLeadAria"), { customer })}
          />
        )}
        <button
          className="min-w-0 flex-1 text-start hover:text-indigo-700 dark:hover:text-indigo-300"
          aria-label={interpolate(t("OpenLeadAria"), { customer })}
          onClick={() => q.openLeadWorkspace(lead._id)}
        >
          <strong
            className={
              board ? "block font-semibold" : "font-semibold me-2 xl:block"
            }
          >
            <bdi>{customer}</bdi>
          </strong>
          <span className="text-xs text-muted-foreground">
            <bdi>{lead.vehicleSummary || t("AnyVehicle")}</bdi>
          </span>
        </button>
        {!board && (
          <span className="xl:hidden">
            <StageBadge stage={lead.stage} />
          </span>
        )}
      </div>
      <div
        className={
          board ? "space-y-1" : "flex min-w-0 items-center gap-2 xl:contents"
        }
      >
        <div className="flex min-w-0 items-center gap-x-2 gap-y-1 text-xs text-muted-foreground xl:items-start xl:flex-col">
          <span className="flex min-w-0 items-center gap-1 font-medium text-foreground">
            <UserRound className="size-3.5" />
            <bdi className="max-xl:truncate">
              {lead.assignedUserName || t("NoAssigned")}
            </bdi>
          </span>
          <span className="max-xl:truncate">
            <span className="sr-only">{t("LeadSource")} </span>
            {leadSource(lead.source, q.locale)}
          </span>
        </div>
        <div className="flex items-center gap-1 text-xs text-muted-foreground max-xl:shrink-0">
          <Clock3
            aria-hidden
            className={board ? "hidden" : "size-3 xl:hidden"}
          />
          <span
            className={
              stale ? "font-semibold text-amber-800 dark:text-amber-200" : ""
            }
            title={
              t("LeadCreatedLabel") +
              " · " +
              leadDate(lead._creationTime, q.locale)
            }
          >
            <span className={board ? "" : "sr-only"}>
              {t("LeadLastActivity")} ·{" "}
            </span>
            {age ? (
              activityAge(age, q.locale, stale)
            ) : (
              <>
                <span className={board ? "hidden" : "xl:hidden"}>
                  {t("LeadRecent")}
                </span>
                <span className={board ? "" : "max-xl:sr-only"}>
                  {leadDate(
                    lead.updatedAt ?? lead._creationTime,
                    q.locale,
                    true,
                  )}
                </span>
              </>
            )}
          </span>
        </div>
      </div>
      <div className="space-y-1">
        {!board && (
          <div className="hidden xl:block">
            <StageBadge stage={lead.stage} />
          </div>
        )}
        <p className="text-xs font-medium text-indigo-700 dark:text-indigo-300">
          <span className="xl:hidden">{t("LeadNextAction")} </span>
          {lead.stage === "NEW" && isSocial(lead.source)
            ? t("LeadCheckChat")
            : q.nextAction(lead.stage)}
        </p>
      </div>
      {board && q.canEditLeads && (
        <Choice
          q={q}
          label={t("MoveToStage")}
          value={lead.stage}
          onChange={(s) => void q.updateLeadStage(lead._id, s as LeadStage)}
          options={LEAD_STAGES.map((s) => [s, q.translateStage(s)])}
        />
      )}
      <Actions lead={lead} q={q} />
    </li>
  );
}
