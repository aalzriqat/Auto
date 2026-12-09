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
 * Reading the columns:
 *   permissions  one list per requireTenantAuth call; the caller must hold ALL of a list
 *   ownedRows    tables whose caller-supplied row id is proven to belong to the org
 *   planGates    require:<gate> refuses; has:<gate> is a boolean the door acts on
 *   orgGuards    comparisons of an org id inside the body (cross-tenant reference checks)
 */
import type { DoorFacts } from "./websiteDoorFacts";

const none = () => ({
  ownedRows: [] as string[],
  rateLimits: [] as string[],
  turnstile: false,
  registrar: [] as string[],
  internalCalls: [] as string[],
  stateGuards: [] as string[],
});

export const WEBSITE_DOOR_TABLE: readonly DoorFacts[] = [
  {
    ...none(),
    door: "getStatus",
    kind: "query",
    permissions: [["website.view"]],
    planGates: ["require:websiteBuilder"],
    orgGuards: [],
  },
  {
    ...none(),
    door: "startSetup",
    kind: "mutation",
    permissions: [["website.manage"]],
    planGates: ["require:websiteBuilder"],
    orgGuards: ["branch.orgId !== orgId"],
  },
  {
    ...none(),
    door: "checkSubdomain",
    kind: "mutation",
    permissions: [["website.domain.manage"]],
    planGates: ["require:websiteBuilder"],
    orgGuards: ["existing.orgId === args.orgId"],
  },
  {
    ...none(),
    door: "searchDomain",
    kind: "mutation",
    permissions: [["website.domain.manage"]],
    planGates: ["require:websiteBuilder"],
    registrar: ["searchDomain"],
    orgGuards: ["existing.orgId !== args.orgId"],
  },
  {
    ...none(),
    door: "saveDraft",
    kind: "mutation",
    permissions: [["website.manage"]],
    planGates: ["require:websiteBuilder"],
    orgGuards: ["branch.orgId !== orgId", "company.orgId !== args.orgId", "existing.orgId !== orgId"],
    stateGuards: ["company.isActive", "settings.status"],
  },
  {
    ...none(),
    door: "purchaseDomain",
    kind: "mutation",
    permissions: [["website.domain.manage"]],
    planGates: ["require:websiteBuilder"],
    registrar: ["configureDns", "purchaseDomain", "searchDomain"],
    orgGuards: ["existing.orgId !== orgId"],
    stateGuards: ["search.available"],
  },
  {
    ...none(),
    door: "publish",
    kind: "mutation",
    permissions: [["website.publish"]],
    planGates: ["require:websiteBuilder"],
    orgGuards: [],
    stateGuards: ["primaryDomain.status"],
  },
  {
    ...none(),
    door: "unpublish",
    kind: "mutation",
    permissions: [["website.publish"]],
    planGates: ["require:websiteBuilder"],
    orgGuards: [],
  },
  {
    ...none(),
    door: "preview",
    kind: "query",
    permissions: [["website.view"]],
    planGates: ["require:websiteBuilder"],
    orgGuards: [],
  },
  {
    ...none(),
    door: "resolveDomain",
    kind: "query",
    permissions: [],
    planGates: ["has:websiteBuilder"],
    orgGuards: ["settings.orgId !== domain.orgId", "snapshot.orgId !== domain.orgId"],
    stateGuards: ["domain.status", "settings.enabled", "settings.status"],
  },
  {
    ...none(),
    door: "resolveOrgIdForHost",
    kind: "internalQuery",
    permissions: [],
    planGates: [],
    orgGuards: [],
  },
  {
    ...none(),
    door: "submitPublicLead",
    kind: "action",
    permissions: [],
    planGates: [],
    rateLimits: ["websiteLeadFingerprint"],
    turnstile: true,
    internalCalls: ["createPublicLead"],
    orgGuards: [],
  },
  {
    ...none(),
    door: "createPublicLead",
    kind: "internalMutation",
    permissions: [],
    planGates: ["has:websiteBuilder"],
    rateLimits: ["websiteLeadContact", "websiteLeadFingerprint", "websiteLeadHost", "websiteLeadOrg"],
    orgGuards: ["snapshot.orgId !== domain.orgId", "vehicle.orgId !== domain.orgId"],
    stateGuards: ["domain.status", "row.expiresAt", "settings.enabled", "settings.status", "vehicle.isDeleted"],
  },
  {
    ...none(),
    door: "addLeadBlocklistEntry",
    kind: "mutation",
    permissions: [["website.leads.manage"]],
    planGates: ["require:websiteBuilder"],
    orgGuards: ["domain.orgId !== args.orgId"],
  },
  {
    ...none(),
    door: "removeLeadBlocklistEntry",
    kind: "mutation",
    permissions: [["website.leads.manage"]],
    planGates: ["require:websiteBuilder"],
    ownedRows: ["websiteLeadBlocklist"],
    orgGuards: [],
  },
  {
    ...none(),
    door: "listLeadBlocklist",
    kind: "query",
    permissions: [["website.leads.manage"]],
    planGates: [],
    orgGuards: [],
  },
];
