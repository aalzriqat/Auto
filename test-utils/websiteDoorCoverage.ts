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
  for (const door of doors) for (const fact of facts) COVERAGE.set(`${door} | ${fact}`, proofs);
}
function excuse(doors: string[], facts: string[], reason: string): void {
  for (const door of doors) for (const fact of facts) EXEMPT.set(`${door} | ${fact}`, reason);
}

const INPUT = "caller input shape or length check on a field of the request; not stored document state";
const DISPLAY = "display or fallback value in a response; no access or lifecycle decision depends on it";
const FIXED = "a constant of the door's own default setup (not caller input), so the branch cannot differ between callers";
const NO_ROUTE = "startSetup passes only its own default routes, which carry no assignee and no branch, so this branch cannot run from this door; saveDraft carries the caller's routes and is tested with a foreign assignee and branch";
const EACH_DOOR = (door: string) => proof(READS, "reads and writes only this dealership's rows", "DRIVERS[door]");

// ─── getStatus ───────────────────────────────────────────────────────────────
cover(["getStatus"], ["read websiteSettings:by_org[orgId]"], proof(READS, "getStatus | settings read:", "status()"));
cover(["getStatus"], ["read websiteDomains:by_org[orgId]"], proof(READS, "getStatus | domains read:", "status()"));
cover(["getStatus"], ["read websiteDomains:by_org_primary[isPrimary,orgId]"], proof(READS, "getStatus | primary domain read:", "status()"));
cover(["getStatus"], ["read websitePublishedSections:by_settings[websiteSettingsId]"], proof(READS, "getStatus | sections read:", "status()"));
cover(["getStatus"], ["read websiteLeadRouting:by_settings[websiteSettingsId]"], proof(READS, "getStatus | routing read:", "status()"));

// ─── startSetup ──────────────────────────────────────────────────────────────
cover(["startSetup"], ["existing"], proof(GUARDS, "startSetup | existing:"));
cover(
  ["startSetup"],
  ["read websiteSettings:by_org[orgId]", "read websitePublishedSections:by_org_settings_section[orgId,sectionKey,websiteSettingsId]", "read websiteLeadRouting:by_org_settings_form[formType,orgId,websiteSettingsId]"],
  proof(READS, "startSetup | settings, sections and routing reads:"),
);
excuse(["startSetup"], ["org.name"], DISPLAY);
excuse(["startSetup"], ["section.sectionKey", "route.formType"], FIXED);
excuse(["startSetup"], ["membership", "route.routeToBranchId", "branch", "branch.orgId", "read memberships:by_org_user[orgId,userId]"], NO_ROUTE);

// ─── checkSubdomain, searchDomain, purchaseDomain ────────────────────────────
for (const door of ["checkSubdomain", "searchDomain", "purchaseDomain"]) {
  cover([door], ["validation.ok"], proof(GUARDS, `${door} | validation.ok:`));
  cover([door], ["existing"], proof(GUARDS, `${door} | existing:`));
}
cover(["checkSubdomain"], ["read websiteDomains:by_domain[domain]"], proof(TENANCY, "checkSubdomain | ${label} | reports another dealership's subdomain as taken"));
cover(["searchDomain"], ["existing.orgId", "read websiteDomains:by_domain[domain]"], proof(TENANCY, "searchDomain | ${label} | refuses a domain another dealership owns"));
cover(["purchaseDomain"], ["existing.orgId", "read websiteDomains:by_domain[domain]"], proof(TENANCY, "purchaseDomain | ${label} | refuses a domain another dealership owns"));
cover(["purchaseDomain"], ["search.available"], proof(LEAD_STATE, "purchaseDomain refuses a domain the registrar reports unavailable", "purchase("));
cover(["purchaseDomain"], ["read websiteSettings:by_org[orgId]", "read websiteDomains:by_org_primary[isPrimary,orgId]"], EACH_DOOR("purchaseDomain"));

// ─── saveDraft ───────────────────────────────────────────────────────────────
const DRAFT_REFUSALS = proof(TENANCY, "saveDraft | ${label} | refuses ${what} and writes nothing");
cover(["saveDraft"], ["company"], proof(GUARDS, "saveDraft | company:"));
cover(["saveDraft"], ["company.isActive"], proof(GUARDS, "saveDraft | company.isActive:"));
cover(["saveDraft"], ["company.orgId", "existing.orgId", "membership", "route.routeToBranchId", "branch", "branch.orgId", "read websiteDomains:by_domain[domain]", "read memberships:by_org_user[orgId,userId]"], DRAFT_REFUSALS);
cover(["saveDraft"], ["existing"], proof(GUARDS, "saveDraft | existing:"));
cover(["saveDraft"], ["validation.ok"], proof(GUARDS, "saveDraft | validation.ok:"));
cover(["saveDraft"], ["existingPrimary.domain", "read websiteDomains:by_org_primary[isPrimary,orgId]"], proof(GUARDS, "saveDraft | existingPrimary.domain:"));
cover(["saveDraft"], ["settings.status"], proof(GUARDS, "saveDraft | settings.status:"));
cover(["saveDraft"], ["read websiteSettings:by_org[orgId]"], proof(READS, "saveDraft | settings read:"));
cover(
  ["saveDraft"],
  ["read websitePublishedSections:by_org_settings_section[orgId,sectionKey,websiteSettingsId]", "read websiteLeadRouting:by_org_settings_form[formType,orgId,websiteSettingsId]"],
  proof(READS, "saveDraft | sections and routing reads:"),
);
excuse(["saveDraft"], ["section.sectionKey", "route.formType"], INPUT);

// ─── publish, unpublish, preview ─────────────────────────────────────────────
cover(["publish"], ["primaryDomain.status"], proof(LEAD_STATE, "publish refuses a ${status} primary domain", "publishAs("));
cover(["publish"], ["read websiteSettings:by_org[orgId]", "read websiteDomains:by_org_primary[isPrimary,orgId]"], EACH_DOOR("publish"));
cover(["unpublish"], ["read websiteSettings:by_org[orgId]"], EACH_DOOR("unpublish"));
cover(["preview"], ["read websiteSettings:by_org[orgId]"], proof(READS, "preview | settings read:"));

// ─── resolveDomain ───────────────────────────────────────────────────────────
const SNAPSHOT_LINKS = (what: string) => proof(READS, `resolveDomain and createPublicLead | ${what} linkage:`);
cover(["resolveDomain"], ["domain", "read websiteDomains:by_domain[domain]"], proof(READS, "resolveDomain | domain: a host nobody owns"), proof(READS, "resolveDomain | domain read:"));
cover(["resolveDomain"], ["domain.status"], proof(LEAD_STATE, "a ${status} domain refuses the lead as not found"));
cover(["resolveDomain"], ["domain.orgId", "settings.orgId"], proof(READS, "resolveDomain | settings.orgId linkage:"));
cover(["resolveDomain"], ["settings"], proof(READS, "resolveDomain | settings: a domain whose settings row is gone"));
cover(["resolveDomain"], ["settings.status"], proof(LEAD_STATE, "a site whose settings are ${status} refuses the lead and writes nothing"));
cover(["resolveDomain"], ["settings.enabled"], proof(LEAD_STATE, "a site switched off (enabled false) refuses the lead and writes nothing"));
cover(["resolveDomain"], ["snapshot"], proof(READS, "resolveDomain | snapshot: a site with no published snapshot"));

// ─── createPublicLead and the pieces it shares with resolveDomain ────────────
for (const door of ["resolveDomain", "createPublicLead"]) {
  cover([door], ["domain.publishedSnapshotId"], proof(READS, "resolveDomain and createPublicLead | domain.publishedSnapshotId:"));
  cover([door], ["snapshot.orgId"], SNAPSHOT_LINKS("snapshot.orgId"));
  cover([door], ["snapshot.websiteSettingsId", "settings._id"], SNAPSHOT_LINKS("snapshot.websiteSettingsId"));
  cover([door], ["snapshot.domain", "domain.domain"], SNAPSHOT_LINKS("snapshot.domain"));
}
cover(["createPublicLead"], ["domain", "read websiteDomains:by_domain[domain]"], proof(READS, "createPublicLead | domain: a host nobody owns"));
cover(["createPublicLead"], ["domain.status"], proof(LEAD_STATE, "a ${status} domain refuses the lead as not found"));
cover(["createPublicLead"], ["domain.orgId"], SNAPSHOT_LINKS("snapshot.orgId"));
cover(["createPublicLead"], ["settings"], proof(READS, "createPublicLead | settings: a domain whose settings row is gone"));
cover(["createPublicLead"], ["settings.status"], proof(LEAD_STATE, "a site whose settings are ${status} refuses the lead and writes nothing"));
cover(["createPublicLead"], ["settings.enabled"], proof(LEAD_STATE, "a site switched off (enabled false) refuses the lead and writes nothing"));
cover(["createPublicLead"], ["snapshot"], proof(LEAD_STATE, "a site that was never published refuses the lead"));
cover(["createPublicLead"], ["row.expiresAt"], proof(OLD_SUITE, "an expired entry stops blocking"));
cover(["createPublicLead"], ["row.host"], proof(LEAD_STATE, "an entry with no host blocks every host of the dealership"));
cover(["createPublicLead"], ["status.ok"], proof(LEAD_ABUSE, "websiteLeadHost limited: the lead is refused"));
cover(["submitPublicLead"], ["status.ok"], proof(LEAD_ABUSE, "websiteLeadFingerprint limited on the browser fingerprint: the action refuses before the mutation runs"));
cover(["createPublicLead"], ["sections[formSectionKey]"], proof(GUARDS, "createPublicLead | sections[formSectionKey]: a form the published site switches off"));
cover(["createPublicLead"], ["vehicle"], proof(READS, "createPublicLead | vehicle: a vehicle id that no longer exists"));
cover(["createPublicLead"], ["vehicle.orgId"], proof(LEAD_ABUSE, "a vehicle that belongs to another dealership is refused"));
cover(["createPublicLead"], ["vehicle.isDeleted"], proof(LEAD_ABUSE, "a deleted vehicle of this dealership is refused"));
cover(["createPublicLead"], ["lead.stage"], proof(LEAD_ABUSE, "a closed lead is not a duplicate"));
cover(["createPublicLead"], ["lead.isDeleted"], proof(LEAD_ABUSE, "a deleted lead is not a duplicate"));
cover(["createPublicLead"], ["lead.source"], proof(LEAD_ABUSE, "a different form is not a duplicate"));
cover(["createPublicLead"], ["lead.vehicleId"], proof(LEAD_ABUSE, "the same lead about a different vehicle is not a duplicate"));
cover(["createPublicLead"], ["lead._creationTime"], proof(LEAD_ABUSE, "the same lead exactly one window later is still suppressed"));
cover(["createPublicLead"], ["read websiteLeadBlocklist:by_org_kind_valueHash[kind,orgId,valueHash]"], proof(READS, "createPublicLead | blocklist read:"));
cover(["createPublicLead"], ["read websiteLeadRouting:by_org_settings_form[formType,orgId,websiteSettingsId]"], proof(READS, "createPublicLead | routing read:"));
cover(["createPublicLead"], ["read customers:by_org_email[email,orgId]"], proof(READS, "createPublicLead | customers read by email:", "attachesToOwnCustomer("));
cover(["createPublicLead"], ["read customers:by_org_phone[orgId,phone]"], proof(READS, "createPublicLead | customers read by phone:", "attachesToOwnCustomer("));
cover(["createPublicLead"], ["read customers:by_org_whatsapp[orgId,whatsapp]"], proof(READS, "createPublicLead | customers read by whatsapp:", "attachesToOwnCustomer("));
cover(["createPublicLead"], ["read leads:by_org_customer[customerId,orgId]"], proof(READS, "createPublicLead | leads read:"));
excuse(
  ["createPublicLead"],
  ["routing.createTask"],
  "decides whether a follow-up task row is created for a lead that is accepted either way; no access or lifecycle decision depends on it",
);

// ─── resolveOrgIdForHost ─────────────────────────────────────────────────────
cover(["resolveOrgIdForHost"], ["domain.orgId", "read websiteDomains:by_domain[domain]"], proof(READS, "resolveOrgIdForHost | domain.orgId:"));

// ─── submitPublicLead (Turnstile) ────────────────────────────────────────────
cover(["submitPublicLead"], ["env.TURNSTILE_SECRET_KEY"], proof(LEAD_ABUSE, "a missing secret is refused as unavailable"));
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
cover(["addLeadBlocklistEntry"], ["domain"], proof(READS, "addLeadBlocklistEntry | domain: a host that does not exist"));
cover(
  ["addLeadBlocklistEntry"],
  ["domain.orgId", "read websiteDomains:by_domain[domain]"],
  proof(TENANCY, "addLeadBlocklistEntry | ${label} | refuses the host ${host} that this dealership does not own"),
);
cover(["addLeadBlocklistEntry"], ["row.host"], proof(READS, "addLeadBlocklistEntry | host-scoped row:"));
cover(
  ["addLeadBlocklistEntry"],
  ["existing", "read websiteLeadBlocklist:by_org_kind_valueHash[kind,orgId,valueHash]"],
  proof(READS, "addLeadBlocklistEntry | blocklist read:"),
);
cover(["listLeadBlocklist"], ["read websiteLeadBlocklist:by_org[orgId]"], proof(READS, "listLeadBlocklist | blocklist read:"));
cover(["listLeadBlocklist"], ["row.expiresAt"], proof(READS, "listLeadBlocklist | row.expiresAt:"));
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
