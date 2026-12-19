"use client";

import { Menu, Search, MessagesSquare, MessageSquarePlus } from "lucide-react";
import { openFeedbackPanel } from "@/components/feedback/feedbackWidgetStore";
import { ExpenseAssistantButton } from "@/components/assistant/ExpenseAssistantButton";
import { OptionalWidgetBoundary } from "@/components/layout/OptionalWidgetBoundary";
import { UserButton } from "@clerk/nextjs";
import { usePathname } from "next/navigation";
import { OrgSwitcher } from "@/components/layout/OrgSwitcher";
import { NotificationsBell } from "@/components/layout/NotificationsBell";
import { WhatsNewButton } from "@/components/layout/WhatsNewButton";
import {
  MESSENGER_TRIGGER_ID,
  useMessenger,
} from "@/components/messages/MessengerContext";
import { LanguageSwitcher } from "@/components/layout/LanguageSwitcher";
import GlobalSearchModal from "@/components/search/GlobalSearchModal";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { useOrg } from "@/components/providers/OrgProvider";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetTrigger,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { useRef, useState } from "react";
import { useDocumentTitle } from "@/hooks/useDocumentTitle";
import {
  mainNavigation,
  settingsNavigation,
  tabTitleNavItem,
} from "@/lib/navigation";
import {
  NavigationBrand,
  NavSections,
  PlanCard,
} from "@/components/layout/NavSections";

// Flat list (main + settings) used only to resolve the current page title —
// the drawer renders the grouped sections through the same NavSections as the desktop Sidebar.
const navigation = [...mainNavigation, ...settingsNavigation];

export function TopNav() {
  const { t } = useLanguage();
  const { activeOrgId } = useOrg();
  const pathname = usePathname();
  const drawerTitle = useRef<HTMLHeadingElement>(null);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  // Panels opened from the drawer return focus here: the drawer row is gone by then.
  const menuTriggerRef = useRef<HTMLButtonElement>(null);

  const currentNavItem = navigation.find((item) =>
    pathname.startsWith(`/${activeOrgId}${item.href}`),
  );
  const pageHasHeading =
    currentNavItem?.name === "Dashboard" ||
    pathname === `/${activeOrgId}/payroll`;
  const pageTitle = currentNavItem ? t(currentNavItem.name) : "AutoFlow";
  // SCRUM-631: the tab says which section this is, in the user's language. Off-nav
  // routes and the deal pages keep their own metadata title.
  const titleNavItem = tabTitleNavItem(pathname, activeOrgId);
  // Same list and match order as `currentNavItem`, so `pageTitle` is its name.
  useDocumentTitle(titleNavItem ? `${pageTitle} | AutoFlow` : null);

  const myMembership = useQuery(
    api.memberships.getMyMembership,
    activeOrgId ? { orgId: activeOrgId } : "skip",
  );
  const permissions = myMembership?.permissions || [];
  const isOwner = myMembership?.isSystemOwnerRole === true;
  const logoUrl = useQuery(
    api.orgSettings.getLogoUrl,
    activeOrgId ? { orgId: activeOrgId } : "skip",
  );

  const canSeeApprovals = permissions.includes("approve:requests");
  const pendingCount = useQuery(
    api.approvals.countPending,
    activeOrgId && canSeeApprovals ? { orgId: activeOrgId } : "skip",
  );

  const { toggleList, isListOpen } = useMessenger();
  const unreadMessages = useQuery(
    api.directMessages.getUnreadCount,
    activeOrgId ? { orgId: activeOrgId } : "skip",
  );

  return (
    <header className="sticky top-0 z-30 w-full border-b border-border bg-card text-card-foreground shrink-0">
      <GlobalSearchModal open={searchOpen} onOpenChange={setSearchOpen} />
      {/* Main nav bar */}
      <div className="flex min-h-14 w-full flex-wrap items-center justify-between gap-1 px-2 md:min-h-16 md:px-4 lg:px-6">
        {/* Left: Mobile Menu + Page Title / Desktop Title + Search */}
        <div className="flex items-center gap-2 md:gap-4 flex-1 min-w-10 md:min-w-0">
          <Sheet open={isMobileMenuOpen} onOpenChange={setIsMobileMenuOpen}>
            <SheetTrigger asChild>
              <Button
                ref={menuTriggerRef}
                variant="ghost"
                size="icon"
                className="md:hidden size-10 shrink-0 bg-indigo-500/10 text-indigo-700 dark:text-indigo-200"
              >
                <Menu className="h-5 w-5" />
                <span className="sr-only">{t("ToggleNavigationMenu")}</span>
              </Button>
            </SheetTrigger>
            {/* Sheet uses logical start positioning. Mirror only its physical slide animation. */}
            <SheetContent
              side="left"
              onOpenAutoFocus={(event) => {
                if (drawerTitle.current) {
                  event.preventDefault();
                  drawerTitle.current.focus();
                }
              }}
              onEscapeKeyDown={(event) => {
                const field = event.target;
                if (
                  field instanceof HTMLInputElement &&
                  field.hasAttribute("data-page-finder") &&
                  field.value
                )
                  event.preventDefault();
              }}
              closeLabel={t("Close")}
              aria-describedby={undefined}
              className="flex w-[min(88vw,340px)] flex-col gap-0 border-0 bg-linear-to-b from-[#182343] to-[#0c1429] p-0 text-white rtl:data-[state=open]:slide-in-from-right rtl:data-[state=closed]:slide-out-to-right motion-reduce:animate-none [&>button]:end-3 [&>button]:top-2.5 [&>button]:grid [&>button]:size-11 [&>button]:place-items-center [&>button]:rounded-lg [&>button]:bg-white/10 [&>button]:opacity-100 [&>button]:focus:ring-teal-200"
            >
              <SheetHeader className="h-16 shrink-0 justify-center space-y-0 border-b border-white/10 px-5 py-0 text-start">
                <SheetTitle
                  ref={drawerTitle}
                  tabIndex={-1}
                  className="flex items-center text-white outline-none"
                >
                  <NavigationBrand logoUrl={logoUrl} />
                </SheetTitle>
              </SheetHeader>
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain [color-scheme:dark]">
                <div className="p-4">
                  <NavSections
                    permissions={permissions}
                    isOwner={isOwner}
                    density="drawer"
                    badges={{ Approvals: pendingCount }}
                    onNavigate={() => setIsMobileMenuOpen(false)}
                  />
                </div>
                <div className="flex flex-col gap-1 border-t border-white/10 p-3 pb-[max(.75rem,env(safe-area-inset-bottom))] [&>button]:shrink-0 [&>button]:text-slate-200 [&>button:hover]:bg-white/10 [&>button>svg]:text-slate-400">
                  <PlanCard
                    permissions={permissions}
                    isOwner={isOwner}
                    density="drawer"
                    onNavigate={() => setIsMobileMenuOpen(false)}
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setIsMobileMenuOpen(false);
                      openFeedbackPanel();
                    }}
                    className="flex h-11 w-full items-center gap-3 px-3 rounded-lg text-sm font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
                  >
                    <MessageSquarePlus
                      className="h-4 w-4 shrink-0 text-slate-500"
                      aria-hidden="true"
                    />
                    <span className="flex-1 text-start">
                      {t("FeedbackWidgetTitle")}
                    </span>
                  </button>
                  <OptionalWidgetBoundary widget="expense-assistant-drawer">
                    <ExpenseAssistantButton
                      variant="drawer"
                      permissions={permissions}
                      onOpen={() => setIsMobileMenuOpen(false)}
                      returnFocusTo={() => menuTriggerRef.current}
                    />
                  </OptionalWidgetBoundary>
                </div>
              </div>
            </SheetContent>
          </Sheet>

          <div className="hidden min-w-0 flex-1 items-center gap-4 md:flex">
            {!pageHasHeading && (
              <h1 className="max-w-[45%] truncate text-lg font-bold">
                {pageTitle}
              </h1>
            )}
            <div className="relative min-w-0 max-w-md flex-1">
              <Search className="absolute start-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-slate-400" />
              <input
                type="text"
                aria-label={t("SearchPlaceholder")}
                placeholder={t("SearchPlaceholder")}
                onClick={() => setSearchOpen(true)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") setSearchOpen(true);
                }}
                readOnly
                className="ps-9 pe-3 lg:pe-14 py-2 bg-slate-100 dark:bg-white/10 rounded-lg text-sm w-full cursor-pointer focus:outline-none focus:ring-2 focus:ring-primary/20 transition-all"
              />
              <span className="absolute end-2 top-1/2 hidden -translate-y-1/2 rounded border border-border bg-card lg:inline px-1.5 py-0.5 text-[10px] font-medium text-slate-500">
                ⌘K
              </span>
            </div>
          </div>
        </div>

        {/* Right: mobile search toggle + org + lang + bell + user */}
        <div className="flex items-center gap-0 lg:gap-2 shrink-0 max-w-full flex-wrap dark:[&>button]:text-slate-300 dark:[&>button:hover]:bg-white/10">
          <Button
            variant="ghost"
            size="icon"
            className="md:hidden size-9"
            aria-label={t("SearchPlaceholder")}
            onClick={() => setSearchOpen(true)}
          >
            <Search className="h-4 w-4" />
          </Button>
          <OrgSwitcher />
          <LanguageSwitcher />
          {/* Messenger button — the only entry to the conversation list (no floating button, SCRUM-612) */}
          <button
            type="button"
            onClick={toggleList}
            className="relative p-2 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-700 transition-colors"
            aria-label={t("Messages")}
            aria-expanded={isListOpen}
            id={MESSENGER_TRIGGER_ID}
          >
            <MessagesSquare className="h-5 w-5" />
            {unreadMessages != null && unreadMessages > 0 && (
              <span className="absolute -top-0.5 -end-0.5 min-w-[16px] h-4 rounded-full bg-blue-500 text-white text-[9px] font-bold flex items-center justify-center px-0.5 border-2 border-white">
                {unreadMessages > 9 ? "9+" : unreadMessages}
              </span>
            )}
          </button>
          {/* Feedback — desktop top bar; on phones it lives in the menu drawer */}
          <button
            type="button"
            onClick={openFeedbackPanel}
            className="hidden md:inline-flex p-2 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-700 transition-colors"
            aria-label={t("FeedbackWidgetTitle")}
            title={t("FeedbackWidgetTitle")}
          >
            <MessageSquarePlus className="h-5 w-5" />
          </button>
          {/* Expense assistant (SCRUM-1039) — same placement as Feedback; renders only when allowed and switched on */}
          <OptionalWidgetBoundary widget="expense-assistant-bar">
            <ExpenseAssistantButton variant="bar" permissions={permissions} />
          </OptionalWidgetBoundary>
          <OptionalWidgetBoundary widget="whats-new">
            <WhatsNewButton />
          </OptionalWidgetBoundary>
          <NotificationsBell />
          <div className="flex items-center justify-center">
            <UserButton />
          </div>
        </div>
      </div>
      {/* On phones give the title its own line only when the page lacks one.
          Messages already names the directory or the open thread. */}
      {!pageHasHeading && pathname !== `/${activeOrgId}/messages` && (
        <h1 className="px-4 pb-2 text-sm font-bold [overflow-wrap:anywhere] md:hidden [body:has(main_h1)_&]:hidden">
          {pageTitle}
        </h1>
      )}
    </header>
  );
}
