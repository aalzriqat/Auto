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
    orgArgs: [],
    optionalArgs: [],
    order: [],
    unresolved: [],
    ...overrides,
  };
}

const gated = (permission: string, overrides: Overrides = {}): Overrides => ({
  permissions: [[permission]],
  planGates: ["require:websiteBuilder"],
  orgArgs: ["args.orgId [args]"],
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
    gated("website.manage", {
      orgGuards: ["branch.orgId !== orgId"],
      dbGets: [
        "args.orgId [org]",
        "insert websiteSettings [orgId=args.orgId]",
        "patch existing._id [row]",
        "insert websitePublishedSections [orgId=orgId]",
        "route.routeToBranchId [compared]",
        "insert websiteLeadRouting [orgId=orgId]",
      ],
    }),
  ),
  row("checkSubdomain", "mutation", gated("website.domain.manage", { orgGuards: ["existing.orgId === args.orgId"] })),
  row(
    "searchDomain",
    "mutation",
    gated("website.domain.manage", {
      registrar: ["searchDomain"],
      orgGuards: ["existing.orgId !== args.orgId"],
      dbGets: ["insert domainSearchLogs [orgId=args.orgId]"],
    }),
  ),
  row(
    "saveDraft",
    "mutation",
    gated("website.manage", {
      orgGuards: ["branch.orgId !== orgId", "company.orgId !== args.orgId", "existing.orgId !== orgId"],
      dbGets: [
        "args.activeFinanceCompanyId [compared]",
        "insert websiteSettings [orgId=args.orgId]",
        "patch existing._id [row]",
        "insert websitePublishedSections [orgId=orgId]",
        "settingsId [unproven]",
        "patch existingPrimary._id [row]",
        "insert websiteDomains [orgId=args.orgId]",
        "patch settings._id [row]",
        "route.routeToBranchId [compared]",
        "insert websiteLeadRouting [orgId=orgId]",
      ],
    }),
  ),
  row(
    "purchaseDomain",
    "mutation",
    gated("website.domain.manage", {
      registrar: ["configureDns", "purchaseDomain", "searchDomain"],
      orgArgs: ["args.orgId [args]", "orgId [param]"],
      orgGuards: ["existing.orgId !== orgId"],
      dbGets: ["patch existingPrimary._id [row]", "insert websiteDomains [orgId=args.orgId]", "patch settings._id [row]"],
    }),
  ),
  row(
    "publish",
    "mutation",
    gated("website.publish", {
      orgArgs: ["args.orgId [args]", "orgId [param]"],
      dbGets: [
        "orgId [org]",
        "storage.getUrl",
        "websiteSettings.activeFinanceCompanyId [unproven]",
        "insert websitePublishSnapshots [orgId=args.orgId]",
        "patch snapshotId [row]",
        "patch settings._id [row]",
        "patch primaryDomain._id [row]",
      ],
    }),
  ),
  row("unpublish", "mutation", gated("website.publish", { orgArgs: ["args.orgId [args]", "orgId [param]"], dbGets: ["patch settings._id [row]"] })),
  row("preview", "query", gated("website.view", { orgArgs: ["args.orgId [args]", "orgId [param]"], dbGets: ["orgId [org]", "storage.getUrl", "websiteSettings.activeFinanceCompanyId [unproven]"] })),
  row("resolveDomain", "query", {
    planGates: ["has:websiteBuilder"],
    orgArgs: ["domain.orgId [host]"],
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
    orgArgs: ["domain.orgId [host]"],
    rateLimits: ["websiteLeadContact", "websiteLeadFingerprint", "websiteLeadHost", "websiteLeadOrg"],
    orgGuards: ["snapshot.orgId !== domain.orgId", "vehicle.orgId !== domain.orgId"],
    dbGets: [
      "insert websiteLeadAbuseEvents [orgId=args.orgId as Id<\"organizations\">]",
      "domain.websiteSettingsId [unproven]",
      "snapshotId [compared]",
      "vehicleId [compared]",
      "insert customers [orgId=domain.orgId]",
      "insert leads [orgId=domain.orgId]",
      "insert tasks [orgId=domain.orgId]",
    ],
  }),
  row(
    "addLeadBlocklistEntry",
    "mutation",
    gated("website.leads.manage", {
      orgGuards: ["domain.orgId !== args.orgId"],
      dbGets: ["patch existing._id [row]", "insert websiteLeadBlocklist [orgId=args.orgId]"],
    }),
  ),
  row(
    "removeLeadBlocklistEntry",
    "mutation",
    gated("website.leads.manage", { ownedRows: ["websiteLeadBlocklist"], dbGets: ["delete args.entryId [owned]"] }),
  ),
  // The one permission-checked door with no plan gate: it reads only the org's own rows.
  row("listLeadBlocklist", "query", { permissions: [["website.leads.manage"]], orgArgs: ["args.orgId [args]"] }),
];
