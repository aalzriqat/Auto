import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { extractWebsiteDoorFacts, type DoorFacts } from "../test-utils/websiteDoorFacts";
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

const LEAD_ABUSE = "convex/websitesLeadAbuse.test.ts";
const LEAD_STATE = "convex/websitesLeadState.test.ts";
const TENANCY = "convex/websitesDoorTenancy.test.ts";
const OLD_SUITE = "convex/websites.test.ts";

/**
 * Every property a production branch condition reads (derived, never listed by hand),
 * and the test that drives it: a title that must still exist in the named file. A new
 * branch on a new field fails the census until it is given a test here or an
 * exemption with a reason below.
 */
const STATE_GUARD_COVERAGE: Record<string, { file: string; title: string }> = {
  "company.isActive": { file: TENANCY, title: "refuses ${what} and writes nothing" },
  "settings.status": { file: LEAD_STATE, title: "a site whose settings are ${status} refuses the lead and writes nothing" },
  "settings.enabled": { file: LEAD_STATE, title: "a site switched off (enabled false) refuses the lead and writes nothing" },
  "domain.status": { file: LEAD_STATE, title: "a ${status} domain refuses the lead as not found and writes nothing" },
  "primaryDomain.status": { file: LEAD_STATE, title: "publish refuses a ${status} primary domain and writes nothing" },
  "search.available": { file: LEAD_STATE, title: "purchaseDomain refuses a domain the registrar reports unavailable" },
  "vehicle.isDeleted": { file: LEAD_ABUSE, title: "a deleted vehicle of this dealership is refused and nothing is written" },
  "vehicle.orgId": { file: LEAD_ABUSE, title: "a vehicle that belongs to another dealership is refused" },
  "row.expiresAt": { file: OLD_SUITE, title: "an expired entry stops blocking" },
  "row.host": { file: LEAD_STATE, title: "an entry with no host blocks every host of the dealership" },
  "status.ok": { file: LEAD_ABUSE, title: "websiteLeadHost limited: the lead is refused" },
  "result.success": { file: LEAD_ABUSE, title: "a rejected challenge (success false) is refused and creates nothing" },
  "response.ok": { file: LEAD_ABUSE, title: "a failed siteverify request (HTTP 500) is refused and creates nothing" },
  "env.TURNSTILE_SECRET_KEY": { file: LEAD_ABUSE, title: "a missing secret is refused as unavailable" },
  "env.AUTOFLOW_DEPLOYMENT_CLASS": { file: LEAD_ABUSE, title: "the Cloudflare test action is refused by a deployment that is not a marked preview" },
  "responseToken.length": { file: LEAD_ABUSE, title: "an empty token is refused before Cloudflare is asked" },
  "lead.stage": { file: LEAD_ABUSE, title: "a closed lead is not a duplicate" },
  "lead.isDeleted": { file: LEAD_ABUSE, title: "a deleted lead is not a duplicate" },
  "lead.source": { file: LEAD_ABUSE, title: "a different form is not a duplicate" },
  "lead.vehicleId": { file: LEAD_ABUSE, title: "the same lead about a different vehicle is not a duplicate" },
  "lead._creationTime": { file: LEAD_ABUSE, title: "the same lead exactly one window later is still suppressed" },
  "branch.orgId": { file: TENANCY, title: "refuses ${what} and writes nothing" },
  "company.orgId": { file: TENANCY, title: "refuses ${what} and writes nothing" },
  "existing.orgId": { file: TENANCY, title: "refuses a domain another dealership owns without calling the registrar" },
  "domain.orgId": { file: TENANCY, title: "refuses the host ${host} that this dealership does not own" },
  "domain.publishedSnapshotId": { file: OLD_SUITE, title: "resolve_domain_serves_the_published_snapshot_until_republished" },
  "validation.ok": { file: OLD_SUITE, title: "reserved_subdomain_is_blocked" },
};

const LINKAGE = "published-snapshot linkage: publish is the only writer and links one snapshot to one domain and settings row, so no door can build a mismatched pair";
const INPUT = "caller input shape or length check on a field of the request; not stored document state";
const DISPLAY = "display or fallback value in a response; no access or lifecycle decision depends on it";

/** Reads that are deliberately not given a state test, each with the reason it is safe. */
const STATE_GUARD_EXEMPT: Record<string, string> = {
  "settings.orgId": LINKAGE,
  "snapshot.orgId": LINKAGE,
  "snapshot.websiteSettingsId": LINKAGE,
  "snapshot.domain": LINKAGE,
  "settings._id": LINKAGE,
  "domain.domain": LINKAGE,
  "text.length": INPUT,
  "section.sectionKey": INPUT,
  "route.formType": INPUT,
  "route.routeToBranchId": INPUT,
  "org.name": DISPLAY,
  "row.reason": DISPLAY,
  "row.createdBy": DISPLAY,
  "existingPrimary.domain": "the org's own primary domain, looked up by the caller's org id; it only decides whether to demote it",
  "routing.createTask": "notification preference of the lead route; changes who is told, never who may act",
};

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

  test("every property a production branch reads is covered by a named test or exempted with a reason", () => {
    const readBy = new Map<string, string[]>();
    for (const facts of productionFacts) for (const guard of facts.stateGuards) readBy.set(guard, [...(readBy.get(guard) ?? []), facts.door]);
    const declared = new Set([...Object.keys(STATE_GUARD_COVERAGE), ...Object.keys(STATE_GUARD_EXEMPT)]);
    const undeclared = [...readBy].filter(([guard]) => !declared.has(guard)).map(([guard, doors]) => `branch reads "${guard}" in door(s) ${doors.join(", ")} with no test and no exemption`);
    const stale = [...declared].filter((guard) => !readBy.has(guard)).map((guard) => `"${guard}" is declared but no branch reads it any more`);
    const both = Object.keys(STATE_GUARD_COVERAGE).filter((guard) => guard in STATE_GUARD_EXEMPT).map((guard) => `"${guard}" is both covered and exempt`);
    expect([...undeclared, ...stale, ...both].join("\n")).toBe("");
  });

  test("every covered branch names a test that still exists, and every exemption has a reason", () => {
    const missing = Object.entries(STATE_GUARD_COVERAGE)
      .filter(([, { file, title }]) => !readFileSync(resolve(process.cwd(), file), "utf8").includes(title))
      .map(([guard, { file, title }]) => `branch "${guard}": no test titled "${title}" in ${file}`);
    const unreasoned = Object.entries(STATE_GUARD_EXEMPT)
      .filter(([, reason]) => reason.trim().length < 20)
      .map(([guard]) => `exemption "${guard}" has no written reason`);
    expect([...missing, ...unreasoned].join("\n")).toBe("");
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
