"use client";
import { RoleGuard } from "@/components/auth/RoleGuard";
import { LeadBoundary } from "@/components/leads/LeadBoundary";
import { LeadInbox } from "@/components/leads/LeadInbox";
export default function LeadsPage() {
  return (
    <RoleGuard permissions={["view:leads"]}>
      <LeadBoundary>
        <LeadInbox />
      </LeadBoundary>
    </RoleGuard>
  );
}
