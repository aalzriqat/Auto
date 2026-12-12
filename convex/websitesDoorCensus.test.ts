import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { actionGeneric, httpActionGeneric, internalMutationGeneric, queryGeneric } from "convex/server";
import { describe, expect, test } from "vitest";
import { authFirstProblems, classOfKind, extractWebsiteDoorFacts, registeredFunctions, unlistedRegistrations, type DoorFacts } from "../test-utils/websiteDoorFacts";
import { findTests } from "../test-utils/websiteDoorTests";
import * as websitesModule from "./websites";
import { COVERAGE, DOOR_MARKERS, EXEMPT, PROJECTION_DOORS, UNBOUND_READ_CHECKED_BY } from "../test-utils/websiteDoorCoverage";
import { DRIVERS } from "../test-utils/websiteDoorDrivers";
import { OWNER, seedWebsiteCell } from "../test-utils/websiteDoorFixture";
import { UNPROVEN_GET_REASONS, WEBSITE_DOOR_TABLE } from "../test-utils/websiteDoorTable";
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

const ORDER_FREE_FIELDS = ["ownedRows", "planGates", "rateLimits", "registrar", "internalCalls", "orgGuards", "dbGets", "orgArgs", "unresolved"] as const;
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

/**
 * The statements each door without a permission check runs first, as the extractor labels them. `plan` is the
 * plan check, `effect` a statement that touches ctx, `pure` argument normalisation.
 */
const PUBLIC_FIRST_CHECKS: Record<string, string[]> = {
  // Normalise, require a fingerprint, verify Turnstile, then the rate limit: all before the mutation runs.
  submitPublicLead: ["pure", "control", "turnstile", "rate"],
  // The only read before the plan check is the host's own domain row, which names the dealership to check.
  resolveDomain: ["pure", "effect", "control", "plan"],
  // Internal: reads the host's domain row and nothing else.
  resolveOrgIdForHost: ["pure", "effect", "control"],
  // Normalise, read the host's domain row, refuse an unknown one, record an unsupported form, then the plan check.
  createPublicLead: ["pure", "pure", "pure", "pure", "control", "effect", "control", "effect", "plan"],
};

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
      f: httpActionGeneric(async () => new Response(null)),
    });
    expect(seen).toEqual([
      { name: "a", visibility: "public", type: "query" },
      { name: "b", visibility: "internal", type: "mutation" },
      { name: "c", visibility: "public", type: "action" },
      { name: "f", visibility: "public", type: "httpAction" },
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

  test("every gated door checks permission, then the plan gate, before any read or write (ADR 2026-12-09 a)", () => {
    expect(productionFacts.flatMap((facts) => authFirstProblems(facts)).join("\n")).toBe("");
  });

  test("the public doors state their own first checks: Turnstile and the rate limit before any write, the plan check before any data", () => {
    const actual = Object.fromEntries(productionFacts.filter((facts) => PUBLIC_FIRST_CHECKS[facts.door]).map((facts) => [facts.door, facts.order.slice(0, PUBLIC_FIRST_CHECKS[facts.door].length).join(",")]));
    const expected = Object.fromEntries(Object.entries(PUBLIC_FIRST_CHECKS).map(([door, labels]) => [door, labels.join(",")]));
    expect(actual).toEqual(expected);
    const ungated = productionFacts.filter((facts) => facts.permissions.length === 0 && !PUBLIC_FIRST_CHECKS[facts.door]).map((facts) => facts.door);
    expect(ungated, "a door with no permission check must declare its first checks").toEqual([]);
  });

  test("the loop lists of the looped tests are the doors production runs the projection for", () => {
    const projecting = productionFacts.filter((facts) => facts.scopedReads.includes("vehicles:by_org_status[orgId,status]")).map((facts) => facts.door);
    expect([...PROJECTION_DOORS].sort()).toEqual(projecting.sort());
  });

  test("every ctx.db.get of an id is proven to be the org's, or carries a written reason in the table (ADR 2026-12-09 b)", () => {
    const unproven = WEBSITE_DOOR_TABLE.flatMap((facts) => facts.dbGets.filter((entry) => entry.endsWith("[unproven]")).map((entry) => `${facts.door} | ${entry}`));
    expect(unproven.sort()).toEqual(Object.keys(UNPROVEN_GET_REASONS).sort());
    for (const [entry, reason] of Object.entries(UNPROVEN_GET_REASONS)) expect(reason.length, entry).toBeGreaterThan(20);
  });

  test("every write by id acts on a row the function read or an owned row, and every insert files its row under the caller's org or the domain's org (round 5, B2)", () => {
    const writes = WEBSITE_DOOR_TABLE.flatMap((facts) => facts.dbGets.filter((entry) => /^(patch|replace|delete) /.test(entry)).map((entry) => `${facts.door} | ${entry}`));
    const badWrites = writes.filter((entry) => !/\[(row|owned|org|compared)\]$/.test(entry));
    expect(badWrites, "a write by an id the function neither read under org scope nor proved owned needs an ownership proof").toEqual([]);
    const inserts = WEBSITE_DOOR_TABLE.flatMap((facts) => facts.dbGets.filter((entry) => entry.startsWith("insert ")).map((entry) => `${facts.door} | ${entry}`));
    const badInserts = inserts.filter((entry) => !/\[orgId=(args\.orgId( as Id<"organizations">)?|orgId|domain\.orgId)\]$/.test(entry));
    expect(badInserts, "an insert must file the row under the org the caller was authorised for, or the org of the domain the public host resolved to").toEqual([]);
    expect(writes.length).toBeGreaterThan(0);
    expect(inserts.length).toBeGreaterThan(0);
  });

  test("a door with optional arguments has driver variants, including one with every optional argument filled (round 5 B2, round 6 V1)", async () => {
    // The optional arguments come from the validator through the checker, so `args: someConst`, spreads and `v.object` count.

    const source = await seedWebsiteCell(import.meta.glob("./**/*.*s"), { caller: OWNER, bootstrap: false });
    const calls: Array<Record<string, unknown> | undefined> = [];
    const intercepted = new Error("Website driver call captured");
    const capture = async (_reference: unknown, args?: Record<string, unknown>): Promise<never> => {
      calls.push(args);
      throw intercepted;
    };
    const cell = { ...source, as: { query: capture, mutation: capture, action: capture } };
    const problems: string[] = [];
    for (const facts of productionFacts) {
      if (facts.permissions.length === 0) continue;
      const optional = facts.optionalArgs;
      if (optional.length === 0) continue;
      const variants = Object.keys(DRIVERS[facts.door]?.variants ?? {});
      const filled = DRIVERS[facts.door]?.variants?.["every optional argument filled"];
      if (!filled) problems.push(`${facts.door}: ${optional.length} optional arguments but no "every optional argument filled" variant`);
      if (filled) {
        calls.length = 0;
        try {
          await filled(cell);
        } catch (error) {
          if (error !== intercepted) throw error;
        }
        const args = calls.length === 1 ? calls[0] : undefined;
        for (const name of optional) {
          if (!args || !Object.hasOwn(args, name) || args[name] === undefined) {
            problems.push(`${facts.door}: the "every optional argument filled" variant never supplies "${name}"`);
          }
        }
      }
      if (variants.length < 2) problems.push(`${facts.door}: ${optional.length} optional arguments but only ${variants.length} variant(s)`);
    }
    expect(problems).toEqual([]);
  });

  test("every use of ctx sits in an allowed position, and every organisation handed to a helper traces to the caller's own (round 6, closed world)", () => {
    // `unresolved` holds every ctx occurrence outside the allowlist (bracket access, ?., an alias, an unknown callee, a destructured
    // parameter ...) and every organisation argument that is not args.orgId, a helper's own organisation parameter or a row's orgId.
    expect(productionFacts.flatMap((facts) => facts.unresolved.map((entry) => `${facts.door}: ${entry}`))).toEqual([]);
    const labels = productionFacts.flatMap((facts) => facts.orgArgs.map((entry) => ({ door: facts.door, entry })));
    expect(labels.filter(({ entry }) => !/\[(args|param|row|host)\]$/.test(entry))).toEqual([]);
    // A row read through the public host's domain is the host's dealership: only the public doors may pass it on.
    expect(labels.filter(({ entry }) => entry.endsWith("[host]")).map(({ door }) => door).sort()).toEqual(["createPublicLead", "resolveDomain"]);
  });

  test("no registration in the entry or its family is outside the door table (an httpAction, a second wrapper) (round 6, B4)", () => {
    expect(unlistedRegistrations(resolve(process.cwd(), "convex/websites.ts"))).toEqual([]);
  }, 15_000);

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
    const testsByFile = new Map<string, ReturnType<typeof findTests>>();
    for (const [key, proofs] of COVERAGE) {
      const door = key.split(" | ")[0];
      for (const { file, title, marker } of proofs) {
        let tests = testsByFile.get(file);
        if (!tests) {
          tests = findTests(readFileSync(resolve(process.cwd(), file), "utf8"));
          testsByFile.set(file, tests);
        }
        const matching = tests.filter((found) => found.title === title);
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


/** A function registered in a module of the website family is a door the table does not know. */
function familyRegistrationProblems(modules: Record<string, Record<string, unknown>>): string[] {
  return Object.entries(modules).flatMap(([file, exports]) =>
    registeredFunctions(exports).map((fn) => `${file}: registers the ${fn.visibility} ${fn.type} "${fn.name}", a door outside the door table`),
  );
}

describe("website door census: no door is registered inside the module family", () => {
  // Every sibling convex/website*.ts module (a new one included) and everything under utils/websites.
  const familyModules = import.meta.glob(["./website*.ts", "!./websites.ts", "!./**/*.test.ts", "./utils/websites/**/*.ts"], { eager: true }) as Record<string, Record<string, unknown>>;

  test("the projection, every sibling website module and every module under utils/websites register no Convex function", () => {
    expect(Object.keys(familyModules)).toContain("./websiteProjection.ts");
    expect(familyRegistrationProblems(familyModules).join("\n")).toBe("");
  });

  test("a public query registered in a family module turns the census red", () => {
    const problems = familyRegistrationProblems({ "./utils/websites/leak.ts": { leak: queryGeneric({ args: {}, handler: async () => [] }) } });
    expect(problems.join("\n")).toContain('registers the public query "leak"');
  });
});
