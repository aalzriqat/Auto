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
import { convexTestWithComponents } from "./convexTest";
import { dbSnapshot } from "./dbSnapshot";
import schema from "../convex/schema";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { ALL_PERMISSIONS } from "../convex/utils/permissions";

export type WebsiteTest = ReturnType<typeof convexTestWithComponents>;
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

const NOW = () => Date.now();

export async function seedWebsiteCell(
  modules: Modules,
  options: { caller: CallerSpec; plan?: PlanSpec; bootstrap?: boolean },
) {
  const t = convexTestWithComponents(schema, modules);
  const ids = await t.run(async (ctx) => {
    const orgId = await ctx.db.insert("organizations", { name: "Premium Cars", createdAt: NOW() });
    const rivalOrgId = await ctx.db.insert("organizations", { name: "Rival Motors", createdAt: NOW() });
    await ctx.db.insert("subscriptions", {
      orgId,
      plan: "enterprise",
      status: "active",
      createdAt: NOW(),
      updatedAt: NOW(),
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
      createdAt: NOW(),
      updatedAt: NOW(),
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
      createdAt: NOW(),
      updatedAt: NOW(),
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
      createdAt: NOW(),
      updatedAt: NOW(),
    });
    const foreignEntryId = await ctx.db.insert("websiteLeadBlocklist", {
      orgId: rivalOrgId,
      kind: "email",
      valueHash: "f".repeat(64),
      createdAt: NOW(),
    });
    const foreignBranchId = await ctx.db.insert("branches", { orgId: rivalOrgId, name: "Rival branch", isActive: true });
    const foreignFinanceCompanyId = await ctx.db.insert("financeCompanies", {
      orgId: rivalOrgId,
      name: "Rival Finance",
      profitRate: 5,
      maxTermMonths: 60,
      gracePeriodMonths: 0,
      isActive: true,
    });

    return { orgId, rivalOrgId, seedOwnerId, rivalOwnerId, foreignEntryId, foreignBranchId, foreignFinanceCompanyId };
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
      createdAt: NOW(),
    }),
  );

  // The plan is changed AFTER the bootstrap, which itself needs the website plan.
  const plan = options.plan ?? { kind: "plan", plan: "enterprise" };
  await t.run(async (ctx) => {
    const subscription = await ctx.db
      .query("subscriptions")
      .withIndex("by_org", (q) => q.eq("orgId", ids.orgId))
      .unique();
    if (!subscription) return;
    if (plan.kind === "noSubscription") await ctx.db.delete(subscription._id);
    else if (plan.kind === "expired") await ctx.db.patch(subscription._id, { status: "expired" });
    else await ctx.db.patch(subscription._id, { plan: plan.plan });
  });

  if (caller.kind === "suspendedOrg") await t.run((ctx) => ctx.db.patch(ids.orgId, { suspended: true }));

  const as = (actorClerkId ? t.withIdentity({ subject: actorClerkId }) : t) as unknown as Pick<
    WebsiteTest,
    "query" | "mutation" | "action"
  >;
  return { t, as, asSeedOwner, actorUserId, entryId, ...ids };
}

/** Every application table's full contents plus the scheduler: a refused call must leave all of it untouched. */
export async function snapshotEverything(t: WebsiteTest) {
  return {
    tables: await dbSnapshot(t, Object.keys(schema.tables)),
    scheduled: await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect()),
  };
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
