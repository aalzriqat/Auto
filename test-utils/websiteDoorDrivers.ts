/**
 * SCRUM-1126: one driver per permission-checked website door: the call a fully
 * authorised caller makes with valid input. The permission cross product and the
 * tenancy read tests both run the same drivers, so a door added to the table needs
 * exactly one driver to enter every cross product.
 */
import { api } from "../convex/_generated/api";
import { HOST, type DoorCell } from "./websiteDoorFixture";

export type Driver = {
  bootstrap?: boolean;
  run: (cell: DoorCell) => Promise<unknown>;
  /**
   * Further calls with a different argument SHAPE: one with every optional argument filled, and a minimal
   * one for each optional argument that selects a different code path. A path that runs before the
   * permission check is reached only by its own shape (SCRUM-1126 round 4, F1), so the refusal and the
   * rival-untouched cross products run every shape, not only `run`.
   */
  variants?: Record<string, (cell: DoorCell) => Promise<unknown>>;
};

/** `run` and every variant of a door, named. */
export function driverRuns(driver: Driver): Array<[string, (cell: DoorCell) => Promise<unknown>]> {
  return [["default", driver.run], ...Object.entries(driver.variants ?? {})];
}

const saveDraftWith = (c: DoorCell, extra: Record<string, unknown>) =>
  c.as.mutation(api.websites.saveDraft, { orgId: c.orgId, ...extra });
const SECTIONS = [{ sectionKey: "forms.contact", enabled: true }];
const ROUTING = [{ formType: "contact", createTask: false, notifyByEmail: true, notifyByWhatsApp: false }];

export const DRIVERS: Record<string, Driver> = {
  getStatus: { run: (c) => c.as.query(api.websites.getStatus, { orgId: c.orgId }) },
  startSetup: { bootstrap: false, run: (c) => c.as.mutation(api.websites.startSetup, { orgId: c.orgId }) },
  checkSubdomain: {
    run: (c) => c.as.mutation(api.websites.checkSubdomain, { orgId: c.orgId, slug: "freshdealer" }),
  },
  searchDomain: {
    run: (c) => c.as.mutation(api.websites.searchDomain, { orgId: c.orgId, domain: "freshdealer.com" }),
  },
  saveDraft: {
    run: (c) => saveDraftWith(c, { heroTitle: "New hero" }),
    variants: {
      "sections only": (c) => saveDraftWith(c, { sections: SECTIONS }),
      "routing only": (c) => saveDraftWith(c, { routing: ROUTING }),
      "subdomain only": (c) => saveDraftWith(c, { subdomainSlug: "freshdealer" }),
      "purchased domain only": (c) => saveDraftWith(c, { purchasedDomain: "freshdealer.com" }),
      "finance company cleared only": (c) => saveDraftWith(c, { activeFinanceCompanyId: null }),
      "theme and languages only": (c) =>
        saveDraftWith(c, { primaryColor: "#112233", themeConfig: { a: 1 }, defaultLanguage: "ar", supportedLanguages: ["ar"] }),
      "no optional argument": (c) => saveDraftWith(c, {}),
      "every optional argument filled": (c) =>
        saveDraftWith(c, {
          subdomainSlug: "freshdealer",
          purchasedDomain: "freshdealer.com",
          templateId: "modern-showroom",
          defaultLanguage: "ar",
          supportedLanguages: ["en", "ar"],
          primaryColor: "#112233",
          secondaryColor: "#445566",
          logoUrl: "https://example.com/logo.png",
          heroTitle: "Filled hero",
          heroSubtitle: "Filled subtitle",
          heroBadgeText: "Filled badge",
          slogan: "Filled slogan",
          activeFinanceCompanyId: null,
          themeConfig: { a: 1 },
          sections: SECTIONS,
          routing: ROUTING,
        }),
    },
  },
  purchaseDomain: {
    run: (c) => c.as.mutation(api.websites.purchaseDomain, { orgId: c.orgId, domain: "freshdealer.com" }),
  },
  publish: { run: (c) => c.as.mutation(api.websites.publish, { orgId: c.orgId }) },
  unpublish: { run: (c) => c.as.mutation(api.websites.unpublish, { orgId: c.orgId }) },
  preview: { run: (c) => c.as.query(api.websites.preview, { orgId: c.orgId }) },
  addLeadBlocklistEntry: {
    run: (c) =>
      c.as.mutation(api.websites.addLeadBlocklistEntry, { orgId: c.orgId, kind: "email", value: "spam@example.com" }),
    // One shape per optional argument: a path taken only when `reason`, `host` or `expiresAt` is supplied must
    // still sit behind the permission check and the plan gate (SCRUM-1126 round 5, Seat 2 B2).
    variants: {
      "with a reason only": (c) =>
        c.as.mutation(api.websites.addLeadBlocklistEntry, { orgId: c.orgId, kind: "email", value: "spam@example.com", reason: "abuse" }),
      "with a host only": (c) =>
        c.as.mutation(api.websites.addLeadBlocklistEntry, { orgId: c.orgId, kind: "email", value: "spam@example.com", host: HOST }),
      "with an expiry only": (c) =>
        c.as.mutation(api.websites.addLeadBlocklistEntry, { orgId: c.orgId, kind: "email", value: "spam@example.com", expiresAt: Date.now() + 86_400_000 }),
      "every optional argument filled": (c) =>
        c.as.mutation(api.websites.addLeadBlocklistEntry, {
          orgId: c.orgId,
          kind: "email",
          value: "spam@example.com",
          reason: "abuse",
          host: HOST,
          expiresAt: Date.now() + 86_400_000,
        }),
    },
  },
  removeLeadBlocklistEntry: {
    run: (c) => c.as.mutation(api.websites.removeLeadBlocklistEntry, { orgId: c.orgId, entryId: c.entryId }),
  },
  listLeadBlocklist: { run: (c) => c.as.query(api.websites.listLeadBlocklist, { orgId: c.orgId }) },
};
