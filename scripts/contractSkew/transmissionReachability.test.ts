import { describe, expect, test } from "vitest";
import { extractClientCalls } from "./clientPaths.mjs";
import { compareContracts, SEVERITY } from "./compare.mjs";

type Validator = {
  type: string;
  tableName?: string;
  value?: Validator | Record<string, { fieldType: Validator; optional: boolean }>;
};

type ExtractedCall = ReturnType<typeof extractClientCalls>["calls"][number];

const stringValidator: Validator = { type: "string" };
const idValidator = (tableName: string): Validator => ({ type: "id", tableName });
const arrayValidator = (value: Validator): Validator => ({ type: "array", value });
const objectValidator = (fields: Record<string, Validator>): Validator => ({
  type: "object",
  value: Object.fromEntries(
    Object.entries(fields).map(([name, fieldType]) => [name, { fieldType, optional: false }]),
  ),
});

const functionSpec = (definitions: Record<string, Validator>) => ({
  functions: Object.entries(definitions).map(([identifier, args]) => ({
    identifier: identifier.replace(":", ".js:"),
    // CS2-2: only public Query/Mutation/Action entries are indexed. The fixtures
    // call these through query hooks, except the two mutations; the hook/kind
    // check has its own tests in contractSkew.test.ts (CS2-2).
    functionType: /acceptOffer|declineOffer/.test(identifier) ? "Mutation" : "Query",
    visibility: { kind: "public" },
    args,
  })),
});

const callFor = (calls: ExtractedCall[], identifier: string) => {
  const call = calls.find((candidate) => candidate.identifier === identifier);
  expect(call, `missing extracted call ${identifier}`).toBeDefined();
  return call as ExtractedCall;
};

const reachabilityFixture =
  "scripts/contractSkew/__fixtures__/transmissionReachabilityCases.tsx";
let cachedReachabilityCalls: ExtractedCall[] | null = null;
const reachabilityCalls = () => {
  cachedReachabilityCalls ??= extractClientCalls(
    [reachabilityFixture],
    "scripts/contractSkew/tsconfig.json",
  ).calls;
  return cachedReachabilityCalls;
};

const singularRouteFixture =
  "scripts/contractSkew/__fixtures__/routes/singular/[id]/page.tsx";
let cachedSingularRouteCalls: ExtractedCall[] | null = null;
const singularRouteCalls = () => {
  cachedSingularRouteCalls ??= extractClientCalls(
    [singularRouteFixture],
    "scripts/contractSkew/tsconfig.json",
  ).calls;
  return cachedSingularRouteCalls;
};

const exactLiveSpec = functionSpec({
  "websites:preview": objectValidator({ orgId: idValidator("organizations") }),
  "marketplaceRequests:getStatusForBuyer": objectValidator({
    requestId: idValidator("marketplaceRequests"),
    buyerPhone: stringValidator,
  }),
  "marketplaceTradeIns:getStatusForBuyer": objectValidator({
    tradeInRequestId: idValidator("marketplaceTradeInRequests"),
    buyerPhone: stringValidator,
  }),
  "marketplaceTradeIns:acceptOffer": objectValidator({
    tradeInRequestId: idValidator("marketplaceTradeInRequests"),
    buyerPhone: stringValidator,
  }),
  "marketplaceTradeIns:declineOffer": objectValidator({
    tradeInRequestId: idValidator("marketplaceTradeInRequests"),
    buyerPhone: stringValidator,
  }),
  "guarantors:listByCustomer": objectValidator({
    orgId: idValidator("organizations"),
    customerId: idValidator("customers"),
  }),
  "deposits:listByVehicle": objectValidator({
    orgId: idValidator("organizations"),
    vehicleId: idValidator("vehicles"),
  }),
  "vehicles:getLandedCosts": objectValidator({
    orgId: idValidator("organizations"),
    vehicleId: idValidator("vehicles"),
  }),
  "vehicles:getPricingHistory": objectValidator({
    orgId: idValidator("organizations"),
    vehicleId: idValidator("vehicles"),
  }),
  "vehicles:getReservationHistory": objectValidator({
    orgId: idValidator("organizations"),
    vehicleId: idValidator("vehicles"),
  }),
  "finance:listValuations": objectValidator({
    orgId: idValidator("organizations"),
    vehicleId: idValidator("vehicles"),
  }),
});

// Every case drives the real TypeChecker; under coverage several take 3-3.5 s,
// too close to the 5 s default (SCRUM-752). The SCRUM-178 case below type-checks\n// the real web pages and the real mobile screens (two full programs, ~80 s\n// locally, 3x under coverage on a loaded runner; it hit 180 s on PR 1017), so it\n// carries an explicit 600 s budget like the whole-tree census test. Vitest\n// per-test timeout: https://vitest.dev/api/#test-timeout (SCRUM-1128).
describe("transmission reachability through the real TypeChecker and comparator", { timeout: 60_000 }, () => {
  test("SCRUM-178: the exact live false-BREAKING shapes exclude non-running alternatives", () => {
    const webFiles = [
      "app/dealer-site/[[...slug]]/page.tsx",
      "app/marketplace/status/[id]/page.tsx",
      "app/marketplace/tradein/[id]/page.tsx",
    ];
    const mobileFiles = [
      "apps/mobile/src/features/workspace/CustomerDetailScreen.tsx",
      "apps/mobile/src/features/workspace/VehicleDetailScreen.tsx",
    ];
    const targetIdentifiers = new Set(
      exactLiveSpec.functions.map((entry) => entry.identifier.replace(".js:", ":")),
    );
    const calls = [
      ...extractClientCalls(webFiles, "tsconfig.json").calls,
      ...extractClientCalls(mobileFiles, "apps/mobile/tsconfig.json").calls,
    ].filter((call) => targetIdentifiers.has(call.identifier));

    // SCRUM-426 guardrail 4: the shapes are the spec's own identifiers, not a count.
    // Each must be called exactly once in these files, checked in both directions.
    const callIdentifiers = calls.map((call) => call.identifier);
    const called = new Set(callIdentifiers);
    expect([...targetIdentifiers].filter((id) => !called.has(id)).sort(), "spec shape with no extracted call").toEqual([]);
    expect(callIdentifiers.filter((id, index) => callIdentifiers.indexOf(id) !== index).sort(), "shape called more than once").toEqual([]);
    expect(targetIdentifiers.size, "an empty spec must not pass").toBeGreaterThan(0);
    const result = compareContracts(calls, exactLiveSpec);
    expect(result.breaking).toEqual([]);
    for (const identifier of targetIdentifiers) {
      expect(
        result.needsEvidence.some((finding) => finding.identifier === identifier),
        `${identifier} should retain honest ID uncertainty`,
      ).toBe(true);
    }
  }, 600_000);

  test("a singular [id] route is string-only evidence, while catch-all routes remain arrays", () => {
    const routeFiles = [
      "scripts/contractSkew/__fixtures__/routes/singular/[id]/page.tsx",
      "scripts/contractSkew/__fixtures__/routes/catch-all/[...id]/page.tsx",
      "scripts/contractSkew/__fixtures__/routes/optional-catch-all/[[...id]]/page.tsx",
    ];
    const calls = extractClientCalls(routeFiles, "scripts/contractSkew/tsconfig.json").calls;
    const spec = functionSpec({
      "routes:singular": objectValidator({ requestId: idValidator("requests") }),
      "routes:shadowed": objectValidator({ requestId: idValidator("requests") }),
      "routes:unimplementedShadowed": objectValidator({ requestId: idValidator("requests") }),
      "routes:catchAll": objectValidator({ requestId: idValidator("requests") }),
      "routes:optionalCatchAll": objectValidator({ requestId: idValidator("requests") }),
    });

    const singular = compareContracts([callFor(calls, "routes:singular")], spec);
    expect(singular.breaking).toEqual([]);
    expect(singular.needsEvidence).toContainEqual(
      expect.objectContaining({
        identifier: "routes:singular",
        path: "requestId",
        severity: SEVERITY.TYPE_UNKNOWN,
      }),
    );

    for (const identifier of [
      "routes:shadowed",
      "routes:catchAll",
      "routes:optionalCatchAll",
    ]) {
      const result = compareContracts([callFor(calls, identifier)], spec);
      expect(result.breaking).toContainEqual(
        expect.objectContaining({ identifier, path: "requestId" }),
      );
    }

    // A source-owned callback signature supplies no implementation evidence.
    // Keep this distinct from the concrete shadowed array producer above.
    const unimplemented = compareContracts(
      [callFor(calls, "routes:unimplementedShadowed")], spec,
    );
    expect(unimplemented.breaking).toEqual([]);
    expect(unimplemented.needsEvidence).toContainEqual(
      expect.objectContaining({
        identifier: "routes:unimplementedShadowed",
        path: "requestId",
        severity: SEVERITY.TYPE_UNKNOWN,
      }),
    );

    const mutable = compareContracts(
      [callFor(calls, "routes:mutable")],
      functionSpec({
        "routes:mutable": objectValidator({ requestId: stringValidator }),
      }),
    );
    expect(mutable.breaking).toEqual([]);
    expect(mutable.needsEvidence).toContainEqual(
      expect.objectContaining({
        identifier: "routes:mutable",
        path: "requestId",
      }),
    );
  });

  test("optional catch-all route evidence distinguishes the absent and array-valued states", () => {
    const routeFiles = [
      "scripts/contractSkew/__fixtures__/routes/catch-all/[...id]/page.tsx",
      "scripts/contractSkew/__fixtures__/routes/optional-catch-all/[[...id]]/page.tsx",
    ];
    const calls = extractClientCalls(routeFiles, "scripts/contractSkew/tsconfig.json").calls;
    const spec = functionSpec({
      "routes:catchAll": objectValidator({ requestId: arrayValidator(stringValidator) }),
      "routes:optionalCatchAll": objectValidator({ requestId: arrayValidator(stringValidator) }),
      "routes:optionalCatchAllAbsent": objectValidator({
        requestId: arrayValidator(stringValidator),
      }),
      "routes:optionalCatchAllSpread": objectValidator({
        requestId: arrayValidator(stringValidator),
      }),
    });

    for (const identifier of [
      "routes:catchAll",
      "routes:optionalCatchAll",
      "routes:optionalCatchAllSpread",
    ]) {
      expect(compareContracts([callFor(calls, identifier)], spec).findings).toEqual([]);
    }

    expect(
      compareContracts([callFor(calls, "routes:optionalCatchAllAbsent")], spec).breaking,
    ).toContainEqual(
      expect.objectContaining({
        identifier: "routes:optionalCatchAllAbsent",
        path: "requestId",
      }),
    );
  });

  test("stable renamed and destructured aliases retain singular route topology", () => {
    const calls = singularRouteCalls();
    const spec = functionSpec({
      "routes:stableAlias": objectValidator({ requestId: stringValidator }),
      "routes:destructuredAlias": objectValidator({ requestId: stringValidator }),
    });

    for (const identifier of ["routes:stableAlias", "routes:destructuredAlias"]) {
      expect(compareContracts([callFor(calls, identifier)], spec).findings).toEqual([]);
    }
  });

  test.each([
    "directMutation",
    "bracketMutation",
    "aliasMutationAfterCreation",
    "aliasMutationBeforeCreation",
    "indirectMutation",
    "destructuringMutation",
  ])("route object mutation %s cannot retain scalar PASS evidence", (name) => {
    const calls = singularRouteCalls();
    const identifier = `routes:${name}`;
    const result = compareContracts(
      [callFor(calls, identifier)],
      functionSpec({ [identifier]: objectValidator({ requestId: stringValidator }) }),
    );

    expect(result.breaking).toEqual([]);
    expect(result.needsEvidence).toContainEqual(
      expect.objectContaining({ identifier, path: "requestId" }),
    );
  });

  test("nullable scoped args are narrowed at the running use site", () => {
    const calls = reachabilityCalls();
    const result = compareContracts(
      [callFor(calls, "reachability:scopedArgs")],
      functionSpec({
        "reachability:scopedArgs": objectValidator({
          orgId: stringValidator,
          customerId: stringValidator,
        }),
      }),
    );
    expect(result.findings).toEqual([]);
  });

  test("metamorphic: changing only a non-running falsy alternative cannot change transmitted evidence", () => {
    const calls = reachabilityCalls();
    const baseline = callFor(calls, "reachability:nonRunningBaseline");
    for (const identifier of [
      "reachability:nonRunningNull",
      "reachability:nonRunningFalse",
      "reachability:nonRunningZero",
      "reachability:nonRunningEmptyString",
    ]) {
      expect(callFor(calls, identifier).payload).toEqual(baseline.payload);
    }
  });

  test("a truly transmitted incompatible conditional branch still BREAKS", () => {
    const calls = reachabilityCalls();
    const result = compareContracts(
      [callFor(calls, "reachability:transmittedConditional")],
      functionSpec({
        "reachability:transmittedConditional": objectValidator({ value: stringValidator }),
      }),
    );
    expect(result.breaking).toContainEqual(
      expect.objectContaining({
        identifier: "reachability:transmittedConditional",
        path: "value",
      }),
    );
  });

  test("a mutable assertion-bearing alias remains UNKNOWN rather than gaining flow trust", () => {
    const calls = reachabilityCalls();
    const result = compareContracts(
      [callFor(calls, "reachability:mutableAlias")],
      functionSpec({
        "reachability:mutableAlias": objectValidator({ value: stringValidator }),
      }),
    );
    expect(result.breaking).toEqual([]);
    expect(
      result.needsEvidence.some(
        (finding) =>
          finding.identifier === "reachability:mutableAlias" &&
          finding.severity.endsWith("_UNKNOWN"),
      ),
    ).toBe(true);
  });

  test("mutating a const asserted object invalidates its stale initializer evidence", () => {
    const calls = reachabilityCalls();
    const result = compareContracts(
      [callFor(calls, "reachability:mutatedAssertedObject")],
      functionSpec({
        "reachability:mutatedAssertedObject": objectValidator({ value: stringValidator }),
      }),
    );
    expect(result.breaking).toEqual([]);
    expect(
      result.needsEvidence.some(
        (finding) =>
          finding.identifier === "reachability:mutatedAssertedObject" &&
          finding.severity.endsWith("_UNKNOWN"),
      ),
    ).toBe(true);
  });
});
