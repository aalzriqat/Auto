import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import { domainRegistrarService } from "./domainRegistrar";
import { DEFAULT_ROLE_TEMPLATES, PERMISSIONS, SYSTEM_OWNER_ROLE_NAME } from "./utils/permissions";
import { PLANS } from "./utils/subscriptionFeatures";
import { DRIVERS, driverRuns, type Driver } from "../test-utils/websiteDoorDrivers";
import { WEBSITE_DOOR_TABLE } from "../test-utils/websiteDoorTable";
import {
  changedTables,
  expectRefusedNothingWritten,
  refusalOf,
  seedWebsiteCell,
  snapshotEverything,
  type CallerSpec,
  type DoorCell,
  type PlanSpec,
} from "../test-utils/websiteDoorFixture";

/**
 * SCRUM-1126: the permission cross product for the dealer-website doors.
 *
 * Doors come from the door table (test-utils/websiteDoorTable.ts, kept equal to
 * convex/websites.ts by the census). Roles come from DEFAULT_ROLE_TEMPLATES and from
 * the website.* values of PERMISSIONS. Every cell either succeeds or throws the real
 * refusal; a refused cell is also proven to have written nothing to any table, the
 * audit log and the scheduler included.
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

const GATED_DOORS = WEBSITE_DOOR_TABLE.filter((door) => door.permissions.length > 0);

test("every permission-checked door in the table has a driver, and no driver is orphaned", () => {
  expect(GATED_DOORS.map((door) => door.door).sort()).toEqual(Object.keys(DRIVERS).sort());
  const knownRegistrarMethods = Object.keys(registrarSpies);
  const unspied = WEBSITE_DOOR_TABLE.flatMap((door) => door.registrar).filter((m) => !knownRegistrarMethods.includes(m));
  expect(unspied).toEqual([]);
});

function requiredBy(door: (typeof GATED_DOORS)[number]): string[] {
  return door.permissions.flat();
}

function driverFor(door: string): Driver {
  return DRIVERS[door];
}

type Cell = { caller: CallerSpec; plan?: PlanSpec };

/** Names a cell in every failure message: door, caller and plan. */
function cellLabel(door: (typeof GATED_DOORS)[number], options: Cell): string {
  const caller = options.caller.kind === "role" ? options.caller.label : options.caller.kind;
  const plan = options.plan ? (options.plan.kind === "plan" ? options.plan.plan : options.plan.kind) : "default plan";
  return `${door.door} | ${caller} | ${plan}`;
}

async function runRefused(
  door: (typeof GATED_DOORS)[number],
  options: Cell,
  expected: { code?: string; message: string },
  setup: "driver" | "none" = "driver",
) {
  // Every argument shape of the door is refused alike: a path that runs before the permission check is reached by its own shape only.
  for (const [shape, run] of driverRuns(driverFor(door.door))) {
    const cell = await seedWebsiteCell(MODULES, { ...options, bootstrap: setup === "none" ? false : driverFor(door.door).bootstrap });
    await expectRefusedNothingWritten(cell, () => run(cell), `${cellLabel(door, options)} | ${shape}`, expected, registrarSpies);
  }
}

async function runAllowed(door: (typeof GATED_DOORS)[number], options: Cell) {
  const label = cellLabel(door, options);
  const cell = await seedWebsiteCell(MODULES, { ...options, bootstrap: driverFor(door.door).bootstrap });
  const before = await snapshotEverything(cell.t);
  const refusal = await refusalOf(driverFor(door.door).run(cell));
  expect(refusal, `${label}: was refused`).toBeNull();
  const after = await snapshotEverything(cell.t);
  if (door.kind === "mutation") {
    // The body really ran: it wrote an audit row attributed to this caller, in this org.
    const audits = after.tables.adminAuditLog.filter(
      (row) => !before.tables.adminAuditLog.some((old) => (old as { _id: string })._id === (row as { _id: string })._id),
    ) as Array<{ actorUserId?: string; orgId?: string }>;
    expect(audits.length, `${label}: wrote no audit row`).toBeGreaterThan(0);
    expect(audits.every((row) => row.actorUserId === cell.actorUserId && row.orgId === cell.orgId), `${label}: audit row attributed to the wrong caller or org`).toBe(true);
  } else {
    expect(changedTables(before, after), `${label}: a query wrote to these tables`).toEqual([]);
  }
  for (const method of door.registrar) {
    expect(registrarSpies[method as keyof typeof registrarSpies], `${label}: ${method} was not called`).toHaveBeenCalled();
  }
}

// ─── Roles ───────────────────────────────────────────────────────────────────

type RoleAxis = Extract<CallerSpec, { kind: "role" }>;

const WEBSITE_PERMISSIONS = Object.values(PERMISSIONS).filter((permission) => permission.startsWith("website."));

const ROLE_AXIS: RoleAxis[] = [
  ...DEFAULT_ROLE_TEMPLATES.map((template) => ({
    kind: "role" as const,
    label: `${template.name} template`,
    name: template.name,
    permissions: [...template.permissions] as string[],
    owner: template.name === SYSTEM_OWNER_ROLE_NAME,
  })),
  { kind: "role", label: "custom role with no permission", name: "CUSTOM", permissions: [], owner: false },
  { kind: "role", label: "custom role with every website permission", name: "CUSTOM", permissions: WEBSITE_PERMISSIONS, owner: false },
  ...WEBSITE_PERMISSIONS.map((permission) => ({
    kind: "role" as const,
    label: `custom role with only ${permission}`,
    name: "CUSTOM",
    permissions: [permission],
    owner: false,
  })),
  ...WEBSITE_PERMISSIONS.map((permission) => ({
    kind: "role" as const,
    label: `custom role with every website permission except ${permission}`,
    name: "CUSTOM",
    permissions: WEBSITE_PERMISSIONS.filter((other) => other !== permission),
    owner: false,
  })),
];

test("the role axis covers every default role template and every website permission", () => {
  // The exact set, so an emptied or renamed template list cannot leave a vacuous axis whose length formula still holds.
  expect(DEFAULT_ROLE_TEMPLATES.length).toBeGreaterThan(0);
  expect(DEFAULT_ROLE_TEMPLATES.map((template) => template.name).sort()).toEqual(
    [SYSTEM_OWNER_ROLE_NAME, "MANAGER", "SALES", "RECEPTION", "ACCOUNTANT", "SENIOR_ACCOUNTANT"].sort(),
  );
  expect(ROLE_AXIS.filter((role) => role.label.endsWith(" template")).map((role) => role.name).sort()).toEqual(
    DEFAULT_ROLE_TEMPLATES.map((template) => template.name).sort(),
  );
  expect(ROLE_AXIS).toHaveLength(DEFAULT_ROLE_TEMPLATES.length + 2 + 2 * WEBSITE_PERMISSIONS.length);
  expect(WEBSITE_PERMISSIONS.length).toBeGreaterThan(0);
  expect(WEBSITE_PERMISSIONS).toEqual(
    expect.arrayContaining(GATED_DOORS.flatMap(requiredBy)),
  );
});

describe("website doors: role by door", () => {
  for (const door of GATED_DOORS) {
    for (const role of ROLE_AXIS) {
      const missing = requiredBy(door).filter((permission) => !role.permissions.includes(permission));
      const allowed = role.owner || missing.length === 0;
      const title = allowed
        ? `${door.door} | ${role.label} | allowed`
        : `${door.door} | ${role.label} | refused, missing ${missing.join(", ")}`;
      test(title, async () => {
        if (allowed) await runAllowed(door, { caller: role });
        else {
          await runRefused(door, { caller: role }, {
            code: "FORBIDDEN",
            message: `Forbidden: Missing required permissions: ${missing.join(", ")}`,
          });
        }
      });
    }
  }
});

/**
 * A role is its permission list, never its name. `roles.update` lets a dealership edit every
 * default role except OWNER, so a role that is NAMED like a template may hold none of its
 * permissions. Every default template name, with no permission and no owner flag, must be
 * refused at every door, even OWNER (which is only special through the system owner flag).
 */
describe("website doors: a role named like a template but holding no permission", () => {
  for (const door of GATED_DOORS) {
    for (const template of DEFAULT_ROLE_TEMPLATES) {
      test(`${door.door} | role named ${template.name} holding no permission | refused`, async () => {
        await runRefused(
          door,
          { caller: { kind: "role", label: `role named ${template.name} with no permission`, name: template.name, permissions: [], owner: false } },
          { code: "FORBIDDEN", message: `Forbidden: Missing required permissions: ${requiredBy(door).join(", ")}` },
        );
      });
    }
  }
});

// ─── Callers who are not members of the dealership ──────────────────────────

const OUTSIDERS: Array<{
  label: string;
  caller: CallerSpec;
  refusal: { code: string; message: string };
}> = [
  {
    label: "a visitor with no sign-in",
    caller: { kind: "anonymous" },
    refusal: { code: "UNAUTHENTICATED", message: "Unauthenticated: You must be logged in." },
  },
  {
    label: "a signed-in user who belongs to no dealership",
    caller: { kind: "nonMember" },
    refusal: { code: "UNAUTHORIZED", message: "Unauthorized: You are not a member of this organization." },
  },
  {
    label: "the owner of a different dealership naming this dealership's id",
    caller: { kind: "foreignOwner" },
    refusal: { code: "UNAUTHORIZED", message: "Unauthorized: You are not a member of this organization." },
  },
  {
    label: "an owner whose membership is being offboarded",
    caller: { kind: "offboarding" },
    refusal: { code: "UNAUTHORIZED", message: "Unauthorized: This organization membership is no longer active." },
  },
  {
    label: "an owner of a suspended dealership",
    caller: { kind: "suspendedOrg" },
    refusal: { code: "FORBIDDEN", message: "Forbidden: This organization has been suspended." },
  },
  {
    label: "a disabled user who holds the owner role",
    caller: { kind: "disabledUser" },
    refusal: { code: "FORBIDDEN", message: "Forbidden: This account has been disabled." },
  },
  {
    label: "an owner acting through an impersonation session that has ended",
    caller: { kind: "endedImpersonation" },
    refusal: { code: "UNAUTHORIZED", message: "Unauthorized: This impersonation session has ended." },
  },
  {
    label: "a member of a dealership whose organization no longer exists",
    caller: { kind: "missingOrg" },
    refusal: { code: "ORG_NOT_FOUND", message: "Organization not found." },
  },
  {
    label: "a member whose role no longer exists",
    caller: { kind: "missingRole" },
    refusal: { code: "ROLE_NOT_FOUND", message: "Membership role not found or corrupted." },
  },
];

describe("website doors: callers outside the dealership", () => {
  for (const door of GATED_DOORS) {
    for (const outsider of OUTSIDERS) {
      test(`${door.door} | ${outsider.label} | refused`, async () => {
        await runRefused(door, { caller: outsider.caller }, outsider.refusal);
      });
    }
  }
});

// ─── Plan gate ───────────────────────────────────────────────────────────────

const PLAN_AXIS: Array<{ label: string; plan: PlanSpec; includesWebsiteBuilder: boolean }> = [
  ...(Object.keys(PLANS) as Array<keyof typeof PLANS>).map((id) => ({
    label: `${id} plan`,
    plan: { kind: "plan", plan: id } as PlanSpec,
    includesWebsiteBuilder: PLANS[id].gates.websiteBuilder,
  })),
  { label: "enterprise plan with a lapsed subscription", plan: { kind: "expired" }, includesWebsiteBuilder: false },
  { label: "no subscription at all", plan: { kind: "noSubscription" }, includesWebsiteBuilder: false },
];

const OWNER_CALLER: CallerSpec = {
  kind: "role",
  label: "owner",
  name: SYSTEM_OWNER_ROLE_NAME,
  permissions: [...Object.values(PERMISSIONS)],
  owner: true,
};

describe("website doors: plan gate", () => {
  const planGatedDoors = GATED_DOORS.filter((door) => door.planGates.includes("require:websiteBuilder"));
  test("the plan gate census names the doors that refuse a plan without the website builder", () => {
    expect(planGatedDoors.map((door) => door.door)).toEqual(
      GATED_DOORS.map((door) => door.door).filter((name) => name !== "listLeadBlocklist"),
    );
  });
  for (const door of planGatedDoors) {
    for (const plan of PLAN_AXIS) {
      test(`${door.door} | owner on the ${plan.label} | ${plan.includesWebsiteBuilder ? "allowed" : "refused"}`, async () => {
        if (plan.includesWebsiteBuilder) await runAllowed(door, { caller: OWNER_CALLER, plan: plan.plan });
        else {
          await runRefused(door, { caller: OWNER_CALLER, plan: plan.plan }, {
            message: "Upgrade required: your current plan does not include website builder.",
          });
        }
      });
    }
  }
});

/**
 * The plan gate is for every caller, not only the owner. For each plan-gated door, every kind
 * of non-owner role that HOLDS the door's permissions is crossed with every plan that lacks the
 * website builder: refused with the upgrade message and nothing written.
 */
describe("website doors: a role that holds the permission is still stopped by the plan gate", () => {
  const planGatedDoors = GATED_DOORS.filter((door) => door.planGates.includes("require:websiteBuilder"));
  const lackingPlans = PLAN_AXIS.filter((plan) => !plan.includesWebsiteBuilder);
  for (const door of planGatedDoors) {
    const holders: RoleAxis[] = [
      ...ROLE_AXIS.filter(
        (role) => !role.owner && role.name !== "CUSTOM" && requiredBy(door).every((permission) => role.permissions.includes(permission)),
      ),
      // A dealership can edit every default role but OWNER, so each template NAME may carry exactly this door's permissions.
      ...DEFAULT_ROLE_TEMPLATES.filter((template) => template.name !== SYSTEM_OWNER_ROLE_NAME).map((template) => ({
        kind: "role" as const,
        label: `role named ${template.name} with only this door's permissions`,
        name: template.name,
        permissions: requiredBy(door),
        owner: false,
      })),
      { kind: "role", label: "custom role with only this door's permissions", name: "CUSTOM", permissions: requiredBy(door), owner: false },
      { kind: "role", label: "custom role with every website permission", name: "CUSTOM", permissions: WEBSITE_PERMISSIONS, owner: false },
    ];
    for (const holder of holders) {
      for (const plan of lackingPlans) {
        test(`${door.door} | ${holder.label} | ${plan.label} | refused`, async () => {
          await runRefused(door, { caller: holder, plan: plan.plan }, {
            message: "Upgrade required: your current plan does not include website builder.",
          });
        });
      }
    }
  }
});

/**
 * A dealership that never set its website up, on a plan without the website builder: the plan refusal comes
 * first, not a "set the website up" error that would say the plan was never looked at (round 5, Seat 2). If the
 * production reads settings before the plan gate, this cell reports it instead of hiding it.
 */
describe("website doors: a permitted caller on a lacking plan before any setup is refused for the plan", () => {
  const planGatedDoors = GATED_DOORS.filter((door) => door.planGates.includes("require:websiteBuilder"));
  const lackingPlans = PLAN_AXIS.filter((plan) => !plan.includesWebsiteBuilder);
  for (const door of planGatedDoors) {
    for (const plan of lackingPlans) {
      test(`${door.door} | owner with no website setup | ${plan.label} | refused for the plan`, async () => {
        await runRefused(door, { caller: OWNER_CALLER, plan: plan.plan }, {
          message: "Upgrade required: your current plan does not include website builder.",
        }, "none");
      });
    }
  }
});

// ─── Named scenarios (each bound by a regression/scenarios/permission record) ──

describe("website door scenarios", () => {
  const doorNamed = (name: string) => GATED_DOORS.find((door) => door.door === name)!;
  const without = (permission: string): RoleAxis =>
    ROLE_AXIS.find((role) => role.label === `custom role with every website permission except ${permission}`)!;
  const missing = (permission: string) => ({
    code: "FORBIDDEN",
    message: `Forbidden: Missing required permissions: ${permission}`,
  });

  test("a member without website.view cannot read the website status", () =>
    runRefused(doorNamed("getStatus"), { caller: without(PERMISSIONS.WEBSITE_VIEW) }, missing("website.view")));
  test("a member without website.manage cannot start the website setup", () =>
    runRefused(doorNamed("startSetup"), { caller: without(PERMISSIONS.WEBSITE_MANAGE) }, missing("website.manage")));
  test("a member without website.domain.manage cannot check a subdomain", () =>
    runRefused(doorNamed("checkSubdomain"), { caller: without(PERMISSIONS.WEBSITE_DOMAIN_MANAGE) }, missing("website.domain.manage")));
  test("a member without website.domain.manage cannot search a domain", () =>
    runRefused(doorNamed("searchDomain"), { caller: without(PERMISSIONS.WEBSITE_DOMAIN_MANAGE) }, missing("website.domain.manage")));
  test("a member without website.manage cannot save the website draft", () =>
    runRefused(doorNamed("saveDraft"), { caller: without(PERMISSIONS.WEBSITE_MANAGE) }, missing("website.manage")));
  test("a member without website.domain.manage cannot purchase a domain", () =>
    runRefused(doorNamed("purchaseDomain"), { caller: without(PERMISSIONS.WEBSITE_DOMAIN_MANAGE) }, missing("website.domain.manage")));
  test("a member without website.publish cannot publish the website", () =>
    runRefused(doorNamed("publish"), { caller: without(PERMISSIONS.WEBSITE_PUBLISH) }, missing("website.publish")));
  test("a member without website.publish cannot unpublish the website", () =>
    runRefused(doorNamed("unpublish"), { caller: without(PERMISSIONS.WEBSITE_PUBLISH) }, missing("website.publish")));
  test("a member without website.view cannot preview the website", () =>
    runRefused(doorNamed("preview"), { caller: without(PERMISSIONS.WEBSITE_VIEW) }, missing("website.view")));
  test("a member without website.leads.manage cannot add a lead blocklist entry", () =>
    runRefused(doorNamed("addLeadBlocklistEntry"), { caller: without(PERMISSIONS.WEBSITE_LEADS_MANAGE) }, missing("website.leads.manage")));
  test("a member without website.leads.manage cannot remove a lead blocklist entry", () =>
    runRefused(doorNamed("removeLeadBlocklistEntry"), { caller: without(PERMISSIONS.WEBSITE_LEADS_MANAGE) }, missing("website.leads.manage")));
  test("a member without website.leads.manage cannot list the lead blocklist", () =>
    runRefused(doorNamed("listLeadBlocklist"), { caller: without(PERMISSIONS.WEBSITE_LEADS_MANAGE) }, missing("website.leads.manage")));

  test("an owner on the starter plan cannot publish the website", () =>
    runRefused(doorNamed("publish"), { caller: OWNER_CALLER, plan: { kind: "plan", plan: "starter" } }, {
      message: "Upgrade required: your current plan does not include website builder.",
    }));
  test("a role named MANAGER that holds no website permission cannot publish the website", () =>
    runRefused(
      doorNamed("publish"),
      { caller: { kind: "role", label: "role named MANAGER with no permission", name: "MANAGER", permissions: [], owner: false } },
      missing("website.publish"),
    ));
  test("a non-owner role that holds website.publish cannot publish the website on the starter plan", () =>
    runRefused(
      doorNamed("publish"),
      { caller: { kind: "role", label: "custom role with every website permission", name: "CUSTOM", permissions: WEBSITE_PERMISSIONS, owner: false }, plan: { kind: "plan", plan: "starter" } },
      { message: "Upgrade required: your current plan does not include website builder." },
    ));
  test("the owner of another dealership cannot publish this dealership's website", () =>
    runRefused(doorNamed("publish"), { caller: { kind: "foreignOwner" } }, {
      code: "UNAUTHORIZED",
      message: "Unauthorized: You are not a member of this organization.",
    }));
  test("a visitor with no sign-in cannot publish the website", () =>
    runRefused(doorNamed("publish"), { caller: { kind: "anonymous" } }, {
      code: "UNAUTHENTICATED",
      message: "Unauthenticated: You must be logged in.",
    }));

  test("a domain search and purchase reach only the mock registrar and never the network", async () => {
    const search = await seedWebsiteCell(MODULES, { caller: OWNER_CALLER });
    const found = await search.as.mutation(api.websites.searchDomain, { orgId: search.orgId, domain: "freshdealer.com" });
    expect(found).toMatchObject({ available: true, provider: "mock" });
    expect(registrarSpies.searchDomain).toHaveBeenCalledTimes(1);

    const buy = await seedWebsiteCell(MODULES, { caller: OWNER_CALLER });
    const domainId = await buy.as.mutation(api.websites.purchaseDomain, { orgId: buy.orgId, domain: "freshdealer.com" });
    expect(await buy.t.run((ctx) => ctx.db.get(domainId))).toMatchObject({ registrarProvider: "mock", dnsStatus: "configured" });
    expect(registrarSpies.purchaseDomain).toHaveBeenCalledTimes(1);
    expect(registrarSpies.configureDns).toHaveBeenCalledTimes(1);
    // fetchMock is asserted untouched in afterEach.
  });
});
