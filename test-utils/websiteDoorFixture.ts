/**
 * SCRUM-1126 fixtures for the website door cross product: one dealership on a
 * chosen plan, one acting caller of a chosen kind, and a rival dealership whose
 * rows a foreign caller must never reach.
 *
 * The caller kinds mirror what requireTenantAuth evaluates: no identity, a user
 * with no membership, a member of ANOTHER org with every permission, an
 * offboarding member, a member of a suspended org, a disabled user, and a member
 * holding a given role.
 */
import { createHash } from "node:crypto";
import { expect } from "vitest";
import { convexTestWithComponents } from "./convexTest";
import { dbSnapshot } from "./dbSnapshot";
import schema from "../convex/schema";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { ALL_PERMISSIONS } from "../convex/utils/permissions";

const newWebsiteTest = (modules: Modules) => convexTestWithComponents(schema, modules);
export type WebsiteTest = ReturnType<typeof newWebsiteTest>;
export type Modules = Record<string, () => Promise<unknown>>;

export type CallerSpec =
  | { kind: "role"; label: string; name: string; permissions: string[]; owner: boolean }
  | { kind: "anonymous" }
  | { kind: "nonMember" }
  | { kind: "foreignOwner" }
  | { kind: "offboarding" }
  | { kind: "suspendedOrg" }
  | { kind: "disabledUser" };

export type PlanSpec =
  | { kind: "plan"; plan: "free" | "starter" | "professional" | "enterprise" }
  | { kind: "noSubscription" }
  | { kind: "expired" };

export type DoorCell = Awaited<ReturnType<typeof seedWebsiteCell>>;

/** What rivalFootprint needs: the harness and the ids of the rival's seeded rows. */
type FootprintSource = {
  t: WebsiteTest;
  rivalOrgId: string;
  rivalSettingsId: string;
  rivalSnapshotId: string;
  rivalCustomerId: string;
  rivalVehicleId: string;
  rivalOwnerId: string;
  foreignEntryId: string;
  foreignBranchId: string;
  foreignFinanceCompanyId: string;
};

export const HOST = "premiumcars.autoflowdealer.com";

/** The visitor submitLead sends; the rival dealership holds a customer and blocklist entries with the same values. */
export const VISITOR = { email: "lina@example.com", phone: "+962791112222", whatsapp: "+962791113333" } as const;

/** The system owner role, as a caller. */
export const OWNER: CallerSpec = { kind: "role", label: "owner", name: "OWNER", permissions: [], owner: true };

export async function seedWebsiteCell(
  modules: Modules,
  options: { caller: CallerSpec; plan?: PlanSpec; bootstrap?: boolean },
) {
  const t = newWebsiteTest(modules);
  const ids = await t.run(async (ctx) => {
    const orgId = await ctx.db.insert("organizations", { name: "Premium Cars", createdAt: Date.now() });
    const rivalOrgId = await ctx.db.insert("organizations", { name: "Rival Motors", createdAt: Date.now() });
    await ctx.db.insert("subscriptions", {
      orgId,
      plan: "enterprise",
      status: "active",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    await ctx.db.insert("orgSettings", {
      orgId,
      currency: "JOD",
      currencySymbol: "JD",
      enabledPaymentTypes: ["CASH"],
      dealershipName: "Premium Cars",
      dealershipPhone: "+962799999999",
      dealershipAddress: "Amman",
    });

    const ownerRole = (forOrg: Id<"organizations">) =>
      ctx.db.insert("roles", {
        orgId: forOrg,
        name: "OWNER",
        permissions: ALL_PERMISSIONS,
        isSystemOwnerRole: true,
      });
    const seedOwnerId = await ctx.db.insert("users", { clerkId: "wd_seed_owner", email: "seed-owner@example.com" });
    await ctx.db.insert("memberships", { orgId, userId: seedOwnerId, roleId: await ownerRole(orgId) });
    const rivalOwnerId = await ctx.db.insert("users", { clerkId: "wd_rival_owner", email: "rival-owner@example.com" });
    await ctx.db.insert("memberships", {
      orgId: rivalOrgId,
      userId: rivalOwnerId,
      roleId: await ownerRole(rivalOrgId),
    });

    // The rival's own website, blocklist entry, branch and finance company: every
    // row a caller of `orgId` must be unable to read, point at or remove.
    const rivalSettingsId = await ctx.db.insert("websiteSettings", {
      orgId: rivalOrgId,
      enabled: true,
      status: "draft",
      templateId: "modern-showroom",
      defaultLanguage: "en",
      supportedLanguages: ["en", "ar"],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    await ctx.db.insert("websiteDomains", {
      orgId: rivalOrgId,
      websiteSettingsId: rivalSettingsId,
      domain: "rivalmotors.autoflowdealer.com",
      type: "platform_subdomain",
      status: "active",
      isPrimary: true,
      registrarProvider: "autoflow",
      dnsStatus: "configured",
      sslStatus: "active",
      autoRenew: false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    await ctx.db.insert("websiteDomains", {
      orgId: rivalOrgId,
      websiteSettingsId: rivalSettingsId,
      domain: "rivalmotors.com",
      type: "purchased_custom_domain",
      status: "active",
      isPrimary: false,
      registrarProvider: "mock",
      dnsStatus: "configured",
      sslStatus: "active",
      autoRenew: true,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    const foreignEntryId = await ctx.db.insert("websiteLeadBlocklist", {
      orgId: rivalOrgId,
      kind: "email",
      valueHash: "f".repeat(64),
      createdAt: Date.now(),
    });
    // The rival holds a row in EVERY table a website door reads, shaped like the visitor
    // the tests submit, so a read that loses its dealership term returns or touches it.
    for (const [sectionKey, enabled] of [
      ["forms.contact", false],
      ["branding.hero", true],
    ] as const) {
      await ctx.db.insert("websitePublishedSections", { orgId: rivalOrgId, websiteSettingsId: rivalSettingsId, sectionKey, enabled });
    }
    const rivalSnapshotId = await ctx.db.insert("websitePublishSnapshots", {
      orgId: rivalOrgId,
      websiteSettingsId: rivalSettingsId,
      domain: "rivalmotors.autoflowdealer.com",
      version: "rival-1",
      snapshotJson: { sections: { "forms.contact": false } },
      createdAt: Date.now(),
      publishedByUserId: rivalOwnerId,
    });
    const rivalCustomerId = await ctx.db.insert("customers", {
      orgId: rivalOrgId,
      firstName: "Rival",
      lastName: "Customer",
      email: VISITOR.email,
      phone: VISITOR.phone,
      whatsapp: VISITOR.whatsapp,
    });
    // Rows that link to the rival's customer: an intake that attached to that customer would add to or patch these.
    const rivalLeadId = await ctx.db.insert("leads", {
      orgId: rivalOrgId,
      customerId: rivalCustomerId,
      source: "Dealer website: contact",
      stage: "NEW",
    });
    await ctx.db.insert("tasks", {
      orgId: rivalOrgId,
      assignedTo: rivalOwnerId,
      title: "Call the rival customer",
      dueDate: Date.now() + 86_400_000,
      status: "PENDING",
      priority: "MEDIUM",
      customerId: rivalCustomerId,
      leadId: rivalLeadId,
    });
    const rivalVehicleId = await ctx.db.insert("vehicles", {
      orgId: rivalOrgId,
      vin: "RIVALSEEDVIN001",
      make: "Kia",
      model: "Rio",
      year: 2022,
      mileage: 10,
      color: "Red",
      fuelType: "Gasoline",
      transmission: "Automatic",
      sellingPrice: 9000,
      status: "AVAILABLE",
    });
    // Entries that block the visitor's address, and its whole mail domain, at the RIVAL only.
    for (const [kind, value] of [
      ["email", `email:${VISITOR.email}`],
      ["emailDomain", "emailDomain:example.com"],
      ["phone", `phone:${VISITOR.phone}`],
    ] as const) {
      await ctx.db.insert("websiteLeadBlocklist", {
        orgId: rivalOrgId,
        kind,
        valueHash: createHash("sha256").update(value).digest("hex"),
        createdAt: Date.now(),
      });
    }
    // The rival's profile: the public projection reads orgSettings by org, so a lost org term shows these values.
    await ctx.db.insert("orgSettings", {
      orgId: rivalOrgId,
      currency: "JOD",
      currencySymbol: "JD",
      enabledPaymentTypes: ["CASH"],
      dealershipName: "Rival Motors",
      dealershipPhone: "+962700000000",
      dealershipAddress: "Zarqa",
    });
    const foreignBranchId = await ctx.db.insert("branches", { orgId: rivalOrgId, name: "Rival branch", isActive: true });
    // The rival's route for the contact form sends its leads to its own branch.
    await ctx.db.insert("websiteLeadRouting", {
      orgId: rivalOrgId,
      websiteSettingsId: rivalSettingsId,
      formType: "contact",
      routeToBranchId: foreignBranchId,
      routeToRole: "RIVAL_ROLE",
      createTask: true,
      notifyByEmail: false,
      notifyByWhatsApp: true,
    });
    const foreignFinanceCompanyId = await ctx.db.insert("financeCompanies", {
      orgId: rivalOrgId,
      name: "Rival Finance",
      profitRate: 5,
      maxTermMonths: 60,
      gracePeriodMonths: 0,
      isActive: true,
    });

    return {
      orgId,
      rivalOrgId,
      rivalOwnerId,
      rivalSettingsId,
      rivalSnapshotId,
      rivalCustomerId,
      rivalVehicleId,
      foreignEntryId,
      foreignBranchId,
      foreignFinanceCompanyId,
    };
  });

  const caller = options.caller;
  const actorClerkId = caller.kind === "anonymous" ? null : `wd_actor_${caller.kind}`;
  const actorUserId = await t.run(async (ctx): Promise<Id<"users"> | null> => {
    if (caller.kind === "anonymous" || actorClerkId === null) return null;
    const userId = await ctx.db.insert("users", {
      clerkId: actorClerkId,
      email: `${caller.kind}@example.com`,
      ...(caller.kind === "disabledUser" ? { disabled: true } : {}),
    });
    if (caller.kind === "nonMember") return userId;
    if (caller.kind === "foreignOwner") {
      const roleId = await ctx.db.insert("roles", {
        orgId: ids.rivalOrgId,
        name: "OWNER",
        permissions: ALL_PERMISSIONS,
        isSystemOwnerRole: true,
      });
      await ctx.db.insert("memberships", { orgId: ids.rivalOrgId, userId, roleId });
      return userId;
    }
    const roleId =
      caller.kind === "role"
        ? await ctx.db.insert("roles", {
            orgId: ids.orgId,
            name: caller.name,
            permissions: caller.permissions,
            ...(caller.owner ? { isSystemOwnerRole: true } : {}),
          })
        : await ctx.db.insert("roles", {
            orgId: ids.orgId,
            name: "OWNER",
            permissions: ALL_PERMISSIONS,
            isSystemOwnerRole: true,
          });
    await ctx.db.insert("memberships", {
      orgId: ids.orgId,
      userId,
      roleId,
      ...(caller.kind === "offboarding" ? { offboardingStatus: "PENDING_EXTERNAL_REMOVAL" as const } : {}),
    });
    return userId;
  });

  // Taken BEFORE any bootstrap write: the bootstrap's own saveDraft runs the same code a door under test
  // runs, so a footprint taken after it could not see that code touch the rival (SCRUM-1126 round 4, F2).
  const seedFootprint = await rivalFootprint({ t, ...ids });

  const asSeedOwner = t.withIdentity({ subject: "wd_seed_owner" });
  if (options.bootstrap !== false) {
    await asSeedOwner.mutation(api.websites.startSetup, { orgId: ids.orgId });
    await asSeedOwner.mutation(api.websites.saveDraft, { orgId: ids.orgId, subdomainSlug: "premiumcars" });
  }
  const entryId = await t.run((ctx) =>
    ctx.db.insert("websiteLeadBlocklist", {
      orgId: ids.orgId,
      kind: "email",
      valueHash: "a".repeat(64),
      createdAt: Date.now(),
    }),
  );

  // The plan is changed AFTER the bootstrap, which itself needs the website plan.
  await setPlan(t, ids.orgId, options.plan ?? { kind: "plan", plan: "enterprise" });

  if (caller.kind === "suspendedOrg") await t.run((ctx) => ctx.db.patch(ids.orgId, { suspended: true }));

  const as = (actorClerkId ? t.withIdentity({ subject: actorClerkId }) : t) as unknown as Pick<
    WebsiteTest,
    "query" | "mutation" | "action"
  >;
  return { t, as, asSeedOwner, actorUserId, entryId, seedFootprint, ...ids };
}

/** Puts the dealership on a plan, or removes or lapses its subscription. */
export async function setPlan(t: WebsiteTest, orgId: Id<"organizations">, plan: PlanSpec): Promise<void> {
  await t.run(async (ctx) => {
    const subscription = await ctx.db.query("subscriptions").withIndex("by_org", (q) => q.eq("orgId", orgId)).unique();
    if (!subscription) return;
    if (plan.kind === "noSubscription") await ctx.db.delete(subscription._id);
    else if (plan.kind === "expired") await ctx.db.patch(subscription._id, { status: "expired" });
    else await ctx.db.patch(subscription._id, { plan: plan.plan });
  });
}

/** An owner's dealership with its website published, so the public lead door can be reached. */
export async function publishedDealer(modules: Modules): Promise<DoorCell> {
  const cell = await seedWebsiteCell(modules, { caller: OWNER });
  await cell.asSeedOwner.mutation(api.websites.publish, { orgId: cell.orgId });
  return cell;
}

/** The public lead door, called as a visitor. */
export const submitLead = (cell: DoorCell, extra: Record<string, unknown> = {}) =>
  cell.t.action(api.websites.submitPublicLead, {
    host: HOST,
    formType: "contact",
    firstName: "Lina",
    clientFingerprint: "visitor-1",
    turnstileToken: "valid-token",
    email: "lina@example.com",
    ...extra,
  } as never);

/** A vehicle owned by this dealership or by the rival one. */
export function insertVehicle(
  cell: DoorCell,
  owner: "own" | "rival",
  overrides: Record<string, unknown> = {},
): Promise<Id<"vehicles">> {
  return cell.t.run((ctx) =>
    ctx.db.insert("vehicles", {
      orgId: owner === "own" ? cell.orgId : cell.rivalOrgId,
      vin: `${owner.toUpperCase()}VIN0001`,
      make: "Kia",
      model: "Rio",
      year: 2022,
      mileage: 10,
      color: "Red",
      fuelType: "Gasoline",
      transmission: "Automatic",
      sellingPrice: 9000,
      status: "AVAILABLE",
      ...overrides,
    }),
  );
}

/** A Cloudflare siteverify answer for a stubbed fetch. */
export function answerTurnstile(
  fetchMock: { mockImplementation: (implementation: () => Promise<Response>) => unknown },
  body: unknown,
  init: ResponseInit = {},
): void {
  fetchMock.mockImplementation(
    async () => new Response(JSON.stringify(body), { ...init, headers: { "Content-Type": "application/json" } }),
  );
}

/** Every application table's full contents plus the scheduler: a refused call must leave all of it untouched. */
export async function snapshotEverything(t: WebsiteTest) {
  return {
    tables: await dbSnapshot(t, Object.keys(schema.tables)),
    scheduled: await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect()),
  };
}

/**
 * Every row, in every table, that names the rival dealership or one of its seeded rows
 * (the org, its website settings, snapshot, customer, vehicle and users), as text. Taken
 * before and after a call, equal text means the call neither wrote the rival's rows nor
 * created any row that points at them (a lead, task or note linked to the rival's customer).
 */
export async function rivalFootprint(cell: FootprintSource): Promise<string> {
  const ids = [
    cell.rivalOrgId,
    cell.rivalSettingsId,
    cell.rivalSnapshotId,
    cell.rivalCustomerId,
    cell.rivalVehicleId,
    cell.rivalOwnerId,
    cell.foreignEntryId,
    cell.foreignBranchId,
    cell.foreignFinanceCompanyId,
  ] as string[];
  const { tables } = await snapshotEverything(cell.t);
  return JSON.stringify(
    Object.entries(tables)
      .map(([table, rows]) => [table, rows.map((row) => JSON.stringify(row)).filter((text) => ids.some((id) => text.includes(id)))])
      .filter(([, rows]) => (rows as string[]).length > 0),
  );
}

/** The tables a website door could write to; used to name them in failure messages. */
export function changedTables(
  before: Awaited<ReturnType<typeof snapshotEverything>>,
  after: Awaited<ReturnType<typeof snapshotEverything>>,
): string[] {
  const changed = Object.keys(before.tables).filter(
    (table) => JSON.stringify(before.tables[table]) !== JSON.stringify(after.tables[table]),
  );
  if (JSON.stringify(before.scheduled) !== JSON.stringify(after.scheduled)) changed.push("_scheduled_functions");
  return changed;
}

export type Refusal = { code?: string; message: string };

/**
 * Runs `call`, requires it to be refused, and proves the refusal wrote nothing to any
 * table or to the scheduler. `expected` is the exact refusal, or its message as text or
 * a pattern. `untouched` names mocks (the paid registrar) that must not have been called.
 */
export async function expectRefusedNothingWritten(
  cell: DoorCell,
  call: () => Promise<unknown>,
  label: string,
  expected?: Refusal | string | RegExp,
  untouched: Record<string, { mock: { calls: unknown[] } }> = {},
): Promise<Refusal> {
  const before = await snapshotEverything(cell.t);
  const refusal = await refusalOf(call());
  expect(refusal, `${label}: the call was not refused`).not.toBeNull();
  if (expected instanceof RegExp) expect(refusal?.message, `${label}: refusal message`).toMatch(expected);
  else if (typeof expected === "string") expect(refusal?.message, `${label}: refusal message`).toBe(expected);
  else if (expected) expect(refusal, `${label}: refusal`).toEqual(expected);
  expect(changedTables(before, await snapshotEverything(cell.t)), `${label}: a refused call wrote to these tables`).toEqual([]);
  for (const [name, mock] of Object.entries(untouched)) {
    expect(mock.mock.calls.length, `${label}: ${name} was reached by a refused call`).toBe(0);
  }
  return refusal as Refusal;
}

/** The structured refusal a call raised, or null when it succeeded. */
export async function refusalOf(call: Promise<unknown>): Promise<Refusal | null> {
  try {
    await call;
    return null;
  } catch (error) {
    const data = (error as { data?: unknown })?.data;
    if (typeof data === "object" && data !== null) {
      const { code, message } = data as { code?: unknown; message?: unknown };
      return {
        ...(typeof code === "string" ? { code } : {}),
        message: typeof message === "string" ? message : String((error as Error)?.message ?? error),
      };
    }
    return { message: typeof data === "string" ? data : String((error as Error)?.message ?? error) };
  }
}
