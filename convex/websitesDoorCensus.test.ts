import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { extractWebsiteDoorFacts, type DoorFacts } from "../test-utils/websiteDoorFacts";
import { WEBSITE_DOOR_TABLE } from "../test-utils/websiteDoorTable";
import { PERMISSIONS } from "./utils/permissions";

/**
 * SCRUM-1126 census (a tripwire, not a behavioural proof).
 *
 * The door table in test-utils/websiteDoorTable.ts is a literal. This file
 * re-derives the same facts from convex/websites.ts with the TypeScript compiler
 * and fails, naming the door and the field, whenever production and the table
 * disagree. The behaviour itself is proven by the cross product in
 * websitesDoorPermissions.test.ts, which is generated from the table.
 */

const productionFacts = extractWebsiteDoorFacts(readFileSync(resolve(process.cwd(), "convex/websites.ts"), "utf8"));

const ORDER_FREE_FIELDS = [
  "ownedRows",
  "planGates",
  "rateLimits",
  "registrar",
  "internalCalls",
  "orgGuards",
  "stateGuards",
] as const;

/**
 * Every document-state field a production branch reads, and the test that drives
 * it (a title that must exist in the named file). A new state branch fails the
 * census until it is given a test here.
 */
const STATE_GUARD_COVERAGE: Record<string, { file: string; title: string }> = {
  "company.isActive": { file: "convex/websitesDoorTenancy.test.ts", title: "refuses ${what} and writes nothing" },
  "settings.status": { file: "convex/websitesLeadState.test.ts", title: "a site whose settings are ${status} refuses the lead and writes nothing" },
  "settings.enabled": { file: "convex/websitesLeadState.test.ts", title: "a site switched off (enabled false) refuses the lead and writes nothing" },
  "domain.status": { file: "convex/websitesLeadState.test.ts", title: "a ${status} domain refuses the lead as not found and writes nothing" },
  "primaryDomain.status": { file: "convex/websitesLeadState.test.ts", title: "publish refuses a ${status} primary domain and writes nothing" },
  "search.available": { file: "convex/websitesLeadState.test.ts", title: "purchaseDomain refuses a domain the registrar reports unavailable" },
  "vehicle.isDeleted": { file: "convex/websitesLeadAbuse.test.ts", title: "a vehicle that belongs to another dealership is refused" },
  "row.expiresAt": { file: "convex/websites.test.ts", title: "an expired entry stops blocking" },
};
type OrderFreeField = (typeof ORDER_FREE_FIELDS)[number];

function canonical(facts: DoorFacts) {
  const sorted = (list: string[]) => [...list].sort();
  return {
    kind: facts.kind,
    turnstile: facts.turnstile,
    permissions: facts.permissions.map(sorted).map((set) => JSON.stringify(set)).sort(),
    ...(Object.fromEntries(ORDER_FREE_FIELDS.map((field) => [field, sorted(facts[field])])) as Record<
      OrderFreeField,
      string[]
    >),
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

describe("website door census", () => {
  test("the door table lists exactly the functions convex/websites.ts registers", () => {
    const registered = productionFacts.map((facts) => facts.door).sort();
    const listed = WEBSITE_DOOR_TABLE.map((facts) => facts.door).sort();
    const problems = [
      ...registered.filter((door) => !listed.includes(door)).map((door) => `door "${door}" is registered in convex/websites.ts but has no row in the door table`),
      ...listed.filter((door) => !registered.includes(door)).map((door) => `door "${door}" has a row in the door table but is not registered in convex/websites.ts`),
      ...listed.filter((door, index) => listed.indexOf(door) !== index).map((door) => `door "${door}" has more than one row in the door table`),
    ];
    expect(problems.join("\n")).toBe("");
  });

  for (const door of WEBSITE_DOOR_TABLE.map((facts) => facts.door)) {
    test(`census: ${door} conditions in production match the door table`, () => {
      expect(differences(door).join("\n"), `Door table out of date for "${door}"`).toBe("");
    });
  }

  test("every permission the table names is a real PERMISSIONS value", () => {
    const real = new Set<string>(Object.values(PERMISSIONS));
    const unknown = WEBSITE_DOOR_TABLE.flatMap((facts) =>
      facts.permissions.flat().filter((permission) => !real.has(permission)).map((p) => `${facts.door}: ${p}`),
    );
    expect(unknown).toEqual([]);
  });

  test("every document-state branch production evaluates has a named test that exists", () => {
    const guards = [...new Set(productionFacts.flatMap((facts) => facts.stateGuards))].sort();
    expect(guards, "a state branch has no entry in STATE_GUARD_COVERAGE").toEqual(Object.keys(STATE_GUARD_COVERAGE).sort());
    const missingTitles = guards.filter((guard) => {
      const { file, title } = STATE_GUARD_COVERAGE[guard];
      return !readFileSync(resolve(process.cwd(), file), "utf8").includes(title);
    });
    expect(missingTitles).toEqual([]);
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
