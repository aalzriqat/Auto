"use client";

import { visibleNavGroups } from "@/lib/navigation";
import Link from "next/link";
import { useOrg } from "@/components/providers/OrgProvider";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import {
  NavigationBrand,
  NavSections,
  PlanCard,
} from "@/components/layout/NavSections";

export function Sidebar() {
  const { activeOrgId } = useOrg();

  const myMembership = useQuery(
    api.memberships.getMyMembership,
    activeOrgId ? { orgId: activeOrgId } : "skip",
  );
  const permissions = myMembership?.permissions || [];
  const isOwner = myMembership?.isSystemOwnerRole === true;
  const home = visibleNavGroups(permissions, isOwner)
    .flatMap((group) => group.items)
    .find((item) => item.name === "Dashboard");
  const logoUrl = useQuery(
    api.orgSettings.getLogoUrl,
    activeOrgId ? { orgId: activeOrgId } : "skip",
  );

  const canSeeApprovals = permissions.includes("approve:requests");
  const pendingCount = useQuery(
    api.approvals.countPending,
    activeOrgId && canSeeApprovals ? { orgId: activeOrgId } : "skip",
  );

  return (
    <aside className="hidden md:flex flex-col self-stretch w-64 shrink-0 border-e border-white/10 bg-linear-to-b from-[#182343] to-[#0c1429] text-white dark:from-[#111c38] dark:to-[#0a1020]">
      <div className="sticky top-0 flex h-dvh min-h-0 flex-col">
        {/* 64px, the same height as the top bar, so the two borders line up. */}
        <div className="flex h-16 items-center px-5 border-b border-white/10 shrink-0">
          {home && activeOrgId ? (
            <Link
              href={`/${activeOrgId}${home.href}`}
              className="flex items-center justify-center rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-200"
            >
              <NavigationBrand logoUrl={logoUrl} />
            </Link>
          ) : (
            <NavigationBrand logoUrl={logoUrl} />
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-4 [scrollbar-width:thin] [color-scheme:dark]">
          <NavSections
            permissions={permissions}
            isOwner={isOwner}
            density="desktop"
            badges={{ Approvals: pendingCount }}
          />
        </div>

        <div className="shrink-0 border-t border-white/10 px-3 py-2 empty:hidden">
          <PlanCard
            permissions={permissions}
            isOwner={isOwner}
            density="desktop"
          />
        </div>
      </div>
    </aside>
  );
}
