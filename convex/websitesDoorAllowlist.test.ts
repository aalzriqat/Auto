import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, test } from "vitest";
import { authFirstProblems, extractWebsiteDoorFacts, unlistedRegistrations, type DoorFacts } from "../test-utils/websiteDoorFacts";

/**
 * SCRUM-1126 round 6. The census is a closed world (an allowlist), not a list of bad shapes: every
 * occurrence of a handler's ctx must sit in exactly one allowed position (a direct `ctx.db.<method>(...)`,
 * a direct `ctx.<run*|scheduler.run*|storage.*>(...)`, or an argument of a function the census knows), and every
 * organisation a helper receives must trace to the caller's own. Each fixture below is one shape the reviewers
 * of round 5 found green; each fails before the allowlist exists.
 */
const ID = 'type Id<T extends string> = string & { __tableName: T };';
const PRELUDE = [
  'import { mutation } from "./functions";',
  'import { requireTenantAuth, requireOwnedRow } from "./utils/tenancy";',
  'import { requireFeature } from "./subscriptions";',
  'import { PERMISSIONS } from "./utils/permissions";',
  ID,
].join("\n");

function build(body: string, prelude = "", extra: Record<string, string> = {}, argsExpr = "{}"): { facts: DoorFacts[]; root: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), "website-door-allow-"));
  const write = (name: string, text: string) => {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  };
  write("websites.ts", `${PRELUDE}\n${prelude}\nexport const probe = mutation({ args: ${argsExpr}, handler: async (ctx, args) => {\n${body}\n} });\n`);
  for (const [name, text] of Object.entries(extra)) write(name, text);
  return { facts: extractWebsiteDoorFacts(join(root, "websites.ts")), root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function door(body: string, prelude = "", extra: Record<string, string> = {}, argsExpr = "{}"): DoorFacts {
  const built = build(body, prelude, extra, argsExpr);
  try {
    return built.facts[0];
  } finally {
    built.cleanup();
  }
}


describe("website door census allowlist: ctx used any way but a direct call is unresolved (Seat 1 C01 and C30-C31, Seat 2 N01-N07, N22, N26-N30)", () => {
  test.each([
    ["C01b: bracket access on a cast ctx", 'await (ctx as any)["db"].delete(args.id);'],
    ["C01c / N01: bracket access on ctx", 'await ctx["db"].delete(args.entryId);'],
    ["C01d: bracket access patching a row by id", 'await ctx["db"].patch(args.id, { isPrimary: false });'],
    ["C01e: bracket access to runMutation", 'await (ctx as any)["runMutation"](internal.websites.createPublicLead, {});'],
    ["C30 / N03: Reflect.get(ctx, ...)", 'await Reflect.get(ctx, "db").patch(args.id, {});'],
    ["C31: optional chaining with bracket access", 'await ctx?.["db"].patch(args.id, {});'],
    ["N01q: an unscoped read and delete through bracket access", 'const r = await ctx["db"].query("websiteLeadAbuseEvents").order("desc").first();\nif (r) await ctx["db"].delete(r._id);'],
    ["N06: an inline arrow destructuring db, called with ctx", "await (async ({ db }: any) => db.delete(args.id))(ctx);"],
    ["N07: Object.values(ctx)", "await Object.values(ctx)[0].delete(args.id);"],
    ["N22: ctx wrapped in a promise and read by a computed key", 'await Promise.resolve(ctx).then((c: any) => c["d" + "b"].delete(args.id));'],
    ["N26: optional chaining on ctx", "await ctx?.db.delete(args.id);"],
    ["N27: optional chaining on db", "await ctx.db?.delete(args.id);"],
    ["N30: optional chaining on runMutation", "await ctx?.runMutation(internal.websites.createPublicLead, {});"],
    ["an optional call of a db method", "await ctx.db.delete?.(args.id);"],
    ["ctx returned", "const holder = { c: ctx };\nreturn holder;"],
    ["ctx stored in an array", "const list = [ctx];\nawait list[0].db.delete(args.id);"],
    ["ctx spread into a call", "await Math.max(...[ctx] as any);"],
    ["ctx passed to a function held in a variable", "const run: any = (args as any).run;\nawait run(ctx, args.id);"],
    ["ctx passed to an outside imported function", "await outside(ctx, args.id);"],
    ["ctx awaited and aliased", "const again = await ctx;\nawait again.db.delete(args.id);"],
    ["a conditional ctx", "const c = args.flag ? ctx : ctx;\nawait c.db.delete(args.id);"],
    ["ctx.db read as a value", "const handle = ctx.db;\nawait handle.delete(args.id);"],
    ["ctx.storage read as a value", "const files = ctx.storage;\nawait files.delete(args.id);"],
    ["ctx.auth", "await ctx.auth.getUserIdentity();"],
    ["an unknown member of ctx", "await ctx.somethingElse(args.id);"],
    ["a computed call target", "await ctx.db[args.method](args.id);"],
  ])("%s", (_label, body) => {
    const prelude = 'import { outside } from "./elsewhere/thing";';
    const facts = door(body, prelude);
    expect(facts.unresolved.length, body).toBeGreaterThan(0);
  });

  test("N02: a helper that destructures db from its ctx parameter is unresolved", () => {
    const facts = door("await removeRow(ctx, args.id);", "async function removeRow({ db }: any, id: string) { await db.delete(id); }");
    expect(facts.unresolved.length).toBeGreaterThan(0);
  });

  test("a helper with a ctx-typed parameter that is handed something that is not ctx is unresolved", () => {
    const prelude = "interface MutationCtx { db: { delete(id: string): Promise<void> } }\nasync function removeRow(c: MutationCtx, id: string) { await c.db.delete(id); }";
    const facts = door("await removeRow((args as any).borrowed, args.id);", prelude);
    expect(facts.unresolved.length).toBeGreaterThan(0);
    expect(facts.dbGets).toContain("delete id [unproven]");
  });

  test("a local variable typed as a ctx type is a ctx the census must follow", () => {
    const prelude = "interface MutationCtx { db: { delete(id: string): Promise<void> } }";
    const facts = door("const c: MutationCtx = (args as any).borrowed;\nawait c.db.delete(args.id);", prelude);
    expect(facts.unresolved.length).toBeGreaterThan(0);
  });
});

describe("website door census allowlist: the allowed positions are recorded as facts, whatever the formatting", () => {
  test("N28: a line break before .delete, a cast and parentheses change nothing", () => {
    const plain = door("await ctx.db.delete(args.id);");
    const broken = door("await ctx.db\n  .delete(args.id);");
    const cast = door("await ((ctx as any).db as any)\n  .delete(args.id);");
    expect(plain.dbGets).toEqual(["delete args.id [unproven]"]);
    expect(broken.dbGets).toEqual(plain.dbGets);
    expect(cast.dbGets).toEqual(plain.dbGets);
    expect([...plain.unresolved, ...broken.unresolved, ...cast.unresolved]).toEqual([]);
  });

  test("ctx.db.query, system.get, normalizeId, run*, scheduler and storage calls are direct positions", () => {
    const facts = door(
      [
        'await ctx.db.query("customers").withIndex("by_org", (q) => q.eq("orgId", args.orgId)).collect();',
        'ctx.db.normalizeId("customers", args.raw);',
        'await ctx.db.system.get(args.sysId);',
        "await ctx.runMutation(internal.websites.createPublicLead, {});",
        "await ctx.runQuery(internal.websites.resolveOrgIdForHost, {});",
        "await ctx.scheduler.runAfter(0, internal.websites.createPublicLead, {});",
        "await ctx.storage.getUrl(args.storageId);",
      ].join("\n"),
    );
    expect(facts.unresolved).toEqual([]);
    expect(facts.internalCalls.sort()).toEqual(["createPublicLead", "resolveOrgIdForHost", "scheduler:createPublicLead"]);
    expect(facts.scopedReads).toEqual(["customers:by_org[orgId]"]);
    expect(facts.dbGets).toContain("storage.getUrl");
  });

  test("C33: a storage delete is a fact the door table must list", () => {
    const facts = door("const row = await ctx.db.get(args.rowId);\nawait ctx.storage.delete((row as any).storageId);");
    expect(facts.dbGets).toContain("storage.delete");
  });

  test("a read through a cast handle is still a scoped read", () => {
    const facts = door('await (ctx.db as any).query("customers").collect();');
    expect(facts.scopedReads).toEqual(["customers:unindexed"]);
  });

  test("ctx handed to a family helper is followed; the helper's own use of its ctx is checked too", () => {
    const prelude = 'async function inner(c: any, id: string) { const handle = c.db; await handle.delete(id); }';
    expect(door("await inner(ctx, args.id);", prelude).unresolved.length).toBeGreaterThan(0);
    const good = door("await inner(ctx, args.id);", "async function inner(c: any, id: string) { await c.db.delete(id); }");
    expect(good.unresolved).toEqual([]);
    expect(good.dbGets).toEqual(["delete id [unproven]"]);
  });

  test("ctx handed to a platform primitive is a known position", () => {
    const facts = door("await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.WEBSITE_VIEW]);\nawait requireFeature(ctx, args.orgId, 'websiteBuilder');");
    expect(facts.unresolved).toEqual([]);
  });
});

describe("website door census allowlist: the org a helper receives traces to the caller's own (Seat 1 B2: C21, C25b)", () => {
  const HELPER = 'async function upsertRows(c: any, orgId: Id<"organizations">, rows: unknown[]) { await c.db.insert("sections", { orgId, rows }); }';

  test("C21: a section upsert filed under another org is unresolved", () => {
    const body = "const { user } = await requireTenantAuth(ctx, args.orgId, []);\nconst org = await ctx.db.get(args.orgId);\nawait upsertRows(ctx, (org as any).parentOrgId, []);";
    expect(door(body, HELPER).unresolved.join("\n")).toContain("parentOrgId");
  });

  test("C25b: a projection built under the signed-in user's home org is unresolved", () => {
    const prelude = 'async function websitePublicProjection(c: any, orgId: Id<"organizations">, s: unknown) { return await c.db.query("vehicles").withIndex("by_org", (q: any) => q.eq("orgId", orgId)).collect(); }';
    const body = "const { user } = await requireTenantAuth(ctx, args.orgId, []);\nawait websitePublicProjection(ctx, (user as any).homeOrgId, {});";
    expect(door(body, prelude).unresolved.join("\n")).toContain("homeOrgId");
  });

  test("an org that is args.orgId, a row's own orgId, or a helper's own org parameter resolves", () => {
    const body = [
      "const { user } = await requireTenantAuth(ctx, args.orgId, []);",
      "await upsertRows(ctx, args.orgId, []);",
      'const mine = await ctx.db.query("settings").withIndex("by_org", (q) => q.eq("orgId", args.orgId)).unique();',
      "if (mine) await upsertRows(ctx, mine.orgId, []);",
      "await relay(ctx, args.orgId);",
    ].join("\n");
    const facts = door(body, `${HELPER}\nasync function relay(c: any, orgId: Id<"organizations">) { await upsertRows(c, orgId, []); }`);
    expect(facts.unresolved).toEqual([]);
    expect(facts.orgArgs.sort()).toEqual(["args.orgId [args]", "mine.orgId [row]", "orgId [param]"]);
  });

  test("a row read through a global key is labelled as the host's, never as the caller's", () => {
    const body = 'const domain = await ctx.db.query("websiteDomains").withIndex("by_domain", (q) => q.eq("domain", args.host)).unique();\nif (domain) await upsertRows(ctx, domain.orgId, []);';
    const facts = door(body, HELPER);
    expect(facts.orgArgs).toEqual(["domain.orgId [host]"]);
  });

  test("an org passed inside an options object is traced to its orgId property", () => {
    const prelude = 'async function record(c: any, args: { orgId: Id<"organizations">; host: string }) { await c.db.insert("events", { orgId: args.orgId, host: args.host }); }';
    expect(door("await record(ctx, { orgId: args.orgId, host: 'h' });", prelude).orgArgs).toEqual(["args.orgId [args]"]);
    expect(door("await record(ctx, { orgId: (args as any).other, host: 'h' });", prelude).unresolved.length).toBeGreaterThan(0);
    expect(door("await record(ctx, { ...(args as any).opts });", prelude).unresolved.length).toBeGreaterThan(0);
  });

  test("a primitive's org is traced the same way", () => {
    expect(door("await requireTenantAuth(ctx, (args as any).other, []);").unresolved.join("\n")).toContain("other");
  });
});

describe("website door census allowlist: the statement order labels every declarator (Seat 1 B3, C34)", () => {
  const STATEMENT = "const first = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.WEBSITE_VIEW]), early = await ctx.db.get(args.orgId);\nawait requireFeature(ctx, args.orgId, 'websiteBuilder');";

  test("C34: a read in a later declarator of the auth statement breaks the order rule", () => {
    const facts = door(STATEMENT);
    expect(authFirstProblems(facts).join("\n")).toContain("hidden");
  });

  test("two plain declarators and the usual auth statement stay clean", () => {
    const facts = door("const { user } = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.WEBSITE_VIEW]);\nawait requireFeature(ctx, args.orgId, 'websiteBuilder');\nconst a = 1, b = 2;");
    facts.permissions = facts.permissions.length ? facts.permissions : [["x"]];
    expect(authFirstProblems(facts)).toEqual([]);
  });
});

describe("website door checker follows bound values", () => {
  test.each([
    ["the authorised dealership argument", "args.orgId", false],
    ["a value without dealership provenance", "args.other", true],
  ])("an aliased organisation identifier checks %s", (_case, value, rejected) => {
    const facts = door(`await helper(ctx, ${value});`, [
      'type DealerId = Id<"organizations">;',
      'async function helper(ctx: unknown, dealership: DealerId) { return dealership; }',
    ].join("\n"));
    expect(facts.unresolved.some((message) => message.includes("organisation passed to helper"))).toBe(rejected);
  });

  test("an index condition follows the org binding rather than its name", () => {
    const query = 'ctx.db.query("websiteSettings").withIndex("by_org", (q) => q.eq("orgId", orgId)).unique()';
    const verified = door(`const orgId = args.orgId; return ${query};`);
    const withoutProvenance = door(`const orgId = args.other; return ${query};`);
    expect(verified.unresolved).toEqual([]);
    expect(withoutProvenance.unresolved).toEqual([expect.stringContaining("orgId term is bound to")]);
  });

  test("a settings-only index needs an ID from the scoped settings document", () => {
    const facts = door('return ctx.db.query("websitePublishedSections").withIndex("by_settings", (q) => q.eq("websiteSettingsId", args.settingsId)).take(1);');
    expect(facts.unresolved).toEqual([expect.stringContaining("websiteSettingsId term")]);
  });

  test("a quoted property in a named options type is checked", () => {
    const helper = 'type DealerOptions = { orgId?: Id<"organizations"> }; async function readOptions(_ctx: unknown, options: DealerOptions) { return options; }';
    const scoped = door('await readOptions(ctx, { "orgId": args.orgId });', helper);
    const unspecified = door('await readOptions(ctx, {});', helper);
    const unscoped = door('await readOptions(ctx, { "orgId": args.sample });', helper);
    expect(scoped.orgArgs).toContain("args.orgId [args]");
    expect(scoped.unresolved).toEqual([]);
    expect(unspecified.unresolved).toEqual([]);
    expect(unscoped.unresolved).toContainEqual(expect.stringContaining("organisation passed to readOptions"));
  });

  test.each([
    '({ orgId } = { orgId: args.sample });',
    '[orgId] = [args.sample];',
  ])("a destructured write invalidates the original binding (%s)", (assignment) => {
    const helper = 'async function observe(_ctx: unknown, orgId: Id<"organizations">) { return orgId; }';
    const facts = door(`let orgId = args.orgId; ${assignment} await observe(ctx, orgId);`, helper);
    expect(facts.unresolved).toContainEqual(expect.stringContaining("organisation passed to observe"));
  });

  test("an index callback the checker cannot follow is reported", () => {
    const facts = door('return ctx.db.query("websiteSettings").withIndex("by_org", (q) => { const range = q.eq("orgId", args.orgId); return range; }).first();');
    expect(facts.unresolved).toContainEqual(expect.stringContaining("unresolved index callback"));
  });

  test("a destructured assignment makes a declared handler body unresolved", () => {
    const facts = door('return decide(ctx);', [
      'async function decide(_ctx: unknown) { return true; }',
      'async function fallback(_ctx: unknown) { return false; }',
      '({ decide } = { decide: fallback });',
    ].join("\n"));
    expect(facts.unresolved).toContainEqual(expect.stringContaining("does not identify a fixed function body"));
  });

  test("a callback in a mutable binding cannot stand for a fixed body", () => {
    const facts = door('return decide(ctx);', 'let decide = async (_ctx: unknown) => true;');
    expect(facts.unresolved).toContainEqual(expect.stringContaining("does not identify a fixed function body"));
  });
});

describe("website door census allowlist: registrations, callee choice and validators", () => {
  test.each([
    ["framework builder", 'import { httpActionGeneric as register } from "convex/server";', "register"],
    ["generated builder", 'import { httpAction } from "./_generated/server";', "httpAction"],
    ["namespace import", 'import * as server from "./_generated/server";', "server.httpAction"],
    ["local alias", 'import { httpAction } from "./_generated/server"; const register = httpAction;', "register"],
  ])("an unlisted HTTP registration using the %s is reported", (_case, imports, builder) => {
    const built = build("return 1;", `${imports}\nexport const hook = ${builder}(async () => new Response("ok"));`);
    try {
      expect(unlistedRegistrations(join(built.root, "websites.ts"))).toEqual([
        expect.stringContaining("websites.ts: hook"),
      ]);
    } finally {
      built.cleanup();
    }
  });

  test("an HTTP registration in a delegated handler module is reported", () => {
    const built = build("return 1;", "", {
      "utils/websites/hook.ts": 'import { httpAction } from "../../_generated/server";\nexport const hook = httpAction(async () => new Response("ok"));',
    });
    try {
      expect(unlistedRegistrations(join(built.root, "websites.ts"))).toEqual([
        expect.stringContaining("hook.ts: hook"),
      ]);
    } finally {
      built.cleanup();
    }
  });

  test("the door itself is not an unlisted registration", () => {
    const built = build("return 1;");
    try {
      expect(unlistedRegistrations(join(built.root, "websites.ts"))).toEqual([]);
    } finally {
      built.cleanup();
    }
  });

  test("N12: a callee chosen by a row field through a dispatch table is unresolved", () => {
    const body = 'const settings = await ctx.db.query("websiteSettings").withIndex("by_org", (q) => q.eq("orgId", args.orgId)).unique();\nif (settings) await ({ active: async () => 1, draft: async () => 2 } as any)[settings.status]?.();';
    expect(door(body).unresolved.length).toBeGreaterThan(0);
    expect(door("await (args.flag ? first : second)(ctx);", "async function first(c: any) {}\nasync function second(c: any) {}").unresolved.length).toBeGreaterThan(0);
  });

  test("N09: a write by the id of a global-key row returned by a helper handed an org is unproven", () => {
    const prelude = 'async function findRow(c: any, host: string, orgId: Id<"organizations">) { return await c.db.query("websiteDomains").withIndex("by_domain", (q: any) => q.eq("domain", host)).unique(); }';
    const body = "const row = await findRow(ctx, args.host, args.orgId);\nif (row) await ctx.db.patch(row._id, { isPrimary: false });";
    expect(door(body, prelude).dbGets).toContain("patch row._id [unproven]");
    const safe = 'async function findRow(c: any, host: string, orgId: Id<"organizations">) { const r = await c.db.query("websiteDomains").withIndex("by_domain", (q: any) => q.eq("domain", host)).unique(); if (r && r.orgId !== orgId) throw new Error("x"); return r; }';
    expect(door(body, safe).dbGets).toContain("patch row._id [row]");
  });

  test("V1: optional arguments are read from the validator through its constant, spreads included", () => {
    const prelude = 'import { v } from "convex/values";\nconst base = { host: v.string(), note: v.optional(v.string()) };\nconst extra = { ...base, when: v.optional(v.number()) };';
    const facts = door("return 1;", prelude, {}, "extra");
    expect(facts.optionalArgs.sort()).toEqual(["note", "when"]);
  });
});
