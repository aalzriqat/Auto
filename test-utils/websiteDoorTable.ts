/**
 * SCRUM-1126. The door table for convex/websites.ts: every registered function and
 * the conditions it evaluates, written out as a literal so a reviewer can read the
 * policy without running anything.
 *
 * It is NOT trusted on its own. convex/websitesDoorCensus.test.ts re-derives the
 * same facts from the production source with the TypeScript compiler and fails,
 * naming the door, when the two disagree. The permission cross product
 * (convex/websitesDoorPermissions.test.ts) is generated from this table, so a door
 * or a permission can neither be added nor changed without both being updated.
 *
 * Reading the columns (a column that is absent for a door is empty or false):
 *   permissions  one list per requireTenantAuth call; the caller must hold ALL of a list
 *   ownedRows    tables whose caller-supplied row id is proven to belong to the org
 *   planGates    require:<gate> refuses; has:<gate> is a boolean the door acts on
 *   orgGuards    comparisons of an org id inside the body (cross-tenant reference checks)
 *
 * The document-state branches a door reads are not listed per door: the census
 * derives them and requires each one to be covered by a named test or exempted
 * with a written reason (see STATE_GUARD_COVERAGE in the census file).
 */
import type { DoorFacts } from "./websiteDoorFacts";

type Overrides = Partial<Omit<DoorFacts, "door" | "kind">>;

function row(door: string, kind: string, overrides: Overrides = {}): DoorFacts {
  return {
    door,
    kind,
    permissions: [],
    ownedRows: [],
    planGates: [],
    rateLimits: [],
    turnstile: false,
    registrar: [],
    internalCalls: [],
    orgGuards: [],
    stateGuards: [],
    scopedReads: [],
    unresolved: [],
    ...overrides,
  };
}

const gated = (permission: string, overrides: Overrides = {}): Overrides => ({
  permissions: [[permission]],
  planGates: ["require:websiteBuilder"],
  ...overrides,
});

export const WEBSITE_DOOR_TABLE: readonly DoorFacts[] = [
  row("getStatus", "query", gated("website.view")),
  row("startSetup", "mutation", gated("website.manage", { orgGuards: ["branch.orgId !== orgId"] })),
  row("checkSubdomain", "mutation", gated("website.domain.manage", { orgGuards: ["existing.orgId === args.orgId"] })),
  row(
    "searchDomain",
    "mutation",
    gated("website.domain.manage", { registrar: ["searchDomain"], orgGuards: ["existing.orgId !== args.orgId"] }),
  ),
  row(
    "saveDraft",
    "mutation",
    gated("website.manage", {
      orgGuards: ["branch.orgId !== orgId", "company.orgId !== args.orgId", "existing.orgId !== orgId"],
    }),
  ),
  row(
    "purchaseDomain",
    "mutation",
    gated("website.domain.manage", {
      registrar: ["configureDns", "purchaseDomain", "searchDomain"],
      orgGuards: ["existing.orgId !== orgId"],
    }),
  ),
  row("publish", "mutation", gated("website.publish")),
  row("unpublish", "mutation", gated("website.publish")),
  row("preview", "query", gated("website.view")),
  row("resolveDomain", "query", {
    planGates: ["has:websiteBuilder"],
    orgGuards: ["settings.orgId !== domain.orgId", "snapshot.orgId !== domain.orgId"],
  }),
  row("resolveOrgIdForHost", "internalQuery"),
  row("submitPublicLead", "action", {
    rateLimits: ["websiteLeadFingerprint"],
    turnstile: true,
    internalCalls: ["createPublicLead"],
  }),
  row("createPublicLead", "internalMutation", {
    planGates: ["has:websiteBuilder"],
    rateLimits: ["websiteLeadContact", "websiteLeadFingerprint", "websiteLeadHost", "websiteLeadOrg"],
    orgGuards: ["snapshot.orgId !== domain.orgId", "vehicle.orgId !== domain.orgId"],
  }),
  row("addLeadBlocklistEntry", "mutation", gated("website.leads.manage", { orgGuards: ["domain.orgId !== args.orgId"] })),
  row(
    "removeLeadBlocklistEntry",
    "mutation",
    gated("website.leads.manage", { ownedRows: ["websiteLeadBlocklist"] }),
  ),
  // The one permission-checked door with no plan gate: it reads only the org's own rows.
  row("listLeadBlocklist", "query", { permissions: [["website.leads.manage"]] }),
];
