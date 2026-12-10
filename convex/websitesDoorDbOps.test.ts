import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { extractWebsiteDoorFacts, type DoorFacts } from "../test-utils/websiteDoorFacts";

/**
 * SCRUM-1126 round 5 (B2): fixtures for the database-access facts of the census extractor
 * (test-utils/websiteDoorDbOps.ts). A write or a get by an id that no row of the function and no
 * ownership check vouches for is reported, and every way of hiding `ctx.db` from the census is
 * reported as unresolved, so none of them can slip through the extractor green.
 */
function door(body: string, prelude = ""): DoorFacts {
  const root = mkdtempSync(join(tmpdir(), "website-door-dbops-"));
  try {
    writeFileSync(
      join(root, "websites.ts"),
      `import { mutation } from "./functions";\nimport { requireOwnedRow } from "./utils/tenancy";\n${prelude}\nexport const probe = mutation({ args: {}, handler: async (ctx, args) => {\n${body}\n} });\n`,
    );
    return extractWebsiteDoorFacts(join(root, "websites.ts"))[0];
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("website door extractor: database writes and handle use", () => {
  test("a patch, replace or delete is a fact with where its id comes from", () => {
    const facts = door(
      [
        'const row = await ctx.db.query("customers").withIndex("by_org", (q) => q.eq("orgId", args.orgId)).first();',
        "if (row) await ctx.db.patch(row._id, { x: 1 });",
        "await ctx.db.replace(args.rowId, { x: 1 });",
        "await ctx.db.delete(args.rowId);",
        "await requireOwnedRow(ctx, args.orgId, 'customers', args.ownedId, 'no');",
        "await ctx.db.delete(args.ownedId);",
      ].join("\n"),
    );
    expect([...facts.dbGets].sort()).toEqual(["delete args.ownedId [owned]", "delete args.rowId [unproven]", "patch row._id [row]", "replace args.rowId [unproven]"]);
  });

  test("a loop over caller-supplied values deleting each is an unproven write (branchless S01)", () => {
    const facts = door("for (const dropId of Object.values(Object((args as any).drops))) await ctx.db.delete(dropId as any);");
    expect(facts.dbGets).toEqual(["delete dropId as any [unproven]"]);
  });

  test("a patch of a caller-supplied value read out of a parameter is unproven (S11)", () => {
    const facts = door("await ctx.db.patch(((args as any).section.configJson as any)?.peek, { enabled: true });");
    expect(facts.dbGets.some((entry) => entry.endsWith("[unproven]"))).toBe(true);
  });

  test("an insert records the org it files the row under, looking through a local payload", () => {
    const facts = door(
      [
        'await ctx.db.insert("customers", { orgId: args.orgId, name: "x" });',
        'const payload = { orgId: args.other, name: "y" };',
        'await ctx.db.insert("customers", payload);',
        'await ctx.db.insert("customers", { name: "z" });',
      ].join("\n"),
    );
    expect([...facts.dbGets].sort()).toEqual(["insert customers [orgId=args.orgId]", "insert customers [orgId=args.other]", "insert customers [orgId=none]"]);
  });

  test.each([
    ["an alias of ctx.db", "const store = ctx.db; await store.get(args.id);"],
    ["an alias of ctx.db used for a write", "const store = ctx.db; await store.delete(args.id);"],
    ["ctx.db.get.call", "await ctx.db.get.call(ctx.db, args.id);"],
    ["ctx.db.patch.apply", "await ctx.db.patch.apply(ctx.db, [args.id, { x: 1 }]);"],
    ["bracket access", 'await (ctx.db as any)["delete"](args.id);'],
    ["a destructured db", "const { db } = ctx; await db.delete(args.id);"],
    ["an alias of ctx", "const c = ctx; await c.db.delete(args.id);"],
    ["ctx.db handed to a function", "await ((d: any) => d.delete(args.id))(ctx.db);"],
    ["a stored method reference", "const del = ctx.db.delete; await del(args.id);"],
  ])("%s is reported as unresolved, never silently ignored", (_label, body) => {
    const facts = door(body);
    expect(facts.unresolved.length, body).toBeGreaterThan(0);
  });

  test("a scheduled call to a registered function is a fact, like a direct run", () => {
    const facts = door("await ctx.scheduler.runAfter(0, internal.websites.createPublicLead, { host: 'x' });");
    expect(facts.internalCalls).toEqual(["scheduler:createPublicLead"]);
  });

  test("ctx members used as values are unresolved", () => {
    expect(door("const s = ctx.scheduler; await s.runAfter(0, internal.websites.x, {});").unresolved.length).toBeGreaterThan(0);
    expect(door("const run = ctx.runMutation; await run(internal.websites.x, {});").unresolved.length).toBeGreaterThan(0);
  });

  test("an outside function handed to another function by name is unresolved, wherever it is named", () => {
    const facts = door("await withCtx(ctx, requireAuth);", 'import { requireAuth } from "./utils/tenancy";\nasync function withCtx(ctx: any, fn: any) { return await fn(ctx); }');
    expect(facts.unresolved.join("\n")).toContain("requireAuth");
  });

  test("a write by the id of a row read through a global key is unproven unless its org is compared", () => {
    const global = door('const row = await ctx.db.query("websiteDomains").withIndex("by_domain", (q) => q.eq("domain", args.host)).unique();\nif (row) await ctx.db.patch(row._id, { x: 1 });');
    expect(global.dbGets).toEqual(["patch row._id [unproven]"]);
    const compared = door('const row = await ctx.db.query("websiteDomains").withIndex("by_domain", (q) => q.eq("domain", args.host)).unique();\nif (row && row.orgId !== args.orgId) throw new Error("x");\nif (row) await ctx.db.patch(row._id, { x: 1 });');
    expect(compared.dbGets).toEqual(["patch row._id [row]"]);
  });

  test("direct get, patch, replace, delete, insert and query calls on ctx.db report nothing", () => {
    const facts = door(
      [
        "await ctx.db.get(args.orgId);",
        'await ctx.db.insert("customers", { orgId: args.orgId });',
        'await ctx.db.query("customers").withIndex("by_org", (q) => q.eq("orgId", args.orgId)).collect();',
      ].join("\n"),
    );
    expect(facts.unresolved).toEqual([]);
  });
});
