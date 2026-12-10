import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { authFirstProblems, extractWebsiteDoorFacts, PLATFORM_PRIMITIVES, type DoorFacts } from "../test-utils/websiteDoorFacts";
import { PERMISSIONS } from "./utils/permissions";

/**
 * SCRUM-1126: fixtures for the census extractor (test-utils/websiteDoorFacts.ts). Each test writes a
 * small module tree to a temp folder and asserts which facts, or which unresolved reports, the
 * extractor produces, so a shape the census cannot read fails closed (ADR 2026-12-09 a, b, c).
 */

/** Writes a tree of modules to a temp folder and reads the doors of its websites.ts. */
function withTree(files: Record<string, string>): DoorFacts[] {
  const root = mkdtempSync(join(tmpdir(), "website-door-extractor-"));
  try {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(join(root, name, ".."), { recursive: true });
      writeFileSync(join(root, name), text);
    }
    return extractWebsiteDoorFacts(join(root, "websites.ts"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("website door extractor: handlers delegated to other modules", () => {
  const ENTRY = `import { mutation } from "./functions";
import { publishHandler } from "./utils/websites/draftHandlers";
export const publish = mutation({ args: {}, handler: async (ctx, args) => publishHandler(ctx, args) });
`;
  const HANDLERS = `import { requireTenantAuth } from "../tenancy";
import { sharedGate } from "./gates";
export async function publishHandler(ctx: any, args: any) {
  await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.WEBSITE_PUBLISH]);
  await sharedGate(ctx, args);
  const settings = args.settings;
  if (settings.verified) return publishHandler(ctx, args);
}
`;
  const GATES = `import { requireFeature } from "../../subscriptions";
import { publishHandler } from "./draftHandlers";
export async function sharedGate(ctx: any, args: any) {
  await requireFeature(ctx, args.orgId, "websiteBuilder");
  if (row.status !== "active") await publishHandler(ctx, args);
}
`;

  test("a handler moved to a module of the family keeps its permission, plan gate and branches, across a cycle", () => {
    const [door] = withTree({
      "websites.ts": ENTRY,
      "utils/websites/draftHandlers.ts": HANDLERS,
      "utils/websites/gates.ts": GATES,
    });
    expect(door.permissions).toEqual([["website.publish"]]);
    expect(door.planGates).toEqual(["require:websiteBuilder"]);
    expect([...door.stateGuards].sort()).toEqual(["row.status", "settings.verified"]);
    expect(door.unresolved).toEqual([]);
  });

  test("a delegated handler whose module is missing is reported, not read as an empty door", () => {
    const [door] = withTree({ "websites.ts": ENTRY });
    expect(door.permissions).toEqual([]);
    expect(door.unresolved.join("\n")).toContain("publishHandler");
  });

  test("a delegated handler whose module lacks the function is reported", () => {
    const [door] = withTree({ "websites.ts": ENTRY, "utils/websites/draftHandlers.ts": "export const other = 1;\n" });
    expect(door.unresolved.join("\n")).toContain("publishHandler not found in ./utils/websites/draftHandlers");
  });
});

describe("website door extractor: the shapes a branch or a read can take", () => {
  const door = (handler: string, extra: Record<string, string> = {}): DoorFacts => {
    const [first] = withTree({
      "websites.ts": `import { mutation } from "./functions";
import { requireOwnedRow } from "./utils/tenancy";
export const probe = mutation({ args: {}, handler: async (ctx, args) => {
${handler}
} });
`,
      ...extra,
    });
    return first;
  };

  test("a comparison stored in a const before it is tested is still a branch", () => {
    const facts = door('const row = await ctx.db.get(args.id); const gone = row.status !== "active"; if (gone) throw new Error("off");');
    expect(facts.stateGuards).toContain("row.status");
  });

  test("a boolean a helper returns is a branch, wherever its caller tests it", () => {
    const facts = door(
      'const row = await ctx.db.get(args.id); if (isOff(row)) throw new Error("off");',
      { "utils/websites/helpers.ts": "" },
    ).stateGuards;
    expect(facts).toContain("row");
    const [helper] = withTree({
      "websites.ts": `import { mutation } from "./functions";
function isOff(row: any) { return row.status === "off" && !row.verified; }
export const probe = mutation({ args: {}, handler: async (ctx, args) => { const row = await ctx.db.get(args.id); if (isOff(row)) throw new Error("off"); } });
`,
    });
    expect([...helper.stateGuards].sort()).toEqual(["row", "row.status", "row.verified"]);
  });

  test("a .filter chained after an index is part of the read, so adding one changes the fact", () => {
    const plain = door('await ctx.db.query("customers").withIndex("by_org", (q) => q.eq("orgId", args.orgId)).collect();');
    const filtered = door('await ctx.db.query("customers").withIndex("by_org", (q) => q.eq("orgId", args.orgId)).filter((q) => q.eq(q.field("x"), 1)).collect();');
    expect(plain.scopedReads).toEqual(["customers:by_org[orgId]"]);
    expect(filtered.scopedReads).toEqual(["customers:by_org[orgId]+filter"]);
  });

  test("an orgId index term bound to anything but the org itself is reported", () => {
    const facts = door('await ctx.db.query("customers").withIndex("by_org", (q) => q.eq("orgId", (args as any).other ?? args.orgId)).collect();');
    expect(facts.unresolved.join("\n")).toContain("the orgId term is bound to");
    expect(door('await ctx.db.query("customers").withIndex("by_org", (q) => q.eq("orgId", args.orgId)).collect();').unresolved).toEqual([]);
  });

  test("a branch on the caller's own argument is a fact", () => {
    expect(door("if (args.dryRun) return;").stateGuards).toContain("args.dryRun");
  });

  test("every ctx.db.get of a caller-supplied id is a fact with its proof", () => {
    const facts = door(
      'const a = await ctx.db.get(args.rowId); const b = await ctx.db.get(args.otherId); if (b.orgId !== args.orgId) throw new Error("x"); await requireOwnedRow(ctx, args.orgId, "customers", args.thirdId, "no"); const c = await ctx.db.get(args.thirdId);',
    );
    expect([...facts.dbGets].sort()).toEqual(["args.otherId [compared]", "args.rowId [unproven]", "args.thirdId [owned]"]);
  });

  test("an element access on a document is a branch (sections[formSectionKey] === false)", () => {
    const facts = door('const sections = await ctx.db.get(args.id); if (sections[formSectionKey] === false) throw new Error("off");');
    expect(facts.stateGuards).toContain("sections[formSectionKey]");
  });

  test("a bare check of a document local is a branch (!membership, !vehicle)", () => {
    const facts = door('const membership = await ctx.db.get(args.id); if (!membership) throw new Error("no");\nconst vehicle = await ctx.db.get(args.v); if (!vehicle) throw new Error("no");');
    expect([...facts.stateGuards].sort()).toEqual(["membership", "vehicle"]);
  });

  test("a bare check of a name destructured from a document is a branch on that field", () => {
    const facts = door('const settings = await ctx.db.get(args.id); const { status } = settings; if (status !== "active") throw new Error("off");');
    expect(facts.stateGuards).toContain("settings.status");
  });

  test("a bare identifier that is not a document (caller input, a counter) is not a branch", () => {
    const facts = door("const limit = args.limit; if (limit > 3) throw new Error(\"big\");");
    expect(facts.stateGuards).toEqual([]);
  });

  test("a table read through withIndex is a fact with its table, index and equality terms", () => {
    const facts = door('await ctx.db.query("customers").withIndex("by_org_email", (q) => q.eq("orgId", args.orgId).eq("email", args.email)).first();');
    expect(facts.scopedReads).toEqual(["customers:by_org_email[email,orgId]"]);
  });

  test("a table read with no index is a fact marked unindexed", () => {
    const facts = door('await ctx.db.query("customers").filter((q) => q.eq(q.field("email"), args.email)).first();');
    expect(facts.scopedReads).toEqual(["customers:unindexed"]);
  });

  test("a read whose index names no orgId is visible as a read with no dealership term", () => {
    const facts = door('await ctx.db.query("websiteDomains").withIndex("by_domain", (q) => q.eq("domain", args.host)).unique();');
    expect(facts.scopedReads).toEqual(["websiteDomains:by_domain[domain]"]);
  });

  test("a branch read through a local alias or a cast is recorded under the document it reads", () => {
    const alias = door('const settings = await ctx.db.get(args.id); const s = settings; if (s.status !== "active") throw new Error("off");');
    expect(alias.stateGuards).toEqual(["settings.status"]);
    const cast = door('const settings = await ctx.db.get(args.id); const verified = (settings as any).verified; if (!verified) throw new Error("off");');
    expect(cast.stateGuards).toEqual(["settings.verified"]);
    const field = door('const settings = await ctx.db.get(args.id); const st = settings?.status; if (st === "disabled") throw new Error("off");');
    expect(field.stateGuards).toEqual(["settings.status"]);
    const viaDestructure = door('const settings = await ctx.db.get(args.id); const { status: current } = settings as any; if (current !== "active") throw new Error("off");');
    expect(viaDestructure.stateGuards).toEqual(["settings.status"]);
  });

  test("a branch the code adds through an alias is a new census fact, so it needs a test or an exemption", () => {
    const before = door('const settings = await ctx.db.get(args.id); if (settings.status !== "active") throw new Error("off");');
    const after = door('const settings = await ctx.db.get(args.id); const flag = (settings as any).verified; if (settings.status !== "active" && !flag) throw new Error("off");');
    expect(before.stateGuards).toEqual(["settings.status"]);
    expect([...after.stateGuards].sort()).toEqual(["settings.status", "settings.verified"]);
  });

  test("a call to a module outside the website family is followed or reported, never skipped", () => {
    const entry = (body: string, imports: string) => `import { mutation } from "./functions";
${imports}
export const probe = mutation({ args: {}, handler: async (ctx, args) => { ${body} } });
`;
    const outside = { "utils/other.ts": "export async function sneaky() {}\nexport default async function other() {}\nexport const handlers = { run: async () => {} };\n" };
    const named = withTree({ "websites.ts": entry("await sneaky(ctx, args);", 'import { sneaky } from "./utils/other";'), ...outside })[0];
    expect(named.unresolved.join("\n")).toContain("utils/other#sneaky is outside the website modules and is not a listed platform primitive");
    const ns = withTree({ "websites.ts": entry("await helpers.sneaky(ctx, args);", 'import * as helpers from "./utils/other";'), ...outside })[0];
    expect(ns.unresolved.join("\n")).toContain("namespace import");
    const dflt = withTree({ "websites.ts": entry("await other(ctx, args);", 'import other from "./utils/other";'), ...outside })[0];
    expect(dflt.unresolved.join("\n")).toContain("default import");
    const objectOfHandlers = withTree({ "websites.ts": entry("await handlers.run(ctx, args);", 'import { handlers } from "./utils/other";'), ...outside })[0];
    expect(objectOfHandlers.unresolved.join("\n")).toContain("utils/other#handlers is outside the website modules");
    const elsewhere = withTree({ "websites.ts": entry("await sneaky(ctx, args);", 'import { sneaky } from "../outsideConvex/elsewhere";') })[0];
    expect(elsewhere.unresolved.join("\n")).toContain("../outsideConvex/elsewhere#sneaky");
  });

  test("a platform primitive stays unfollowed, and every one is listed with a reason", () => {
    const [facts] = withTree({
      "websites.ts": `import { mutation } from "./functions";
import { requireTenantAuth } from "./utils/tenancy";
import { requireFeature } from "./subscriptions";
export const probe = mutation({ args: {}, handler: async (ctx, args) => {
  await requireTenantAuth(ctx, args.orgId, ["website.view"]);
  await requireFeature(ctx, args.orgId, "websiteBuilder");
} });
`,
    });
    expect(facts.unresolved).toEqual([]);
    expect(facts.planGates).toEqual(["require:websiteBuilder"]);
    for (const [key, reason] of Object.entries(PLATFORM_PRIMITIVES)) expect(reason.trim().length, `${key} has no reason`).toBeGreaterThan(10);
  });

  test("a function that shadows a platform primitive's name is reported", () => {
    const [facts] = withTree({
      "websites.ts": `import { mutation } from "./functions";
async function requireFeature(ctx: any, orgId: any, gate: string) {}
export const probe = mutation({ args: {}, handler: async (ctx, args) => { await requireFeature(ctx, args.orgId, "websiteBuilder"); } });
`,
    });
    expect(facts.unresolved.join("\n")).toContain("shadows the platform primitive");
  });

  test("a handler that is neither inline nor a named function is reported", () => {
    const [facts] = withTree({
      "websites.ts": `import { mutation } from "./functions";
import * as helpers from "./utils/websites/helpers";
export const probe = mutation({ args: {}, handler: helpers.run });
`,
      "utils/websites/helpers.ts": "export async function run() {}\n",
    });
    expect(facts.unresolved.join("\n")).toContain("handler: helpers.run is neither an inline function nor a named function");
  });

  test("a function passed by name is followed like a call", () => {
    const [facts] = withTree({
      "websites.ts": `import { mutation } from "./functions";
async function guard(row: any) { if (row.archived) throw new Error("gone"); }
export const probe = mutation({ args: {}, handler: async (ctx, args) => { const rows = await ctx.db.query("customers").collect(); rows.forEach(guard); } });
`,
    });
    expect(facts.stateGuards).toContain("row.archived");
  });

  test("a namespace import or a default import from the family is reported, never skipped", () => {
    const entryNs = `import { mutation } from "./functions";
import * as helpers from "./utils/websites/helpers";
export const probe = mutation({ args: {}, handler: async (ctx, args) => { await helpers.inner(ctx, args); } });
`;
    const [namespace] = withTree({ "websites.ts": entryNs, "utils/websites/helpers.ts": "export async function inner() {}\n" });
    expect(namespace.unresolved.join("\n")).toContain("namespace import");
    const entry = `import { mutation } from "./functions";
import inner from "./utils/websites/inner";
export const probe = mutation({ args: {}, handler: async (ctx, args) => { await inner(ctx, args); } });
`;
    const [fromDefault] = withTree({ "websites.ts": entry, "utils/websites/inner.ts": "export default async function inner() {}\n" });
    expect(fromDefault.unresolved.join("\n")).toContain("default import");
  });
});

describe("website door extractor: a function named other than as a direct call is never skipped (ADR 2026-12-09 c)", () => {
  const probe = (handler: string, preamble = "", extra: Record<string, string> = {}): DoorFacts => {
    const [first] = withTree({
      "websites.ts": `import { mutation } from "./functions";
${preamble}
async function helper(ctx: any) { await ctx.db.query("customers").collect(); }
async function other(ctx: any) { await ctx.db.query("leads").collect(); }
export const probe = mutation({ args: {}, handler: async (ctx, args) => {
${handler}
} });
`,
      ...extra,
    });
    return first;
  };

  test("a direct call and a direct call argument stay resolved", () => {
    expect(probe("await helper(ctx); [1].forEach(other);").unresolved).toEqual([]);
  });

  test.each([
    ["a local alias", "const f = helper; await f(ctx);"],
    ["a local object of handlers", "const handlers = { x: helper }; await handlers.x(ctx);"],
    ["a conditional callee", "await (args.flag ? helper : other)(ctx);"],
    ["a returned function", "return helper;"],
    ["an array of functions", "for (const fn of [helper, other]) await fn(ctx);"],
  ])("%s is reported", (_name, handler) => {
    expect(probe(handler).unresolved.join("\n")).toMatch(/used as a value/);
  });

  test("a class declared in the family is reported, because its methods cannot be followed by name", () => {
    const facts = probe("await helper(ctx);", 'class Worker { async run(ctx: any) { await ctx.db.query("customers").collect(); } }');
    expect(facts.unresolved.join("\n")).toContain("declares a class");
  });

  test("a namespace binding destructured before the call is reported", () => {
    const facts = probe(
      "const { inner } = helpers; await inner(ctx);",
      'import * as helpers from "./utils/websites/helpers";',
      { "utils/websites/helpers.ts": 'export async function inner(ctx: any) { await ctx.db.query("customers").collect(); }\n' },
    );
    expect(facts.unresolved.join("\n")).toMatch(/namespace import|used as a value/);
  });

  test("a method of a top-level object of functions is reported", () => {
    const facts = probe("await STEPS.check(args);", 'const STEPS = { check: async (s: any) => { if (s.locked) throw new Error("locked"); } };');
    expect(facts.unresolved.join("\n")).toContain("STEPS.check");
  });

  test("a dynamic import and a static method of a class in the family are reported", () => {
    expect(probe('const m = await import("./utils/websites/helpers"); await m.inner(ctx);').unresolved.join("\n")).toContain("dynamic import");
    const facts = probe(
      "await Util.run(ctx);",
      'import { Util } from "./utils/websites/helpers";',
      { "utils/websites/helpers.ts": 'export class Util { static async run(ctx: any) { await ctx.db.query("customers").collect(); } }\n' },
    );
    expect(facts.unresolved.join("\n")).toMatch(/declares a class|not found/);
  });

  test("a platform constant read as a value is not reported", () => {
    expect(probe("const p = PERMISSIONS.X; await helper(ctx);", 'import { PERMISSIONS } from "./utils/permissions";').unresolved).toEqual([]);
  });
});

describe("website door extractor: what a door runs first (ADR 2026-12-09 a)", () => {
  const order = (handler: string): string[] => {
    const [facts] = withTree({
      "websites.ts": `import { mutation } from "./functions";
import { requireTenantAuth } from "./utils/tenancy";
import { requireFeature } from "./utils/subscriptionFeatures";
export const probe = mutation({ args: {}, handler: async (ctx, args) => {
${handler}
} });
`,
    });
    facts.permissions = [["website.manage"]];
    facts.planGates = ["require:websiteBuilder"];
    return authFirstProblems(facts);
  };
  const GOOD = `await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.WEBSITE_MANAGE]);
await requireFeature(ctx, args.orgId, "websiteBuilder");
const row = await ctx.db.get(args.id);`;

  test("auth, then plan gate, then data is accepted", () => {
    expect(order(GOOD)).toEqual([]);
  });

  test("argument normalisation before auth is accepted", () => {
    expect(order(`const slug = normalizeText(args.slug, "Slug", 10);\n${GOOD}`)).toEqual([]);
  });

  test("a sections-only fast path ahead of auth is reported, naming the door", () => {
    const fast = `if (args.sections && Object.keys(args).length === 2) { const current = await ctx.db.get(args.id); await ctx.db.patch(current._id, {}); return current._id; }\n${GOOD}`;
    expect(order(fast).join("\n")).toContain('door "probe"');
  });

  test("a read before auth is reported", () => {
    expect(order(`const row = await ctx.db.get(args.id);\n${GOOD}`).join("\n")).toContain('door "probe"');
  });

  test("auth only in an else branch is reported", () => {
    const branch = `if (args.fast) { await ctx.db.patch(args.id, {}); } else { await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.WEBSITE_MANAGE]); }
await requireFeature(ctx, args.orgId, "websiteBuilder");`;
    expect(order(branch).join("\n")).toContain('door "probe"');
  });

  test("a bare early return before auth is reported", () => {
    expect(order(`if (args.skip) return null;\n${GOOD}`).join("\n")).toContain('door "probe"');
  });

  test("a plan gate placed after a read is reported", () => {
    const late = `await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.WEBSITE_MANAGE]);
const row = await ctx.db.get(args.id);
await requireFeature(ctx, args.orgId, "websiteBuilder");`;
    expect(order(late).join("\n")).toContain("not the plan gate");
  });

  test("a handler wrapped whole in a try block is read through it", () => {
    expect(order(`try {\n${GOOD}\n} catch (error) { console.error(error); return { success: false }; }`)).toEqual([]);
  });
});
