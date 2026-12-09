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
 * with a written reason (see COVERAGE and EXEMPT in websiteDoorCoverage.ts).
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
    dbGets: [],
    order: [],
    unresolved: [],
    ...overrides,
  };
}

const gated = (permission: string, overrides: Overrides = {}): Overrides => ({
  permissions: [[permission]],
  planGates: ["require:websiteBuilder"],
  ...overrides,
});

/**
 * Every `ctx.db.get` of an id that nothing in the same function proves to be the org's. Each is reached only
 * through ids the website doors themselves wrote (SCRUM-1126 round 4, P-a and P-b investigation); a get that
 * is not here and is not `org`, `owned` or `compared` fails the census.
 */
export const UNPROVEN_GET_REASONS: Record<string, string> = {
  "saveDraft | settingsId [unproven]": "the id of the settings row this same call has just inserted for args.orgId",
  "publish | websiteSettings.activeFinanceCompanyId [unproven]":
    "websiteSettings.activeFinanceCompanyId has one writer, saveDraft, which refuses a company of another org (company.orgId !== args.orgId); the settings row is this org's",
  "preview | websiteSettings.activeFinanceCompanyId [unproven]": "same single writer as publish: saveDraft checks company.orgId before storing it",
  "createPublicLead | domain.websiteSettingsId [unproven]":
    "websiteDomains.websiteSettingsId is written only by saveDraft and purchaseDomain from the caller org's own settings row, and activePublishedSnapshot then requires snapshot.orgId === domain.orgId and snapshot.websiteSettingsId === settings._id",
};

export const WEBSITE_DOOR_TABLE: readonly DoorFacts[] = [
  row("getStatus", "query", gated("website.view")),
  row(
    "startSetup",
    "mutation",
    gated("website.manage", { orgGuards: ["branch.orgId !== orgId"], dbGets: ["args.orgId [org]", "route.routeToBranchId [compared]"] }),
  ),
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
      dbGets: ["args.activeFinanceCompanyId [compared]", "settingsId [unproven]", "route.routeToBranchId [compared]"],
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
  row("publish", "mutation", gated("website.publish", { dbGets: ["orgId [org]", "websiteSettings.activeFinanceCompanyId [unproven]"] })),
  row("unpublish", "mutation", gated("website.publish")),
  row("preview", "query", gated("website.view", { dbGets: ["orgId [org]", "websiteSettings.activeFinanceCompanyId [unproven]"] })),
  row("resolveDomain", "query", {
    planGates: ["has:websiteBuilder"],
    orgGuards: ["settings.orgId !== domain.orgId", "snapshot.orgId !== domain.orgId"],
    dbGets: ["domain.websiteSettingsId [compared]", "snapshotId [compared]"],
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
    dbGets: ["domain.websiteSettingsId [unproven]", "snapshotId [compared]", "vehicleId [compared]"],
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
