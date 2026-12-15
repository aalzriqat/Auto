"use client";

import { leadDate } from "./leadDates";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "convex/react";
import {
  ArrowLeft,
  Car,
  CheckSquare,
  FileText,
  Mail,
  MessageCircle,
  Pencil,
  Phone,
  User,
} from "lucide-react";

import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { PERMISSIONS } from "@/convex/utils/permissions";
import { useOrg } from "@/components/providers/OrgProvider";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { usePermissions } from "@/hooks/use-permissions";
import { buildWhatsAppDeepLink } from "@/lib/whatsappDeepLink";
import { interpolate } from "@/lib/i18n/interpolate";
import { leadSource } from "./leadDisplay";
import {
  translateVehicleStatus,
  translateWorkflowStatus,
} from "@/lib/i18n/statusLabels";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { OverviewPanel, IconTile } from "@/components/ui/OverviewPanel";
import {
  StageBadge,
  isSocial,
  NEXT_ACTION_TRANSLATION_KEYS,
} from "./LeadStage";
import { useStageChange } from "./useStageChange";
import { Choice } from "./LeadFilters";
import { LEAD_STAGES } from "@/convex/constants";
import { translateLeadStage } from "@/lib/i18n/statusLabels";
import { WorkspaceReply } from "./WorkspaceReply";
import { LeadBoundary } from "./LeadBoundary";
import { SocialConversationDialog } from "./SocialConversationDialog";
import { formatMoneyDisplay } from "@/lib/moneyDisplay";
import { LeadActivityTrail } from "@/components/leads/LeadActivityTrail";
import { CustomerMessageList } from "@/components/leads/LeadCustomerMessages";
import { LeadDialog } from "@/components/leads/LeadDialog";

interface LeadWorkspaceProps {
  leadId: Id<"leads">;
}

export function LeadWorkspace({ leadId }: Readonly<LeadWorkspaceProps>) {
  const router = useRouter();
  const { activeOrgId } = useOrg();
  const { t, locale } = useLanguage();
  const { hasPermission } = usePermissions();
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [chat, setChat] = useState(false);
  const move = useStageChange();
  const canEdit = hasPermission(PERMISSIONS.EDIT_LEADS);
  const canViewCustomers = hasPermission(PERMISSIONS.VIEW_CUSTOMERS);
  const canCreateQuote =
    hasPermission(PERMISSIONS.VIEW_SALES) &&
    (hasPermission(PERMISSIONS.CREATE_SALES) ||
      hasPermission(PERMISSIONS.CREATE_SALES_REQUEST));

  const lead = useQuery(
    api.leads.get,
    activeOrgId ? { orgId: activeOrgId, leadId } : "skip",
  );
  const messages = useQuery(
    api.leads.customerMessages,
    activeOrgId && lead ? { orgId: activeOrgId, leadId: lead._id } : "skip",
  );
  const latest = messages?.messages?.find(
    (message) => !message.manualRepliedAt,
  );
  const relations = useQuery(
    api.customers.getRelations,
    activeOrgId && lead?.customerId && canViewCustomers
      ? { orgId: activeOrgId, customerId: lead.customerId }
      : "skip",
  );

  const leadTasks = useMemo(
    () => relations?.tasks?.filter((task) => task.leadId === leadId) ?? [],
    [leadId, relations],
  );
  const nextTask = leadTasks
    .filter((task) => task.status === "PENDING")
    .sort((x, y) => x.dueDate - y.dueDate)[0];
  const leadQuotes = useMemo(
    () => relations?.quotes?.filter((quote) => quote.leadId === leadId) ?? [],
    [leadId, relations],
  );
  const customer = lead?.customer;
  const vehicle = lead?.vehicle;
  const whatsAppUrl = customer
    ? buildWhatsAppDeepLink(
        customer.whatsapp || customer.phone || "",
        interpolate(t("LeadWhatsAppGreeting"), { name: customer.firstName }),
      )
    : null;
  // eslint-disable-next-line react-hooks/purity -- Use one timestamp for every overdue badge in this render.
  const currentTime = Date.now();

  if (lead === undefined || !activeOrgId) {
    return (
      <div
        aria-busy="true"
        className="rounded-xl border bg-card p-12 text-center text-muted-foreground"
      >
        {t("LoadingLeadWorkspace")}
      </div>
    );
  }

  if (lead === null) {
    return (
      <div className="rounded-xl border bg-card p-12 text-center text-muted-foreground">
        {t("LeadNotFound")}
      </div>
    );
  }

  const openSales = canCreateQuote && vehicle ? () => router.push(
    `/${activeOrgId}/sales?leadId=${lead._id}&customerId=${lead.customerId}&vehicleId=${vehicle._id}`,
  ) : null;
  const social = isSocial(lead.source);
  const lastReply = messages?.messages?.reduce(
    (latest, message) => Math.max(latest, message.manualRepliedAt ?? 0),
    0,
  );
  const partialHistory =
    (messages?.total ?? 0) > (messages?.messages?.length ?? 0);
  return (
    <div className="mx-auto max-w-[1400px] space-y-2 pb-8 [overflow-wrap:anywhere] sm:space-y-4">
      <header className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="icon"
          onClick={() => router.back()}
          aria-label={t("BackToLeads")}
        >
          <ArrowLeft className="rtl:rotate-180" />
        </Button>
        <h1 className="text-2xl font-bold tracking-tight rtl:tracking-normal">
          {customer ? (
            <bdi>
              {customer.firstName} {customer.lastName}
            </bdi>
          ) : (
            t("UnknownCustomer")
          )}
        </h1>
        {canEdit ? (
          <div className="max-w-full">
            <Choice
              q={{ locale }}
              label={t("MoveToStage")}
              value={lead.stage}
              options={LEAD_STAGES.map((stage) => [
                stage,
                translateLeadStage(stage, t),
              ])}
              onChange={(stage) =>
                void move(lead._id, stage as typeof lead.stage)
              }
            />
          </div>
        ) : (
          <StageBadge stage={lead.stage} />
        )}
        {canEdit && (
          <Button
            variant="outline"
            className="ms-auto rounded-xl"
            aria-label={t("EditLead")}
            onClick={() => setIsEditOpen(true)}
          >
            <Pencil />
            <span className="max-sm:hidden">{t("EditLead")}</span>
            <span className="sm:hidden">{t("LeadShortEdit")}</span>
          </Button>
        )}
        {openSales && (
          <div className="flex flex-col items-start gap-1 sm:items-end">
          <Button
            aria-describedby="sales-hint"
            variant="outline" className="rounded-xl h-10 border-indigo-400 bg-indigo-50 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-100"
            size="sm"
            onClick={openSales}
          >
            <FileText className="h-4 w-4 " />
            {t("LeadConvert")}
          </Button>
          <span id="sales-hint" className="text-xs text-muted-foreground">{t("LeadWizardHint")}</span></div>
        )}
      </header>
      <OverviewPanel featured className="gap-2 p-3 sm:p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            <IconTile icon={Car} color="bg-white/10 text-teal-200" />
            <div>
              <p className="text-xs text-indigo-100">
                {leadSource(lead.source, locale)} ·{" "}
                {vehicle ? (
                  <bdi>
                    {vehicle.year} {vehicle.make} {vehicle.model}
                  </bdi>
                ) : (
                  t("NoVehicleSelected")
                )}
              </p>
              <h2 className="mt-1 text-sm sm:text-lg font-semibold">
                {messages === undefined ? (
                  t("Loading")
                ) : messages?.unansweredCount ? (
                  <a
                    className="underline decoration-teal-300 underline-offset-4"
                    href={latest ? "#lead-reply-target" : "#lead-messages"}
                  >
                    {t(latest ? "LeadReplyNext" : "LeadReviewMessages")}
                  </a>
                ) : (
                  t(NEXT_ACTION_TRANSLATION_KEYS[lead.stage])
                )}
              </h2>
            </div>
          </div>
          <div className="flex w-full flex-wrap gap-2 max-sm:[&_a]:flex-1 max-sm:[&_a]:px-1.5 max-sm:[&_a]:gap-1 max-sm:[&_a_svg]:hidden max-sm:[&_a]:text-xs sm:w-auto [&_a]:h-10 [&_a]:rounded-xl [&_a]:border-white/20 [&_a]:bg-white/10 [&_a]:text-white [&_a:hover]:bg-white/20 [&_button]:h-10 [&_button]:rounded-xl">
            {customer?.phone && (
              <Button asChild variant="outline" size="sm">
                <a href={`tel:${customer.phone}`}>
                  <Phone className="h-4 w-4 " />
                  {t("Call")}
                </a>
              </Button>
            )}
            {whatsAppUrl && (
              <Button asChild variant="outline" size="sm">
                <a href={whatsAppUrl} target="_blank" rel="noreferrer">
                  <MessageCircle className="h-4 w-4 " />
                  {t("WhatsApp")}
                </a>
              </Button>
            )}
            {customer?.email && (
              <Button asChild variant="outline" size="sm">
                <a href={`mailto:${customer.email}`}>
                  <Mail className="h-4 w-4 " />
                  {t("Email")}
                </a>
              </Button>
            )}
            {openSales && (
              <Button className="bg-teal-200 text-slate-950 hover:bg-teal-100 max-sm:text-xs max-sm:px-2" size="sm" onClick={openSales}>
                <FileText className="max-sm:hidden" />{t("NewQuote")}
              </Button>
            )}
          </div>
        </div>
        <dl className="flex flex-wrap gap-x-6 gap-y-1 border-t border-white/15 pt-2 text-xs text-indigo-100">
          {[
            [
              t("LeadOwner"),
              lead.assignedUser?.name ||
                lead.assignedUser?.email ||
                t("NoAssigned"),
            ],
            [t("LeadCreatedLabel"), leadDate(lead._creationTime, locale)],
            [
              t("LeadLastActivity"),
              leadDate(lead.updatedAt ?? lead._creationTime, locale, true),
            ],
            ...(social && messages
              ? [
                  [
                    t("LeadManualContact"),
                    lastReply
                      ? leadDate(lastReply, locale, true)
                      : t(
                          partialHistory
                            ? "LeadNoReplyRecord"
                            : "LeadNoContact",
                        ),
                  ],
                ]
              : []),
          ].map(([label, value]) => (
            <div key={label} className="flex gap-2">
              <dt>{label}</dt>
              <dd className="font-semibold text-white">
                <bdi>{value}</bdi>
              </dd>
            </div>
          ))}
        </dl>
      </OverviewPanel>
      {canViewCustomers && nextTask && (
        <div className="flex items-center gap-3 rounded-xl border bg-card px-3 py-2 text-sm lg:hidden">
          <CheckSquare className="size-4 shrink-0 text-indigo-600 dark:text-indigo-300" />
          <div>
            <p className="text-xs text-muted-foreground">
              {t("LeadTaskNext")} ·{" "}
              <span
                className={
                  nextTask.dueDate < currentTime ? "text-destructive" : ""
                }
              >
                {leadDate(nextTask.dueDate, locale, true)}
              </span>
            </p>
            <p className="font-semibold">{nextTask.title}</p>
          </div>
        </div>
      )}
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-2 sm:space-y-3">
          <OverviewPanel className="flex flex-col gap-1.5 p-3 sm:p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2
                id="lead-messages"
                className="scroll-mt-24 text-base sm:text-lg font-semibold"
              >
                {t("Messages")}
              </h2>
              <a
                href="#lead-timeline"
                className="ms-auto inline-flex min-h-10 items-center whitespace-nowrap text-xs font-semibold text-indigo-700 dark:text-indigo-300 lg:hidden"
              >
                {t("LeadTimelineJump")} ↓
              </a>
              {social && (
                <Button
                  size="sm"
                  className="h-10 rounded-xl bg-indigo-600 text-white hover:bg-indigo-700 max-sm:px-2 max-sm:text-xs"
                  aria-label={t("ViewConversation")} onClick={() => setChat(true)}
                >
                  <MessageCircle />
                  <span className="sm:hidden">{t("LeadOpenChat")}</span><span className="max-sm:hidden">{t("ViewConversation")}</span>
                </Button>
              )}
            </div>
            <LeadBoundary>
              <CustomerMessageList
                data={messages}
                target={latest?.id}
                showEmpty
              />
            </LeadBoundary>
            {social && lead.customerId && (
              <LeadBoundary>
                <WorkspaceReply
                  orgId={activeOrgId}
                  customerId={lead.customerId}
                  recipient={[customer?.firstName, customer?.lastName]
                    .filter(Boolean)
                    .join(" ")}
                  canEdit={canEdit}
                />
              </LeadBoundary>
            )}
          </OverviewPanel>
          <OverviewPanel className="flex flex-col gap-1.5 p-3 sm:p-4">
            <h2
              id="lead-timeline"
              tabIndex={-1}
              className="scroll-mt-24 text-lg font-semibold"
            >
              {t("TimelineStageHistory")}
            </h2>
            <LeadBoundary>
              <LeadActivityTrail
                orgId={activeOrgId}
                leadId={lead._id}
                canAddUpdates={canEdit}
              />
            </LeadBoundary>
          </OverviewPanel>
        </div>
        <aside className="min-w-0 space-y-2 sm:space-y-3">
          {canViewCustomers && (
            <OverviewPanel className="gap-3 p-4 sm:p-5">
              <h2 className="text-lg font-semibold">{t("TasksQuotes")}</h2>
              {relations === undefined ? (
                <output>{t("Loading")}</output>
              ) : (
                <>
                  <section>
                    <h2 className="mb-3 flex items-center gap-2 font-semibold">
                      <CheckSquare className="h-4 w-4" />
                      {t("Tasks")}
                    </h2>
                    {leadTasks.length === 0 ? (
                      <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                        {t("NoTasksLinkedToLead")}
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {leadTasks.map((task) => {
                          const overdue =
                            task.status === "PENDING" &&
                            task.dueDate < currentTime;
                          return (
                            <div
                              key={task._id}
                              className="rounded-xl border bg-muted/30 p-3 text-sm"
                            >
                              <div className="flex items-start justify-between gap-2">
                                <p className="font-medium">{task.title}</p>
                                <Badge
                                  variant={overdue ? "destructive" : "outline"}
                                >
                                  {overdue
                                    ? t("Overdue")
                                    : translateWorkflowStatus(task.status, t)}
                                </Badge>
                              </div>
                              <p className="mt-1 text-xs text-muted-foreground">
                                {interpolate(t("DueDateLine"), {
                                  date: leadDate(task.dueDate, locale, true),
                                  assignee:
                                    task.assignedUserName || t("NoAssigned"),
                                })}
                              </p>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </section>
                  <section>
                    <h2 className="mb-3 flex items-center gap-2 font-semibold">
                      <FileText className="h-4 w-4" />
                      {t("Quotes")}
                    </h2>
                    {leadQuotes.length === 0 ? (
                      <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                        {t("NoQuotesLinkedToLead")}
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {leadQuotes.map((quote) => (
                          <div
                            key={quote._id}
                            className="rounded-xl border bg-muted/30 p-3 text-sm"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <p className="font-medium">
                                <bdi>{quote.vehicleDesc}</bdi>
                              </p>
                              <Badge variant="outline">
                                {translateWorkflowStatus(quote.status, t)}
                              </Badge>
                            </div>
                            <p className="mt-1 text-xs text-muted-foreground">
                              {quote.totalFinancedAmount != null ||
                              quote.vehiclePrice != null ? (
                                <bdi dir="ltr">
                                  {formatMoneyDisplay(
                                    quote.totalFinancedAmount ??
                                      quote.vehiclePrice!,
                                    "JOD",
                                    locale,
                                  )}
                                </bdi>
                              ) : (
                                "—"
                              )}{" "}
                              · {leadDate(quote.createdAt, locale)}
                            </p>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                </>
              )}
            </OverviewPanel>
          )}
          <OverviewPanel className="gap-4 divide-y p-4 sm:p-5">
            <section className="pb-4 last:pb-0">
              <h2 className="flex items-center gap-2 font-semibold">
                <User className="h-4 w-4" />
                {t("Customer")}
              </h2>
              <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
                <div>
                  <dt className="text-xs text-muted-foreground">{t("Name")}</dt>
                  <dd>
                    {customer
                      ? `${customer.firstName} ${customer.lastName}`
                      : "—"}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">
                    {t("Phone")}
                  </dt>
                  <dd>
                    <bdi dir="ltr">{customer?.phone || "—"}</bdi>
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">
                    {t("Email")}
                  </dt>
                  <dd>
                    <bdi dir="ltr">{customer?.email || "—"}</bdi>
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">
                    {t("Address")}
                  </dt>
                  <dd>{customer?.address || "—"}</dd>
                </div>
              </dl>
            </section>
            <section className="pb-4 last:pb-0">
              <h2 className="flex items-center gap-2 font-semibold">
                <Car className="h-4 w-4" />
                {t("VehicleOfInterest")}
              </h2>
              {vehicle ? (
                <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
                  <div>
                    <dt className="text-xs text-muted-foreground">
                      {t("Vehicle")}
                    </dt>
                    <dd>
                      <bdi>
                        {vehicle.year} {vehicle.make} {vehicle.model}
                      </bdi>
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">
                      {t("VIN")}
                    </dt>
                    <dd className="text-xs">
                      <bdi>{vehicle.vin || t("VinPending")}</bdi>
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">
                      {t("Price")}
                    </dt>
                    <dd>
                      <bdi dir="ltr">
                        {vehicle.sellingPrice == null
                          ? "—"
                          : formatMoneyDisplay(
                              vehicle.sellingPrice,
                              "JOD",
                              locale,
                            )}
                      </bdi>
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">
                      {t("Status")}
                    </dt>
                    <dd>{translateVehicleStatus(vehicle.status, t)}</dd>
                  </div>
                </dl>
              ) : (
                <p className="mt-4 text-sm text-muted-foreground">
                  {t("NoVehicleSelectedForLead")}
                </p>
              )}
            </section>
          </OverviewPanel>
        </aside>
      </div>
      {canEdit && isEditOpen && (
        <LeadDialog
          open={isEditOpen}
          onOpenChange={setIsEditOpen}
          lead={lead}
        />
      )}
      {chat && social && (
        <SocialConversationDialog
          open={chat}
          onOpenChange={setChat}
          customerId={lead.customerId}
        />
      )}
    </div>
  );
}
