"use client";

import { useEffect, useId, useRef, useState } from "react";
import { PageFinder } from "./PageFinder";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useQuery } from "convex/react";
import {
  ChevronRight,
  CreditCard,
  Settings,
  UsersRound,
  CarFront,
  ChartNoAxesCombined,
} from "lucide-react";
import { api } from "@/convex/_generated/api";
import Image from "next/image";
import { useLanguage } from "@/components/providers/LanguageProvider";
import { useOrg } from "@/components/providers/OrgProvider";
import { cn } from "@/lib/utils";
import {
  isNavPathActive,
  visibleFooterNavItems,
  visibleNavGroups,
  type NavItem,
  type VisibleNavGroup,
} from "@/lib/navigation";

export function NavigationBrand({ logoUrl }: { logoUrl?: string | null }) {
  const { t } = useLanguage();
  if (logoUrl)
    return (
      <Image
        unoptimized
        src={logoUrl}
        alt={t("Dealership")}
        width={160}
        height={40}
        className="h-10 w-auto max-w-[160px] rounded-lg bg-white object-contain px-2"
      />
    );
  return (
    <span
      dir="ltr"
      className="inline-flex items-center gap-2 text-[22px] font-bold tracking-tight text-white"
    >
      <Image
        src="/icon.png"
        alt=""
        width={48}
        height={48}
        className="size-12 rounded-xl"
        priority
      />
      <span>
        Auto<span className="text-teal-200">Flow</span>
      </span>
    </span>
  );
}

export type NavDensity = "desktop" | "drawer";

const ROW_HEIGHT: Record<NavDensity, string> = {
  desktop: "min-h-10",
  drawer: "min-h-11",
};

const FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-200 focus-visible:ring-inset";

interface NavRowProps {
  item: NavItem;
  orgId: string;
  pathname: string;
  density: NavDensity;
  result?: boolean;
  badge?: number | null;
  onNavigate?: () => void;
}

function NavRow({
  item,
  orgId,
  pathname,
  density,
  badge,
  result,
  onNavigate,
}: NavRowProps) {
  const { t } = useLanguage();
  const active = isNavPathActive(pathname, `/${orgId}${item.href}`);
  const tile = !result && density === "drawer" && item.group === "overview";
  return (
    <li>
      <Link
        href={`/${orgId}${item.href}`}
        onClick={onNavigate}
        aria-current={active ? "page" : undefined}
        className={cn(
          "relative flex items-center gap-3 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors motion-reduce:transition-none",
          ROW_HEIGHT[density],
          tile &&
            "h-full min-h-20 flex-col justify-center gap-1.5 rounded-xl bg-white/5 px-1 py-3 text-center text-[13px]",
          FOCUS_RING,
          active
            ? "bg-indigo-500/30 font-semibold text-white ring-1 ring-inset ring-indigo-300/20 before:absolute before:start-0 before:h-5 before:w-1 before:rounded-full before:bg-teal-300"
            : "text-slate-200 hover:bg-white/10 hover:text-white",
        )}
      >
        <item.icon
          className={cn(
            "size-[17px] shrink-0",
            tile && "size-5",
            active ? "text-teal-200" : "text-slate-400",
          )}
          aria-hidden="true"
        />
        <span
          className={cn("min-w-0 [overflow-wrap:anywhere]", !tile && "flex-1")}
        >
          {t(item.name)}
        </span>
        {badge != null && badge > 0 && (
          <span
            className={cn(
              "rounded-md bg-rose-200 px-1.5 text-xs font-bold leading-5 text-rose-950",
              tile && "absolute end-1 top-1",
            )}
          >
            {badge}
          </span>
        )}
      </Link>
    </li>
  );
}

const areas = {
  customersSales: [UsersRound, "bg-indigo-400/15 text-indigo-200"],
  inventorySourcing: [CarFront, "bg-sky-400/15 text-sky-200"],
  financeReports: [ChartNoAxesCombined, "bg-teal-400/15 text-teal-200"],
  settings: [Settings, "bg-white/5 text-slate-300"],
} as const;

interface NavSectionProps extends Omit<NavRowProps, "item" | "badge"> {
  section: VisibleNavGroup;
  badges?: NavSectionsProps["badges"];
  expanded: boolean;
  onToggle: () => void;
}

function NavSection({
  section,
  badges,
  expanded,
  onToggle,
  ...row
}: NavSectionProps) {
  const { t } = useLanguage();
  const listId = useId();
  const listRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (!expanded) return;
    const list = listRef.current;
    (
      list?.querySelector('[aria-current="page"]') ?? list?.firstElementChild
    )?.scrollIntoView?.({ block: "nearest" });
  }, [expanded]);
  const { group, items } = section;
  const links = items.map((item) => (
    <NavRow key={item.name} item={item} badge={badges?.[item.name]} {...row} />
  ));
  if (group.id === "overview" || items.length === 1) {
    return <ul className="space-y-1">{links}</ul>;
  }

  const [Icon, tone] = areas[group.id];
  const active = items.find((item) =>
    isNavPathActive(row.pathname, "/" + row.orgId + item.href),
  );
  const caption = t(group.captionKey ?? "NavMainLabel");
  const trigger = cn(
    "flex w-full cursor-pointer list-none items-center gap-2.5 rounded-xl px-2 py-2 text-start text-sm font-semibold text-slate-100 hover:bg-white/10 [&::-webkit-details-marker]:hidden",
    FOCUS_RING,
    row.density === "drawer" && "min-h-14 gap-3 px-3",
    expanded && "bg-white/5",
    active &&
      !expanded &&
      "bg-indigo-500/25 ring-1 ring-inset ring-indigo-300/30",
  );
  const label = (
    <>
      <span
        className={cn(
          "grid size-8 shrink-0 place-items-center rounded-lg",
          tone,
        )}
      >
        <Icon size={18} aria-hidden />
      </span>
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        {caption}
        {active && !expanded && (
          <span className="block text-xs font-medium text-teal-200">
            {t(active.name)}
          </span>
        )}
      </span>
      <ChevronRight
        size={16}
        aria-hidden
        className={cn(
          "shrink-0 text-slate-400",
          expanded ? "rotate-90" : "rtl:rotate-180",
        )}
      />
    </>
  );
  const list = (
    <ul
      ref={listRef}
      id={listId}
      aria-label={caption}
      hidden={!expanded}
      className="my-1 ms-5 border-s border-white/15 ps-2"
    >
      {links}
    </ul>
  );
  const current = active && !expanded ? "location" : undefined;

  // Keep the administrative disclosure as a button. Business areas use
  // native summary activation, coordinated by the same single open id.
  return (
    <div
      onKeyDown={(event) => {
        if (event.key === "Escape" && expanded && row.density === "desktop") {
          event.preventDefault();
          event.currentTarget
            .querySelector<HTMLElement>("summary,button")
            ?.focus();
          onToggle();
        }
      }}
    >
      {group.id === "settings" ? (
        <>
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={listId}
            aria-current={current}
            className={trigger}
            onClick={onToggle}
          >
            {label}
          </button>
          {list}
        </>
      ) : (
        <details open={expanded}>
          <summary
            className={trigger}
            aria-current={current}
            aria-controls={listId}
            onClick={(event) => {
              event.preventDefault();
              onToggle();
            }}
          >
            {label}
          </summary>
          {list}
        </details>
      )}
    </div>
  );
}

interface NavSectionsProps {
  permissions: readonly string[];
  isOwner: boolean;
  density: NavDensity;
  /** Count badges by nav item name (Approvals); the caller owns who may see which count. */
  badges?: Readonly<Record<string, number | null | undefined>>;
  /** Called after a link is chosen, so the drawer can close. */
  onNavigate?: () => void;
}

export function NavSections(props: NavSectionsProps) {
  const { activeOrgId } = useOrg();
  const pathname = usePathname();
  if (!activeOrgId) return null;
  return (
    <Navigation
      key={pathname}
      {...props}
      pathname={pathname}
      orgId={activeOrgId}
    />
  );
}

function Navigation({
  permissions,
  isOwner,
  density,
  badges,
  onNavigate,
  orgId,
  pathname,
}: NavSectionsProps & { orgId: string; pathname: string }) {
  const { t } = useLanguage();

  const sections = visibleNavGroups(permissions, isOwner);
  const overview = sections.find((section) => section.group.id === "overview");
  const groups = sections.filter((section) => section.group.id !== "overview");
  const active = groups.find((section) =>
    section.items.some((item) =>
      isNavPathActive(pathname, "/" + orgId + item.href),
    ),
  );
  // An explicit close (null) lasts until the route changes. Undefined follows
  // the current route, including when membership arrives after first render.
  const [choice, choose] = useState<VisibleNavGroup["group"]["id"] | null>();
  const open = choice === undefined ? active?.group.id : choice;

  const searchable = [
    ...sections.flatMap((s) => s.items),
    ...visibleFooterNavItems(permissions, isOwner),
  ];
  // Direct singletons are already visible. Never shortcut a page outside the filtered catalog.
  const hiddenPages = groups
    .filter((s) => s.items.length > 1)
    .flatMap((s) => s.items);
  const shortcuts = ["DealsTitle", "Vehicles", "Reports"].flatMap((name) =>
    hiddenPages.filter(
      (item) =>
        item.name === name &&
        !isNavPathActive(pathname, "/" + orgId + item.href),
    ),
  );
  const row = { orgId, pathname, density, badges, onNavigate };
  return (
    <nav aria-label={t("NavMainLabel")}>
      <PageFinder
        items={searchable}
        renderItem={(item, reset) => (
          <NavRow
            key={item.name}
            {...row}
            item={item}
            result
            badge={badges?.[item.name]}
            onNavigate={() => {
              reset();
              onNavigate?.();
            }}
          />
        )}
      >
        {overview && (
          <ul
            className={
              density === "drawer"
                ? "grid grid-cols-[repeat(auto-fit,minmax(4.75rem,1fr))] gap-2"
                : "space-y-1"
            }
          >
            {overview.items.map((item) => (
              <NavRow
                key={item.name}
                {...row}
                item={item}
                badge={badges?.[item.name]}
              />
            ))}
          </ul>
        )}
        {groups.length > 0 && (
          <div
            className={cn(
              "space-y-1",
              overview && "mt-5 border-t border-white/10 pt-4",
            )}
          >
            {groups.length > 1 && (
              <p className="mb-2 px-3 text-xs font-semibold text-slate-400">
                {t("NavWorkspaces")}
              </p>
            )}
            {groups.map((section) => (
              <NavSection
                key={section.group.id}
                section={section}
                {...row}
                expanded={open === section.group.id}
                onToggle={() =>
                  choose(open === section.group.id ? null : section.group.id)
                }
              />
            ))}
          </div>
        )}
        {!groups.some((s) => s.group.id === open && s.items.length > 1) &&
          shortcuts.length > 0 && (
            <div className="mt-4 border-t border-white/10 pt-4">
              <p className="mb-2 px-3 text-xs font-semibold text-slate-400">
                {t("NavShortcuts")}
              </p>
              <ul
                aria-label={t("NavShortcuts")}
                className="grid grid-cols-[repeat(auto-fit,minmax(4rem,1fr))] gap-1.5"
              >
                {shortcuts.map((item) => (
                  <li key={item.name}>
                    <Link
                      href={"/" + orgId + item.href}
                      onClick={onNavigate}
                      className={cn(
                        "flex h-full min-h-16 flex-col items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-1 py-2 text-center text-xs font-medium text-slate-100 hover:bg-white/10",
                        FOCUS_RING,
                      )}
                    >
                      <item.icon
                        size={18}
                        aria-hidden
                        className="text-teal-200"
                      />
                      <span className="[overflow-wrap:anywhere]">
                        {t(item.name)}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          )}
      </PageFinder>
    </nav>
  );
}

interface PlanCardProps {
  permissions: readonly string[];
  isOwner: boolean;
  density: NavDensity;
  onNavigate?: () => void;
}

/**
 * The owner's plan card: the one entry to Billing (it is no longer a list row).
 * Renders for whoever may see the footer Billing item, the same OWNER gate as before.
 */
export function PlanCard({
  permissions,
  isOwner,
  density,
  onNavigate,
}: PlanCardProps) {
  const { t, isRtl } = useLanguage();
  const { activeOrgId } = useOrg();
  const pathname = usePathname();
  const billing = visibleFooterNavItems(permissions, isOwner)[0];
  const subscription = useQuery(
    api.subscriptions.getMySubscription,
    activeOrgId && billing ? { orgId: activeOrgId } : "skip",
  );
  if (!activeOrgId || !billing) return null;
  const href = `/${activeOrgId}${billing.href}`;
  const active = isNavPathActive(pathname, href);
  return (
    <div data-nav-surface="plan-card">
      <Link
        href={href}
        onClick={onNavigate}
        aria-current={active ? "page" : undefined}
        className={cn(
          "flex items-center gap-2 rounded-lg px-2 py-3 text-white hover:bg-white/10",
          density === "drawer" && "min-h-11",
          FOCUS_RING,
          active && "ring-1 ring-inset ring-teal-300 bg-indigo-500/30",
        )}
      >
        <CreditCard size={19} className="shrink-0 text-teal-200" aria-hidden />
        <span className="flex-1 text-[13px] font-medium">
          {t("BillingManagePlan")}
        </span>
        {subscription?.planDetails && (
          <span className="max-w-16 truncate rounded-md bg-teal-300/10 px-2 py-1 text-xs text-teal-200">
            {isRtl
              ? subscription.planDetails.nameAr
              : subscription.planDetails.name}
          </span>
        )}
      </Link>
    </div>
  );
}
