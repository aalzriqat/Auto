import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import { domainRegistrarService } from "./domainRegistrar";
import { PERMISSIONS, SYSTEM_OWNER_ROLE_NAME } from "./utils/permissions";
import {
  changedTables,
  refusalOf,
  seedWebsiteCell,
  snapshotEverything,
  type CallerSpec,
  type DoorCell,
} from "../test-utils/websiteDoorFixture";

/**
 * SCRUM-1126: tenancy by reference. A caller who is a fully authorised member of
 * their own dealership still must not reach another dealership through an id,
 * a domain or a host they name. Each door that accepts such a reference is tried
 * with the rival dealership's row (refused, nothing written) and with the caller's
 * own row (accepted), so a refusal cannot be an accident of a bad input.
 */

vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

const MODULES = import.meta.glob("./**/*.*s");
const ORIGINAL_REGISTRAR_MODE = process.env.DOMAIN_REGISTRAR_MODE;
const registrarSpies = {
  searchDomain: vi.spyOn(domainRegistrarService, "searchDomain"),
  purchaseDomain: vi.spyOn(domainRegistrarService, "purchaseDomain"),
  configureDns: vi.spyOn(domainRegistrarService, "configureDns"),
};
const fetchMock = vi.fn(async () => {
  throw new Error("The website door tests must never reach the network.");
});

beforeEach(() => {
  process.env.DOMAIN_REGISTRAR_MODE = "mock";
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockClear();
  for (const spy of Object.values(registrarSpies)) spy.mockClear();
});

afterEach(() => {
  expect(fetchMock).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  if (ORIGINAL_REGISTRAR_MODE === undefined) delete process.env.DOMAIN_REGISTRAR_MODE;
  else process.env.DOMAIN_REGISTRAR_MODE = ORIGINAL_REGISTRAR_MODE;
});

const ALL_PERMISSIONS_LIST = Object.values(PERMISSIONS) as string[];
const CALLERS: Array<{ label: string; caller: CallerSpec }> = [
  {
    label: "the owner",
    caller: { kind: "role", label: "owner", name: SYSTEM_OWNER_ROLE_NAME, permissions: ALL_PERMISSIONS_LIST, owner: true },
  },
  {
    label: "a custom role holding only the one permission the door needs",
    caller: { kind: "role", label: "narrow", name: "CUSTOM", permissions: [], owner: false },
  },
];

function narrow(caller: CallerSpec, permission: string): CallerSpec {
  return caller.kind === "role" && !caller.owner ? { ...caller, permissions: [permission] } : caller;
}

async function refusedWithNothingWritten(
  cell: DoorCell,
  call: () => Promise<unknown>,
  message: string,
  options: { registrarUntouched?: boolean } = {},
) {
  const before = await snapshotEverything(cell.t);
  const refusal = await refusalOf(call());
  expect(refusal?.message).toBe(message);
  expect(changedTables(before, await snapshotEverything(cell.t)), "a refused call wrote").toEqual([]);
  if (options.registrarUntouched !== false) {
    for (const spy of Object.values(registrarSpies)) expect(spy, "the paid registrar was reached").not.toHaveBeenCalled();
  }
}

describe("website doors: another dealership's rows", () => {
  for (const { label, caller: base } of CALLERS) {
    test(`removeLeadBlocklistEntry | ${label} | refuses another dealership's entry id and leaves it in place`, async () => {
      const cell = await seedWebsiteCell(MODULES, { caller: narrow(base, PERMISSIONS.WEBSITE_LEADS_MANAGE) });
      await refusedWithNothingWritten(
        cell,
        () => cell.as.mutation(api.websites.removeLeadBlocklistEntry, { orgId: cell.orgId, entryId: cell.foreignEntryId }),
        "Blocklist entry not found in this organization.",
      );
      expect(await cell.t.run((ctx) => ctx.db.get(cell.foreignEntryId))).not.toBeNull();
    });

    test(`removeLeadBlocklistEntry | ${label} | removes the caller's own entry`, async () => {
      const cell = await seedWebsiteCell(MODULES, { caller: narrow(base, PERMISSIONS.WEBSITE_LEADS_MANAGE) });
      await cell.as.mutation(api.websites.removeLeadBlocklistEntry, { orgId: cell.orgId, entryId: cell.entryId });
      expect(await cell.t.run((ctx) => ctx.db.get(cell.entryId))).toBeNull();
      expect(await cell.t.run((ctx) => ctx.db.get(cell.foreignEntryId))).not.toBeNull();
    });

    for (const host of ["rivalmotors.autoflowdealer.com", "rivalmotors.com", "nobody.autoflowdealer.com"]) {
      test(`addLeadBlocklistEntry | ${label} | refuses the host ${host} that this dealership does not own`, async () => {
        const cell = await seedWebsiteCell(MODULES, { caller: narrow(base, PERMISSIONS.WEBSITE_LEADS_MANAGE) });
        await refusedWithNothingWritten(
          cell,
          () => cell.as.mutation(api.websites.addLeadBlocklistEntry, { orgId: cell.orgId, kind: "email", value: "x@example.com", host }),
          "That website address does not belong to this organization.",
        );
      });
    }

    test(`addLeadBlocklistEntry | ${label} | accepts the host this dealership owns`, async () => {
      const cell = await seedWebsiteCell(MODULES, { caller: narrow(base, PERMISSIONS.WEBSITE_LEADS_MANAGE) });
      const id = await cell.as.mutation(api.websites.addLeadBlocklistEntry, {
        orgId: cell.orgId,
        kind: "email",
        value: "x@example.com",
        host: "premiumcars.autoflowdealer.com",
      });
      expect((await cell.t.run((ctx) => ctx.db.get(id)))?.orgId).toBe(cell.orgId);
    });

    test(`searchDomain | ${label} | refuses a domain another dealership owns without calling the registrar`, async () => {
      const cell = await seedWebsiteCell(MODULES, { caller: narrow(base, PERMISSIONS.WEBSITE_DOMAIN_MANAGE) });
      const before = await snapshotEverything(cell.t);
      const result = await cell.as.mutation(api.websites.searchDomain, { orgId: cell.orgId, domain: "rivalmotors.com" });
      expect(result).toMatchObject({ available: false, error: "This domain is already assigned to another dealership." });
      expect(changedTables(before, await snapshotEverything(cell.t))).toEqual([]);
      expect(registrarSpies.searchDomain).not.toHaveBeenCalled();
    });

    test(`purchaseDomain | ${label} | refuses a domain another dealership owns without buying it`, async () => {
      const cell = await seedWebsiteCell(MODULES, { caller: narrow(base, PERMISSIONS.WEBSITE_DOMAIN_MANAGE) });
      await refusedWithNothingWritten(
        cell,
        () => cell.as.mutation(api.websites.purchaseDomain, { orgId: cell.orgId, domain: "rivalmotors.com" }),
        "This domain is already assigned to another dealership.",
      );
    });

    test(`checkSubdomain | ${label} | reports another dealership's subdomain as taken and changes no domain`, async () => {
      const cell = await seedWebsiteCell(MODULES, { caller: narrow(base, PERMISSIONS.WEBSITE_DOMAIN_MANAGE) });
      const before = await snapshotEverything(cell.t);
      const result = await cell.as.mutation(api.websites.checkSubdomain, { orgId: cell.orgId, slug: "rivalmotors" });
      expect(result).toMatchObject({ available: false, error: "This AutoFlow subdomain is already taken." });
      const after = await snapshotEverything(cell.t);
      expect(changedTables(before, after)).toEqual(["adminAuditLog"]);
    });

    const draftRefusals: Array<[string, (cell: DoorCell) => Record<string, unknown>, string]> = [
      ["another dealership's finance company", (c) => ({ activeFinanceCompanyId: c.foreignFinanceCompanyId }), "Finance company not found."],
      ["a subdomain another dealership owns", () => ({ subdomainSlug: "rivalmotors" }), "This domain is already assigned to another dealership."],
      ["a custom domain another dealership owns", () => ({ purchasedDomain: "rivalmotors.com" }), "This domain is already assigned to another dealership."],
      [
        "a lead route to another dealership's branch",
        (c) => ({ routing: [{ formType: "contact", routeToBranchId: c.foreignBranchId, createTask: false, notifyByEmail: true, notifyByWhatsApp: false }] }),
        "Selected branch was not found.",
      ],
      [
        "a lead route to a user who is not a member of this dealership",
        (c) => ({ routing: [{ formType: "contact", routeToUserId: c.rivalOwnerId, createTask: false, notifyByEmail: true, notifyByWhatsApp: false }] }),
        "Selected assignee is not a member of this dealership.",
      ],
    ];
    for (const [what, input, message] of draftRefusals) {
      test(`saveDraft | ${label} | refuses ${what} and writes nothing`, async () => {
        const cell = await seedWebsiteCell(MODULES, { caller: narrow(base, PERMISSIONS.WEBSITE_MANAGE) });
        await refusedWithNothingWritten(
          cell,
          () => cell.as.mutation(api.websites.saveDraft, { orgId: cell.orgId, ...input(cell) } as never),
          message,
        );
      });
    }

    test(`saveDraft | ${label} | accepts this dealership's own finance company, branch and member`, async () => {
      const cell = await seedWebsiteCell(MODULES, { caller: narrow(base, PERMISSIONS.WEBSITE_MANAGE) });
      const own = await cell.t.run(async (ctx) => ({
        companyId: await ctx.db.insert("financeCompanies", {
          orgId: cell.orgId,
          name: "Own Finance",
          profitRate: 5,
          maxTermMonths: 60,
          gracePeriodMonths: 0,
          isActive: true,
        }),
        branchId: await ctx.db.insert("branches", { orgId: cell.orgId, name: "Own branch", isActive: true }),
      }));
      await cell.as.mutation(api.websites.saveDraft, {
        orgId: cell.orgId,
        activeFinanceCompanyId: own.companyId,
        routing: [
          { formType: "contact", routeToBranchId: own.branchId, routeToUserId: cell.actorUserId ?? undefined, createTask: false, notifyByEmail: true, notifyByWhatsApp: false },
        ],
      });
      const settings = await cell.t.run((ctx) =>
        ctx.db.query("websiteSettings").withIndex("by_org", (q) => q.eq("orgId", cell.orgId)).unique(),
      );
      expect(settings?.activeFinanceCompanyId).toBe(own.companyId);
    });
  }
});

describe("website doors: what a read returns", () => {
  test("getStatus returns only this dealership's domains, sections and routing", async () => {
    const cell = await seedWebsiteCell(MODULES, {
      caller: { kind: "role", label: "viewer", name: "CUSTOM", permissions: [PERMISSIONS.WEBSITE_VIEW], owner: false },
    });
    const status = await cell.as.query(api.websites.getStatus, { orgId: cell.orgId });
    expect(status.domains.length).toBeGreaterThan(0);
    expect(status.domains.every((domain) => domain.orgId === cell.orgId)).toBe(true);
    expect(JSON.stringify(status)).not.toContain("rivalmotors");
  });

  test("listLeadBlocklist returns this dealership's entry and never another dealership's", async () => {
    const cell = await seedWebsiteCell(MODULES, {
      caller: { kind: "role", label: "leads", name: "CUSTOM", permissions: [PERMISSIONS.WEBSITE_LEADS_MANAGE], owner: false },
    });
    const rows = await cell.as.query(api.websites.listLeadBlocklist, { orgId: cell.orgId });
    expect(rows.map((row) => row._id)).toEqual([cell.entryId]);
    expect(JSON.stringify(rows)).not.toContain(cell.foreignEntryId);
  });
});
