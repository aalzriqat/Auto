/**
 * SCRUM-1126: one driver per permission-checked website door: the call a fully
 * authorised caller makes with valid input. The permission cross product and the
 * tenancy read tests both run the same drivers, so a door added to the table needs
 * exactly one driver to enter every cross product.
 */
import { api } from "../convex/_generated/api";
import type { DoorCell } from "./websiteDoorFixture";

export type Driver = { bootstrap?: boolean; run: (cell: DoorCell) => Promise<unknown> };

export const DRIVERS: Record<string, Driver> = {
  getStatus: { run: (c) => c.as.query(api.websites.getStatus, { orgId: c.orgId }) },
  startSetup: { bootstrap: false, run: (c) => c.as.mutation(api.websites.startSetup, { orgId: c.orgId }) },
  checkSubdomain: {
    run: (c) => c.as.mutation(api.websites.checkSubdomain, { orgId: c.orgId, slug: "freshdealer" }),
  },
  searchDomain: {
    run: (c) => c.as.mutation(api.websites.searchDomain, { orgId: c.orgId, domain: "freshdealer.com" }),
  },
  saveDraft: { run: (c) => c.as.mutation(api.websites.saveDraft, { orgId: c.orgId, heroTitle: "New hero" }) },
  purchaseDomain: {
    run: (c) => c.as.mutation(api.websites.purchaseDomain, { orgId: c.orgId, domain: "freshdealer.com" }),
  },
  publish: { run: (c) => c.as.mutation(api.websites.publish, { orgId: c.orgId }) },
  unpublish: { run: (c) => c.as.mutation(api.websites.unpublish, { orgId: c.orgId }) },
  preview: { run: (c) => c.as.query(api.websites.preview, { orgId: c.orgId }) },
  addLeadBlocklistEntry: {
    run: (c) =>
      c.as.mutation(api.websites.addLeadBlocklistEntry, { orgId: c.orgId, kind: "email", value: "spam@example.com" }),
  },
  removeLeadBlocklistEntry: {
    run: (c) => c.as.mutation(api.websites.removeLeadBlocklistEntry, { orgId: c.orgId, entryId: c.entryId }),
  },
  listLeadBlocklist: { run: (c) => c.as.query(api.websites.listLeadBlocklist, { orgId: c.orgId }) },
};
