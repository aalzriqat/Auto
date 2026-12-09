/**
 * SCRUM-1126: which named behaviour test drives each branch and each table read of
 * each website door. The census (convex/websitesDoorCensus.test.ts) derives the
 * branches and reads from convex/websites.ts and the modules it delegates to, and
 * fails when a (door, branch) or (door, read) pair is in neither map below.
 *
 * Coverage is bound per door: a credited test must still exist and its body must
 * call THAT door (or name the driver loop that does), so a test written for one
 * door can never be credited to another. A fact is written as the branch text the
 * extractor reads (`settings.status`) or as `read <table>:<index>[<equality terms>]`.
 */

export type Proof = { file: string; title: string; marker?: string };

const READS = "convex/websitesDoorReads.test.ts";
const GUARDS = "convex/websitesDoorGuards.test.ts";
const TENANCY = "convex/websitesDoorTenancy.test.ts";
const LEAD_ABUSE = "convex/websitesLeadAbuse.test.ts";
const LEAD_STATE = "convex/websitesLeadState.test.ts";
const OLD_SUITE = "convex/websites.test.ts";

const proof = (file: string, title: string, marker?: string): Proof => ({ file, title, ...(marker ? { marker } : {}) });

/** Calls that mark a test body as driving a door, when its name is not api.websites.<door>. */
export const DOOR_MARKERS: Record<string, string[]> = {
  createPublicLead: ["submitLead(", "submitPublicLead", "createPublicLead", "limitedLeadIsRefused", "expectNotServed"],
  submitPublicLead: ["submitLead(", "submitPublicLead"],
  resolveDomain: ["resolveDomain", "expectNotServed"],
  resolveOrgIdForHost: ["resolveOrgIdForHost"],
};

export const COVERAGE = new Map<string, Proof[]>();
export const EXEMPT = new Map<string, string>();

function cover(doors: string[], facts: string[], ...proofs: Proof[]): void {
  for (const door of doors) for (const fact of facts) COVERAGE.set(`${door} | ${fact}`, [...(COVERAGE.get(`${door} | ${fact}`) ?? []), ...proofs]);
}
function excuse(doors: string[], facts: string[], reason: string): void {
  for (const door of doors) for (const fact of facts) EXEMPT.set(`${door} | ${fact}`, reason);
}

const INPUT = "caller input shape or length check on a field of the request; not stored document state";
const DISPLAY = "display or fallback value in a response; no access or lifecycle decision depends on it";
const FIXED = "a constant of the door's own default setup (not caller input), so the branch cannot differ between callers";
const NO_ROUTE = "startSetup passes only its own default routes, which carry no assignee and no branch, so this branch cannot run from this door; saveDraft carries the caller's routes and is tested with a foreign assignee and branch";
const EACH_DOOR = (door: string) => proof(READS, "${door} | reads and writes only this dealership's rows; the rival's rows are byte-identical afterwards", "DRIVERS[door]");

/**
 * Doors that run the public projection, and doors that need a setup row. The looped tests import these
 * lists and the coverage below is generated from them, so dropping a door from a list removes its
 * coverage and turns the census red (SCRUM-1126 round 4, B4).
 */
export const PROJECTION_DOORS = ["publish", "preview"] as const;
export const SETUP_REQUIRED_DOORS = ["purchaseDomain", "publish", "unpublish", "preview"] as const;
const PROJECTION = "convex/websitesDoorProjection.test.ts";

// ─── getStatus ───────────────────────────────────────────────────────────────
cover(["getStatus"], ["read websiteSettings:by_org[orgId]"], proof(READS, "getStatus | settings read: returns this dealership's settings row, never the rival's", "status()"));
cover(["getStatus"], ["read websiteDomains:by_org[orgId]"], proof(READS, "getStatus | domains read: returns exactly this dealership's domains", "status()"));
cover(["getStatus"], ["read websiteDomains:by_org_primary[isPrimary,orgId]"], proof(READS, "getStatus | primary domain read: returns this dealership's primary domain, never the rival's", "status()"));
cover(["getStatus"], ["read websitePublishedSections:by_settings[websiteSettingsId]"], proof(READS, "getStatus | sections read: returns this dealership's sections, never a rival section", "status()"));
cover(["getStatus"], ["read websiteLeadRouting:by_settings[websiteSettingsId]"], proof(READS, "getStatus | routing read: returns this dealership's routes, never a rival route", "status()"));

// ─── startSetup ──────────────────────────────────────────────────────────────
cover(["startSetup"], ["existing"], proof(GUARDS, "startSetup | existing: a second call returns the first setup and writes no second website"));
cover(
  ["startSetup"],
  ["read websiteSettings:by_org[orgId]", "read websitePublishedSections:by_org_settings_section[orgId,sectionKey,websiteSettingsId]", "read websiteLeadRouting:by_org_settings_form[formType,orgId,websiteSettingsId]"],
  proof(READS, "startSetup | settings, sections and routing reads: creates this dealership's setup beside the rival's and leaves the rival's untouched"),
);
excuse(["startSetup"], ["org.name"], DISPLAY);
excuse(["startSetup"], ["section.sectionKey", "route.formType"], FIXED);
excuse(["startSetup"], ["membership", "route.routeToBranchId", "branch", "branch.orgId", "read memberships:by_org_user[orgId,userId]"], NO_ROUTE);

// ─── checkSubdomain, searchDomain, purchaseDomain ────────────────────────────
const DOMAIN_GUARDS: Record<string, { invalid: string; existing: string }> = {
  checkSubdomain: {
    invalid: "checkSubdomain | validation.ok: a reserved subdomain is reported unavailable without looking at any domain",
    existing: "checkSubdomain | existing: this dealership's own subdomain is reported available",
  },
  searchDomain: {
    invalid: "searchDomain | validation.ok: an invalid domain is reported unavailable, the registrar is not asked and nothing is written",
    existing: "searchDomain | existing: a domain this dealership already holds is still searched at the registrar",
  },
  purchaseDomain: {
    invalid: "purchaseDomain | validation.ok: an invalid domain is refused, nothing is bought and nothing is written",
    existing: "purchaseDomain | existing: a domain this dealership already holds is not refused as taken",
  },
};
for (const [door, titles] of Object.entries(DOMAIN_GUARDS)) {
  cover([door], ["validation.ok"], proof(GUARDS, titles.invalid));
  cover([door], ["existing"], proof(GUARDS, titles.existing));
}
cover(["checkSubdomain"], ["read websiteDomains:by_domain[domain]"], proof(TENANCY, "checkSubdomain | ${label} | reports another dealership's subdomain as taken and changes no domain"));
cover(["searchDomain"], ["existing.orgId", "read websiteDomains:by_domain[domain]"], proof(TENANCY, "searchDomain | ${label} | refuses a domain another dealership owns without calling the registrar"));
cover(["purchaseDomain"], ["existing.orgId", "read websiteDomains:by_domain[domain]"], proof(TENANCY, "purchaseDomain | ${label} | refuses a domain another dealership owns without buying it"));
cover(["purchaseDomain"], ["search.available"], proof(LEAD_STATE, "purchaseDomain refuses a domain the registrar reports unavailable, buys nothing and writes nothing", "purchase("));
cover(["purchaseDomain"], ["read websiteSettings:by_org[orgId]", "read websiteDomains:by_org_primary[isPrimary,orgId]"], EACH_DOOR("purchaseDomain"));

// ─── saveDraft ───────────────────────────────────────────────────────────────
const DRAFT_REFUSALS = proof(TENANCY, "saveDraft | ${label} | refuses ${what} and writes nothing");
cover(["saveDraft"], ["company"], proof(GUARDS, "saveDraft | company: a finance company id that no longer exists is refused and nothing is written"));
cover(["saveDraft"], ["company.isActive"], proof(GUARDS, "saveDraft | company.isActive: an inactive finance company of this dealership is refused and nothing is written"));
cover(["saveDraft"], ["company.orgId", "existing.orgId", "membership", "route.routeToBranchId", "branch", "branch.orgId", "read websiteDomains:by_domain[domain]", "read memberships:by_org_user[orgId,userId]"], DRAFT_REFUSALS);
cover(["saveDraft"], ["existing"], proof(GUARDS, "saveDraft | existing: choosing this dealership's own subdomain again reuses its row instead of adding a second domain"));
cover(["saveDraft"], ["validation.ok"], proof(GUARDS, "saveDraft | validation.ok: a reserved subdomain and an invalid custom domain are refused and nothing is written"));
cover(["saveDraft"], ["existingPrimary.domain"], proof(GUARDS, "saveDraft | existingPrimary.domain: choosing another subdomain demotes the old primary and promotes the new one"));
// The read needs a rival primary domain that exists BEFORE any setup, so it is proven from a cell with no bootstrap and from every driver shape.
cover(
  ["saveDraft"],
  ["read websiteDomains:by_org_primary[isPrimary,orgId]"],
  proof(GUARDS, "saveDraft | existingPrimary: choosing a subdomain from a dealership with no setup never demotes the rival's primary domain"),
  EACH_DOOR("saveDraft"),
);
cover(["saveDraft"], ["settings.status"], proof(GUARDS, "saveDraft | settings.status: a disabled site returns to draft when saved and an active site stays active"));
cover(["saveDraft"], ["read websiteSettings:by_org[orgId]"], proof(READS, "saveDraft | settings read: edits this dealership's settings row, never the rival's"));
cover(
  ["saveDraft"],
  ["read websitePublishedSections:by_org_settings_section[orgId,sectionKey,websiteSettingsId]", "read websiteLeadRouting:by_org_settings_form[formType,orgId,websiteSettingsId]"],
  proof(READS, "saveDraft | sections and routing reads: patches this dealership's rows for a key the rival also holds, never the rival's"),
);
// A lost org term on the three-field indexes is not visible with consistent rows; it needs a row whose orgId disagrees with its settings link.
cover(["saveDraft"], ["read websitePublishedSections:by_org_settings_section[orgId,sectionKey,websiteSettingsId]"], proof(PROJECTION, "saveDraft | section upsert read: a section row filed under the rival but linked to this settings row is not patched"));
cover(["saveDraft"], ["read websiteLeadRouting:by_org_settings_form[formType,orgId,websiteSettingsId]"], proof(PROJECTION, "saveDraft | routing upsert read: a routing row filed under the rival but linked to this settings row is not patched"));
excuse(["saveDraft"], ["section.sectionKey", "route.formType"], INPUT);

// ─── publish, unpublish, preview ─────────────────────────────────────────────
cover(["publish"], ["primaryDomain.status"], proof(LEAD_STATE, "publish refuses a ${status} primary domain and writes nothing", "publishAs("));
cover(["publish"], ["read websiteSettings:by_org[orgId]", "read websiteDomains:by_org_primary[isPrimary,orgId]"], EACH_DOOR("publish"));
cover(["unpublish"], ["read websiteSettings:by_org[orgId]"], EACH_DOOR("unpublish"));
cover(["preview"], ["read websiteSettings:by_org[orgId]"], proof(READS, "preview | settings read: previews this dealership's website, not the rival's"));

// publish and preview run the public projection (convex/websiteProjection.ts), which the census follows (ADR 2026-12-09 b).
const PROJECTED = (suffix: string) => proof(PROJECTION, `\${door} | projection ${suffix}`, "projectionOf(");
cover([...PROJECTION_DOORS], ["read websiteDomains:by_org_primary[isPrimary,orgId]", "primaryDomain.domain", "websiteSettings.defaultSubdomain"], PROJECTED("primary domain read: the address served is this dealership's, never the rival's primary domain"));
cover([...PROJECTION_DOORS], ["read websitePublishedSections:by_settings[websiteSettingsId]"], PROJECTED("sections read: a rival's later switch for a section never changes what this dealership publishes"));
cover(
  [...PROJECTION_DOORS],
  ["read orgSettings:by_org[orgId]", "orgSettings.dealershipName", "organization.name", "orgSettings.dealershipPhone", "orgSettings.dealershipAddress"],
  PROJECTED("orgSettings read: the profile is this dealership's, not the rival's profile, whether the rival's row is older or newer"),
);
cover([...PROJECTION_DOORS], ["read branches:by_org[orgId]", "branchRow.isActive"], PROJECTED("branches read: only this dealership's active branches are published, never the rival's"));
cover([...PROJECTION_DOORS], ["read vehicles:by_org_status[orgId,status]", "vehicleRow.isDeleted"], PROJECTED("vehicles read: only this dealership's available vehicles are published, never the rival's, and a deleted one is hidden"));
cover(
  [...PROJECTION_DOORS],
  ["websiteSettings.activeFinanceCompanyId", "company", "company.isActive"],
  PROJECTED("finance company: an inactive company is not published and an active one of this dealership is"),
);
cover(
  [...PROJECTION_DOORS],
  ["enabledSections", 'enabledSections["vehicle.trim"]', 'enabledSections["vehicle.mileage"]', 'enabledSections["vehicle.transmission"]', 'enabledSections["vehicle.fuelType"]', 'enabledSections["vehicle.exteriorColor"]', 'enabledSections["vehicle.price"]', "vehicleRow.trim", "publicVehicle.imageStorageIds.length", "publicVehicle.price"],
  PROJECTED("switches: each vehicle field is published only when its switch is on, and unphotographed or unpriced vehicles hide on request"),
);
cover([...PROJECTION_DOORS], ['enabledSections["inventory.soldVehicles"]', 'enabledSections["vehicle.vinChassis"]', 'enabledSections["inventory.hideMissingPhotos"]', 'enabledSections["inventory.hideMissingPrice"]'], PROJECTED("switches: each vehicle field is published only when its switch is on, and unphotographed or unpriced vehicles hide on request"));
excuse([...PROJECTION_DOORS], ["options.resolveImageUrls"], "the projection's own default (image URLs resolved); only the marketplace passes false, and it is not a website door");
excuse([...PROJECTION_DOORS], ['enabledSections["vehicle.photos"]'], DISPLAY);
cover(["checkSubdomain"], ["existing.orgId"], proof(TENANCY, "checkSubdomain | ${label} | reports another dealership's subdomain as taken and changes no domain"));
excuse(["saveDraft"], ["validation.slug"], INPUT);
cover(["resolveDomain", "createPublicLead"], ["settings.publishedSnapshotId"], proof(READS, "resolveDomain and createPublicLead | domain.publishedSnapshotId: the domain's own snapshot is served in preference to the settings row's"));
cover(["submitPublicLead"], ["result.action"], proof(LEAD_ABUSE, "an unexpected action is refused and creates nothing"));
cover(["createPublicLead"], ["rows"], proof(READS, "createPublicLead | blocklist read: entries the rival made for this visitor's email, mail domain and phone do not block this dealership's lead"));
cover(["createPublicLead"], ["root.sections"], proof(GUARDS, "createPublicLead | sections[formSectionKey]: a form the published site switches off is refused and nothing is written"));
cover(["createPublicLead"], ["existingLeads"], proof(READS, "createPublicLead | leads read: a rival lead that points at this customer is never taken as the duplicate"));
excuse(
  [...PROJECTION_DOORS],
  [
    "websiteSettings.primaryColor", "websiteSettings.secondaryColor", "websiteSettings.logoUrl", "orgSettings.logoStorageId", "orgSettings.primaryColor",
    "websiteSettings.heroTitle", "websiteSettings.heroSubtitle", "websiteSettings.heroBadgeText", "websiteSettings.slogan",
    "branchRow.address", "branchRow.phone", "company.insuranceRate", "company.commission", "company.includesCommissionInDebt",
    "vehicleRow.imageIds", "vehicleRow.createdAt", "vehicleRow.inspectionStatus", "vehicleRow.accidentDisclosed", "vehicleRow.ownerCount", "vehicleRow.dealerGuarantee",
  ],
  DISPLAY,
);

// ─── resolveDomain ───────────────────────────────────────────────────────────
const SNAPSHOT_ORG = proof(READS, "resolveDomain and createPublicLead | snapshot.orgId linkage: a snapshot filed under another dealership is not served and nothing is written");
const SNAPSHOT_SETTINGS = proof(READS, "resolveDomain and createPublicLead | snapshot.websiteSettingsId linkage: a snapshot of another settings row is not served and nothing is written");
// snapshot.domain is reachable in production: publish, then choose a new subdomain (the second proof).
const SNAPSHOT_DOMAIN = [
  proof(READS, "resolveDomain and createPublicLead | snapshot.domain linkage: a snapshot published for another host is not served and nothing is written"),
  proof(READS, "resolveDomain and createPublicLead | snapshot.domain linkage: after publishing, choosing a new subdomain does not serve the old snapshot under the new host"),
];
cover(["resolveDomain"], ["domain", "read websiteDomains:by_domain[domain]"], proof(READS, "resolveDomain | domain: a host nobody owns serves nothing"), proof(READS, "resolveDomain | domain read: resolves each host to its own dealership's site"));
cover(["resolveDomain"], ["domain.status"], proof(LEAD_STATE, "a ${status} domain refuses the lead as not found and writes nothing"));
cover(["resolveDomain"], ["domain.orgId", "settings.orgId"], proof(READS, "resolveDomain | settings.orgId linkage: a settings row filed under another dealership is not served"));
cover(["resolveDomain"], ["settings"], proof(READS, "resolveDomain | settings: a domain whose settings row is gone serves nothing"));
cover(["resolveDomain"], ["settings.status"], proof(LEAD_STATE, "a site whose settings are ${status} refuses the lead and writes nothing"));
cover(["resolveDomain"], ["settings.enabled"], proof(LEAD_STATE, "a site switched off (enabled false) refuses the lead and writes nothing"));
cover(["resolveDomain"], ["snapshot"], proof(READS, "resolveDomain | snapshot: a site with no published snapshot serves nothing"));

// ─── createPublicLead and the pieces it shares with resolveDomain ────────────
for (const door of ["resolveDomain", "createPublicLead"]) {
  cover([door], ["domain.publishedSnapshotId"], proof(READS, "resolveDomain and createPublicLead | domain.publishedSnapshotId: the domain's own snapshot is served in preference to the settings row's"));
  cover([door], ["snapshot.orgId"], SNAPSHOT_ORG);
  cover([door], ["snapshot.websiteSettingsId", "settings._id"], SNAPSHOT_SETTINGS);
  cover([door], ["snapshot.domain", "domain.domain"], ...SNAPSHOT_DOMAIN);
}
cover(["createPublicLead"], ["domain", "read websiteDomains:by_domain[domain]"], proof(READS, "createPublicLead | domain: a host nobody owns is refused as not found and nothing is written"));
cover(["createPublicLead"], ["domain.status"], proof(LEAD_STATE, "a ${status} domain refuses the lead as not found and writes nothing"));
cover(["createPublicLead"], ["domain.orgId"], SNAPSHOT_ORG);
cover(["createPublicLead"], ["settings"], proof(READS, "createPublicLead | settings: a domain whose settings row is gone is refused and nothing is written"));
cover(["createPublicLead"], ["settings.status"], proof(LEAD_STATE, "a site whose settings are ${status} refuses the lead and writes nothing"));
cover(["createPublicLead"], ["settings.enabled"], proof(LEAD_STATE, "a site switched off (enabled false) refuses the lead and writes nothing"));
cover(["createPublicLead"], ["snapshot"], proof(LEAD_STATE, "a site that was never published refuses the lead"));
cover(["createPublicLead"], ["row.expiresAt"], proof(OLD_SUITE, "an expired entry stops blocking"));
cover(["createPublicLead"], ["row.host"], proof(LEAD_STATE, "an entry with no host blocks every host of the dealership"));
cover(["createPublicLead"], ["status.ok"], proof(LEAD_ABUSE, "websiteLeadHost limited: the lead is refused, a rate_limited event is recorded and no lead is created"));
cover(["submitPublicLead"], ["status.ok"], proof(LEAD_ABUSE, "websiteLeadFingerprint limited on the browser fingerprint: the action refuses before the mutation runs"));
cover(["createPublicLead"], ["sections[formSectionKey]"], proof(GUARDS, "createPublicLead | sections[formSectionKey]: a form the published site switches off is refused and nothing is written"));
cover(["createPublicLead"], ["vehicle"], proof(READS, "createPublicLead | vehicle: a vehicle id that no longer exists is refused and nothing is written"));
cover(["createPublicLead"], ["vehicle.orgId"], proof(LEAD_ABUSE, "a vehicle that belongs to another dealership is refused and nothing is written"));
cover(["createPublicLead"], ["vehicle.isDeleted"], proof(LEAD_ABUSE, "a deleted vehicle of this dealership is refused and nothing is written"));
cover(["createPublicLead"], ["lead.stage"], proof(LEAD_ABUSE, "a closed lead is not a duplicate"));
cover(["createPublicLead"], ["lead.isDeleted"], proof(LEAD_ABUSE, "a deleted lead is not a duplicate"));
cover(["createPublicLead"], ["lead.source"], proof(LEAD_ABUSE, "a different form is not a duplicate"));
cover(["createPublicLead"], ["lead.vehicleId"], proof(LEAD_ABUSE, "the same lead about a different vehicle is not a duplicate"));
cover(["createPublicLead"], ["lead._creationTime"], proof(LEAD_ABUSE, "the same lead exactly one window later is still suppressed"));
cover(["createPublicLead"], ["read websiteLeadBlocklist:by_org_kind_valueHash[kind,orgId,valueHash]"], proof(READS, "createPublicLead | blocklist read: entries the rival made for this visitor's email, mail domain and phone do not block this dealership's lead"));
cover(["createPublicLead"], ["read websiteLeadRouting:by_org_settings_form[formType,orgId,websiteSettingsId]"], proof(PROJECTION, "createPublicLead | routing read: a route filed under the rival but linked to this settings row is not followed"));
cover(["createPublicLead"], ["read websiteLeadRouting:by_org_settings_form[formType,orgId,websiteSettingsId]"], proof(READS,"createPublicLead | routing read: the lead follows this dealership's route for the form, not the rival's branch or task"));
cover(["createPublicLead"], ["read customers:by_org_email[email,orgId]"], proof(READS, "createPublicLead | customers read by email: the lead attaches to a customer of this dealership and the rival's customer and every row linked to it are byte-identical", "attachesToOwnCustomer("));
cover(["createPublicLead"], ["read customers:by_org_phone[orgId,phone]"], proof(READS, "createPublicLead | customers read by phone: the lead attaches to a customer of this dealership and the rival's customer and every row linked to it are byte-identical", "attachesToOwnCustomer("));
cover(["createPublicLead"], ["read customers:by_org_whatsapp[orgId,whatsapp]"], proof(READS, "createPublicLead | customers read by whatsapp: the lead attaches to a customer of this dealership and the rival's customer and every row linked to it are byte-identical", "attachesToOwnCustomer("));
cover(["createPublicLead"], ["read leads:by_org_customer[customerId,orgId]"], proof(READS, "createPublicLead | leads read: a rival lead that points at this customer is never taken as the duplicate"));
excuse(
  ["createPublicLead"],
  ["routing.createTask", "assignedUserId"],
  "decides whether a notification or a follow-up task row is created for a lead that is accepted either way; no access or lifecycle decision depends on it",
);
cover(["createPublicLead"], ["block"], proof(LEAD_STATE, "an entry with no host blocks every host of the dealership"));

// ─── a dealership whose setup is missing or incomplete ───────────────────────
cover(["getStatus"], ["settings"], proof(GUARDS, "getStatus | settings: a dealership that never started its setup gets an empty status, not the rival's"));
cover(["saveDraft"], ["settings"], proof(GUARDS, "saveDraft | settings: a dealership with no setup yet gets its own settings row and the rival's is untouched"));
cover(["saveDraft"], ["settings.defaultSubdomain", "settings.activeDomainId"], proof(GUARDS, "saveDraft | settings.defaultSubdomain: saving without choosing an address keeps the chosen address and the active domain"));
cover(["saveDraft"], ["existingPrimary"], proof(GUARDS, "saveDraft | existingPrimary: choosing a subdomain from a dealership with no setup never demotes the rival's primary domain"));
cover(["purchaseDomain"], ["existingPrimary"], proof(GUARDS, "purchaseDomain | existingPrimary: buying a domain demotes the old primary and makes the bought one primary"));
for (const door of SETUP_REQUIRED_DOORS) {
  cover([door], ["settings"], proof(GUARDS, "${door} | settings: a dealership that never started its setup is refused and nothing is written", "DRIVERS[door]"));
}
cover(["publish"], ["primaryDomain"], proof(GUARDS, "publish | primaryDomain: a setup with no website address is refused and nothing is written"));

// ─── branches on the caller's own arguments (round 4, B5) ─────────────────────
const ORG_ARG = "the caller's org id: every comparison against it is an orgGuards fact, proven by the tenancy tests";
excuse(["checkSubdomain", "searchDomain", "saveDraft", "addLeadBlocklistEntry"], ["args.orgId"], ORG_ARG);
// Each optional argument of saveDraft selects its own path; the loop runs one driver shape per path, for the owner and for every refused caller.
cover(["saveDraft"], ["args.activeFinanceCompanyId", "args.subdomainSlug", "args.purchasedDomain", "args.sections", "args.routing"], EACH_DOOR("saveDraft"));
cover(
  ["createPublicLead"],
  ["args.email", "args.phone", "args.whatsapp"],
  proof(READS, "createPublicLead | customers read by email: the lead attaches to a customer of this dealership and the rival's customer and every row linked to it are byte-identical", "attachesToOwnCustomer("),
  proof(READS, "createPublicLead | customers read by phone: the lead attaches to a customer of this dealership and the rival's customer and every row linked to it are byte-identical", "attachesToOwnCustomer("),
  proof(READS, "createPublicLead | customers read by whatsapp: the lead attaches to a customer of this dealership and the rival's customer and every row linked to it are byte-identical", "attachesToOwnCustomer("),
);
const FORM_FIELD = "optional field of the public form that is normalised, stored or used as a rate-limit key; it selects no access, tenancy or lifecycle decision";
excuse(["submitPublicLead", "createPublicLead"], ["args.clientFingerprint"], FORM_FIELD);
excuse(["createPublicLead"], ["args.clientIpHash", "args.contactKey", "args.lastName", "args.host", "args.preferredDate"], FORM_FIELD);
cover(["addLeadBlocklistEntry"], ["args.host"], proof(TENANCY, "addLeadBlocklistEntry | ${label} | refuses the host ${host} that this dealership does not own"));
excuse(["addLeadBlocklistEntry"], ["args.value", "args.kind", "args.expiresAt"], "shape of the blocklist entry itself (value, kind, expiry); the expiry boundary is follow-up SCRUM-1127");

// ─── resolveOrgIdForHost ─────────────────────────────────────────────────────
cover(["resolveOrgIdForHost"], ["domain.orgId", "read websiteDomains:by_domain[domain]"], proof(READS, "resolveOrgIdForHost | domain.orgId: names the dealership that owns each host"));

// ─── submitPublicLead (Turnstile) ────────────────────────────────────────────
cover(["submitPublicLead"], ["env.TURNSTILE_SECRET_KEY"], proof(LEAD_ABUSE, "a missing secret is refused as unavailable, Cloudflare is never called and nothing is created"));
cover(["submitPublicLead"], ["responseToken.length"], proof(LEAD_ABUSE, "an empty token is refused before Cloudflare is asked"));
cover(["submitPublicLead"], ["response.ok"], proof(LEAD_ABUSE, "a failed siteverify request (HTTP 500) is refused and creates nothing"));
cover(["submitPublicLead"], ["result.success"], proof(LEAD_ABUSE, "a rejected challenge (success false) is refused and creates nothing"));
cover(
  ["submitPublicLead"],
  ["env.AUTOFLOW_DEPLOYMENT_CLASS"],
  proof(LEAD_ABUSE, "on a marked preview with the always-pass secret the Cloudflare test action is accepted"),
  proof(LEAD_ABUSE, "on a marked preview with a real secret the Cloudflare test action is refused"),
  proof(LEAD_ABUSE, "off a marked preview the always-pass secret does not make the Cloudflare test action acceptable"),
);

// ─── blocklist doors ─────────────────────────────────────────────────────────
cover(["addLeadBlocklistEntry"], ["domain"], proof(READS, "addLeadBlocklistEntry | domain: a host that does not exist is refused and nothing is written"));
cover(
  ["addLeadBlocklistEntry"],
  ["domain.orgId", "read websiteDomains:by_domain[domain]"],
  proof(TENANCY, "addLeadBlocklistEntry | ${label} | refuses the host ${host} that this dealership does not own"),
);
cover(["addLeadBlocklistEntry"], ["row.host"], proof(READS, "addLeadBlocklistEntry | host-scoped row: an org-wide re-block of a value that has a host-scoped row blocks every host"));
cover(
  ["addLeadBlocklistEntry"],
  ["existing", "read websiteLeadBlocklist:by_org_kind_valueHash[kind,orgId,valueHash]"],
  proof(READS, "addLeadBlocklistEntry | blocklist read: a value the rival already blocks is added for this dealership as its own entry, never merged into the rival's"),
);
cover(["listLeadBlocklist"], ["read websiteLeadBlocklist:by_org[orgId]"], proof(READS, "listLeadBlocklist | blocklist read: lists this dealership's entries and none of the rival's"));
cover(["listLeadBlocklist"], ["row.expiresAt"], proof(READS, "listLeadBlocklist | row.expiresAt: an entry past its expiry is listed as expired and one in the future is not"));
excuse(["listLeadBlocklist"], ["row.host", "row.reason", "row.createdBy"], DISPLAY);

// ─── caller input on the public and blocklist doors ──────────────────────────
excuse(["submitPublicLead", "createPublicLead", "addLeadBlocklistEntry"], ["text.length"], INPUT);

/**
 * A read keyed by something other than the dealership (a host, a domain name) cannot
 * bind its result to one dealership by itself. It is allowed only when the door then
 * compares the row's orgId, and that comparison must be one of the door's branches.
 */
export const UNBOUND_READ_CHECKED_BY: Record<string, string> = {
  "checkSubdomain | read websiteDomains:by_domain[domain]": "existing.orgId",
  "searchDomain | read websiteDomains:by_domain[domain]": "existing.orgId",
  "purchaseDomain | read websiteDomains:by_domain[domain]": "existing.orgId",
  "saveDraft | read websiteDomains:by_domain[domain]": "existing.orgId",
  "resolveDomain | read websiteDomains:by_domain[domain]": "domain.orgId",
  "resolveOrgIdForHost | read websiteDomains:by_domain[domain]": "domain.orgId",
  "createPublicLead | read websiteDomains:by_domain[domain]": "domain.orgId",
  "addLeadBlocklistEntry | read websiteDomains:by_domain[domain]": "domain.orgId",
};
