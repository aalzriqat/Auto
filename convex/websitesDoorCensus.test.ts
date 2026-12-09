import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { actionGeneric, internalMutationGeneric, queryGeneric } from "convex/server";
import { describe, expect, test } from "vitest";
import { classOfKind, extractWebsiteDoorFacts, PLATFORM_PRIMITIVES, registeredFunctions, type DoorFacts } from "../test-utils/websiteDoorFacts";
import { findTests } from "../test-utils/websiteDoorTests";
import * as websitesModule from "./websites";
import { COVERAGE, DOOR_MARKERS, EXEMPT, UNBOUND_READ_CHECKED_BY } from "../test-utils/websiteDoorCoverage";
import { WEBSITE_DOOR_TABLE } from "../test-utils/websiteDoorTable";
import { PERMISSIONS } from "./utils/permissions";

/**
 * SCRUM-1126 census (a tripwire, not a behavioural proof).
 *
 * The door table in test-utils/websiteDoorTable.ts is a literal. This file
 * re-derives the same facts from convex/websites.ts, and from every module of its
 * family that a handler delegates to, with the TypeScript compiler. It fails,
 * naming the door and the field, whenever production and the table disagree. The
 * behaviour itself is proven by the cross product in websitesDoorPermissions.test.ts,
 * which is generated from the table.
 */

const productionFacts = extractWebsiteDoorFacts(resolve(process.cwd(), "convex/websites.ts"));

const ORDER_FREE_FIELDS = ["ownedRows", "planGates", "rateLimits", "registrar", "internalCalls", "orgGuards", "unresolved"] as const;
type OrderFreeField = (typeof ORDER_FREE_FIELDS)[number];

/** "<door> | <branch>" and "<door> | read <table>:<index>[<terms>]" for every door of production. */
function doorFacts(facts: DoorFacts[] = productionFacts): Set<string> {
  return new Set(facts.flatMap((door) => [...door.stateGuards.map((guard) => `${door.door} | ${guard}`), ...door.scopedReads.map((read) => `${door.door} | read ${read}`)]));
}

function canonical(facts: DoorFacts) {
  const sorted = (list: string[]) => [...list].sort();
  return {
    kind: facts.kind,
    turnstile: facts.turnstile,
    permissions: facts.permissions.map(sorted).map((set) => JSON.stringify(set)).sort(),
    ...(Object.fromEntries(ORDER_FREE_FIELDS.map((field) => [field, sorted(facts[field])])) as Record<OrderFreeField, string[]>),
  };
}

function differences(door: string): string[] {
  const production = productionFacts.find((facts) => facts.door === door);
  const table = WEBSITE_DOOR_TABLE.find((facts) => facts.door === door);
  if (!production) return [`door "${door}" is in the table but is not a registered function in convex/websites.ts`];
  if (!table) return [`door "${door}" is registered in convex/websites.ts but missing from the door table`];
  const actual = canonical(production);
  const expected = canonical(table);
  return (Object.keys(actual) as Array<keyof typeof actual>)
    .filter((field) => JSON.stringify(actual[field]) !== JSON.stringify(expected[field]))
    .map(
      (field) =>
        `door "${door}" ${field}: production has ${JSON.stringify(actual[field])} but the table has ${JSON.stringify(expected[field])}`,
    );
}

/** Every difference between the functions a module registers and the door table and the source reader. */
function doorSetProblems(moduleExports: Record<string, unknown>): string[] {
  const registered = registeredFunctions(moduleExports);
  const names = registered.map((fn) => fn.name);
  const listed = WEBSITE_DOOR_TABLE.map((facts) => facts.door).sort();
  const read = productionFacts.map((facts) => facts.door).sort();
  const problems = [
    ...names.filter((door) => !listed.includes(door)).map((door) => `door "${door}" is registered by convex/websites but has no row in the door table`),
    ...listed.filter((door) => !names.includes(door)).map((door) => `door "${door}" has a row in the door table but convex/websites does not register it`),
    ...listed.filter((door, index) => listed.indexOf(door) !== index).map((door) => `door "${door}" has more than one row in the door table`),
    ...names.filter((door) => !read.includes(door)).map((door) => `door "${door}" is registered but the source reader found no \`export const ${door} = wrapper({ handler })\` for it, so its conditions were not read`),
    ...read.filter((door) => !names.includes(door)).map((door) => `door "${door}" looks registered in the source but the loaded module does not register it`),
  ];
  for (const fn of registered) {
    const row = WEBSITE_DOOR_TABLE.find((facts) => facts.door === fn.name);
    if (!row) continue;
    const expected = classOfKind(row.kind);
    if (expected.visibility !== fn.visibility || expected.type !== fn.type) {
      problems.push(`door "${fn.name}" is a ${fn.visibility} ${fn.type} at run time but its table row says ${row.kind}`);
    }
  }
  return problems;
}

describe("website door census", () => {
  test("the door table lists exactly the functions the loaded convex/websites module registers", () => {
    // The registered set comes from the module Convex would load, not from reading its source,
    // so a door added through an export list, a config variable, a wrapped registration or a
    // namespace wrapper still has to be in the table.
    expect(doorSetProblems(websitesModule as unknown as Record<string, unknown>).join("\n")).toBe("");
  });

  test("a public query added to the module through an export list turns the census red", () => {
    const leak = queryGeneric({ args: {}, handler: async () => [] });
    const problems = doorSetProblems({ ...(websitesModule as unknown as Record<string, unknown>), leakSettings: leak });
    expect(problems.join("\n")).toContain('door "leakSettings" is registered by convex/websites but has no row in the door table');
    expect(problems.join("\n")).toContain("the source reader found no");
  });

  test("an internal mutation, an action and a query are each seen; plain functions and values are not", () => {
    const seen = registeredFunctions({
      a: queryGeneric({ args: {}, handler: async () => 1 }),
      b: internalMutationGeneric({ args: {}, handler: async () => 1 }),
      c: actionGeneric({ args: {}, handler: async () => 1 }),
      d: async () => 1,
      e: 7,
    });
    expect(seen).toEqual([
      { name: "a", visibility: "public", type: "query" },
      { name: "b", visibility: "internal", type: "mutation" },
      { name: "c", visibility: "public", type: "action" },
    ]);
  });

  test("a table row whose wrapper disagrees with the registered visibility or type turns the census red", () => {
    const exports = websitesModule as unknown as Record<string, unknown>;
    const asPublicQuery = { ...exports, createPublicLead: queryGeneric({ args: {}, handler: async () => [] }) };
    expect(doorSetProblems(asPublicQuery).join("\n")).toContain('door "createPublicLead" is a public query at run time but its table row says internalMutation');
  });

  for (const door of WEBSITE_DOOR_TABLE.map((facts) => facts.door)) {
    test(`census: ${door} conditions in production match the door table`, () => {
      expect(differences(door).join("\n"), `Door table out of date for "${door}"`).toBe("");
    });
  }

  test("every call a door makes into its module family resolves to a body that was read", () => {
    const unresolved = productionFacts.flatMap((facts) => facts.unresolved.map((call) => `door "${facts.door}": ${call}`));
    expect(unresolved.join("\n"), "a delegated handler body could not be found, so its facts would be empty").toBe("");
  });

  test("every permission the table names is a real PERMISSIONS value", () => {
    const real = new Set<string>(Object.values(PERMISSIONS));
    const unknown = WEBSITE_DOOR_TABLE.flatMap((facts) =>
      facts.permissions.flat().filter((permission) => !real.has(permission)).map((p) => `${facts.door}: ${p}`),
    );
    expect(unknown).toEqual([]);
  });

  test("every branch and every table read of every door is covered by a named test of that door or exempted with a reason", () => {
    const facts = doorFacts();
    const declared = new Set([...COVERAGE.keys(), ...EXEMPT.keys()]);
    const undeclared = [...facts].filter((key) => !declared.has(key)).map((key) => `${key}: no test of this door and no exemption`);
    const stale = [...declared].filter((key) => !facts.has(key)).map((key) => `${key}: declared but the door no longer has this branch or read`);
    const both = [...COVERAGE.keys()].filter((key) => EXEMPT.has(key)).map((key) => `${key}: both covered and exempt`);
    expect([...undeclared, ...stale, ...both].join("\n")).toBe("");
  });

  test("every credited test still exists, drives the door it is credited to, and every exemption has a reason", () => {
    const problems: string[] = [];
    for (const [key, proofs] of COVERAGE) {
      const door = key.split(" | ")[0];
      for (const { file, title, marker } of proofs) {
        const matching = findTests(readFileSync(resolve(process.cwd(), file), "utf8")).filter((found) => found.title === title);
        if (matching.length !== 1) {
          problems.push(`${key}: ${matching.length} tests are titled exactly "${title}" in ${file} (need one)`);
          continue;
        }
        const [{ body, disabled }] = matching;
        if (disabled) problems.push(`${key}: the test "${title}" is skipped, todo or conditional, so it proves nothing`);
        const markers = marker ? [marker] : (DOOR_MARKERS[door] ?? [`api.websites.${door}`]);
        if (!markers.some((candidate) => body.includes(candidate))) {
          problems.push(`${key}: the test "${title}" never calls ${door} (looked for ${markers.join(" or ")})`);
        }
      }
    }
    for (const [key, reason] of EXEMPT) if (reason.trim().length < 20) problems.push(`${key}: exemption has no written reason`);
    expect(problems.join("\n")).toBe("");
  });

  test("every table read is bound to one dealership, or names the branch that compares the row's dealership", () => {
    const problems: string[] = [];
    const seen = new Set<string>();
    for (const door of productionFacts) {
      for (const read of door.scopedReads) {
        const key = `${door.door} | read ${read}`;
        const terms = read.slice(read.indexOf("[") + 1, -1).split(",");
        if (terms.includes("orgId") || terms.includes("websiteSettingsId")) continue;
        seen.add(key);
        const checkedBy = UNBOUND_READ_CHECKED_BY[key];
        const branches = [...door.stateGuards, ...door.orgGuards];
        if (!checkedBy) problems.push(`${key}: read has no dealership term (orgId or websiteSettingsId) and no declared check`);
        else if (!branches.some((branch) => branch.includes(checkedBy))) problems.push(`${key}: the declared check "${checkedBy}" is not a branch of this door`);
      }
    }
    for (const key of Object.keys(UNBOUND_READ_CHECKED_BY)) if (!seen.has(key)) problems.push(`${key}: declared as unbound but the door has no such read`);
    expect(problems.join("\n")).toBe("");
  });

  test("only resolveDomain and submitPublicLead are callable by a visitor with no sign-in", () => {
    // A public (non-internal) function that names no requireTenantAuth permission
    // is open to anyone. A new one must be added here on purpose.
    const open = productionFacts
      .filter((facts) => !facts.kind.startsWith("internal") && facts.permissions.length === 0)
      .map((facts) => facts.door)
      .sort();
    expect(open).toEqual(["resolveDomain", "submitPublicLead"]);
  });

  test("only resolveOrgIdForHost and createPublicLead are registered as internal functions", () => {
    const internal = productionFacts
      .filter((facts) => facts.kind.startsWith("internal"))
      .map((facts) => facts.door)
      .sort();
    expect(internal).toEqual(["createPublicLead", "resolveOrgIdForHost"]);
  });

  test("every door that checks a permission also names a plan gate, except the read of the blocklist", () => {
    // listLeadBlocklist has no plan gate at main (reads only the org's own rows). A
    // new permission-checked door without a gate must be added here on purpose.
    const ungated = productionFacts
      .filter((facts) => facts.permissions.length > 0 && facts.planGates.length === 0)
      .map((facts) => facts.door);
    expect(ungated).toEqual(["listLeadBlocklist"]);
  });
});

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
  const GATES = `import { publishHandler } from "./draftHandlers";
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
export const probe = mutation({ args: {}, handler: async (ctx, args) => {
${handler}
} });
`,
      ...extra,
    });
    return first;
  };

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
