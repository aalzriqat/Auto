import { describe, expect, test } from "vitest";
import { compareNode, validatorTree } from "./contractTree.mjs";
import { entryAt, forFn, type Node } from "../../test-utils/contractSkew/clientPathsFixture";

describe("REAL TypeChecker -> extractor -> comparator, at a v.id() path", () => {
  /**
   * ⚠️ THE DIRECT COMPARATOR FIXTURES CANNOT PROVE THIS ON THEIR OWN.
   *
   * `contractTree.test.ts` builds `variants([literal(null), scalar(string)])`
   * BY HAND and asserts the verdict. That proves the rule, not that the
   * extractor ever produces the shape the rule was written for. This block runs
   * the real TypeScript program over a real `!` call site and feeds whatever
   * comes out into the real comparator, so the two halves are joined by
   * evidence rather than by assumption.
   */
  const idField = (fieldType: unknown) => ({
    type: "object",
    value: { orgId: { fieldType, optional: false } },
  });
  const callOf = (identifier: string) => {
    const call = forFn(identifier)[0];
    expect(call, `fixture call ${identifier} did not extract`).toBeDefined();
    return call;
  };
  const beginCount = () => callOf("cashDrawer:beginCount");
  const compareFor = (identifier: string, validatorSpec: unknown) => {
    const call = callOf(identifier);
    expect(call.payload, `${identifier} resolved no payload`).not.toBeNull();
    const payload = call.payload as unknown as Parameters<typeof compareNode>[0];
    return compareNode(payload, validatorTree(validatorSpec), "", {
      site: { identifier: call.identifier, file: call.file ?? "", line: call.line },
    });
  };
  const compareCall = (validatorSpec: unknown) => {
    const call = beginCount();
    // The fixture always resolves a payload; assert it rather than coerce, so a
    // future fixture change fails loudly instead of comparing against nothing.
    expect(call.payload, "CASE 13 resolved no payload").not.toBeNull();
    // The `Node` shim at the top of this file is deliberately looser than the
    // comparator's `ClientNode` (it exists to poke at extracted trees), so the
    // two have to be bridged. The VALUE is the real extractor output either way.
    const payload = call.payload as unknown as Parameters<typeof compareNode>[0];
    // `file` is optional on the shim but required on a Finding — a finding
    // nobody can locate is not usable, which is why the real type demands it.
    expect(call.file, "CASE 13 produced a call with no file").toBeTruthy();
    return compareNode(payload, validatorTree(validatorSpec), "", {
      site: { identifier: call.identifier, file: call.file ?? "", line: call.line },
    });
  };

  test("the extractor keeps `!` uncertainty on only the erased alternative and keeps the table", () => {
    // ⚠️ THE CONTROL FOR EVERYTHING BELOW. If `!` were honoured the payload
    // would be a plain id, the verdict tests would pass for the wrong reason,
    // and the rule under test would never be exercised. If the node were not
    // MARKED, the same shape would be BREAKING instead of UNKNOWN.
    const orgId = entryAt(beginCount().payload, "orgId");
    expect(orgId, "orgId did not resolve").toBeDefined();
    const node = orgId!.node as unknown as {
      kind: string;
      nodes: { kind: string; effect?: string; node?: Node; tables?: Set<string>; values?: Set<unknown> }[];
    };
    expect(node.kind).toBe("variants");
    const erased = node.nodes.find((n) => n.kind === "assertion" && n.effect === "NON_NULL_ERASURE");
    expect(erased, "the `!` was not recorded on the erased alternative").toBeDefined();
    expect([...(erased?.node?.values ?? [])]).toContain(null);
    expect(node.nodes.some((n) => n.kind === "id" && [...(n.tables ?? [])].includes("organizations"))).toBe(true);
  });

  test("a PROVEN SAME-TABLE id is clean through the real extractor", () => {
    // The baseline. Without it, "cross-table is BREAKING" below could pass
    // simply because every id was being refused.
    const result = compareFor("cashDrawer:approveVariance", {
      type: "object",
      value: { orgId: { fieldType: { type: "id", tableName: "organizations" }, optional: false } },
    });
    expect(result.findings).toHaveLength(0);
  });

  test("a PROVEN CROSS-TABLE id is BREAKING through the real extractor", () => {
    const result = compareFor("collections:depositCheque", {
      type: "object",
      value: { orgId: { fieldType: { type: "id", tableName: "organizations" }, optional: false } },
    });
    const breaking = result.findings.filter((f) => f.severity === "BREAKING");
    expect(breaking).toHaveLength(1);
    expect(breaking[0].detail).toContain("different table");
  });

  test("`raw as OrgId` is NOT promoted to table-qualified proof", () => {
    // ⚠️ An assertion changes TypeScript's view, not the transmitted value. If
    // the extractor took the ASSERTED type it would read this as a proven
    // organizations id and report CLEAN — manufacturing provenance out of a
    // cast.
    const result = compareFor("collections:clearCheque", {
      type: "object",
      value: { orgId: { fieldType: { type: "id", tableName: "organizations" }, optional: false } },
    });
    expect(result.findings.filter((f) => f.severity === "BREAKING")).toHaveLength(0);
    expect(result.findings, "an asserted id must not go silent").toHaveLength(1);
    expect(result.findings[0].severity).toBe("TYPE_UNKNOWN");
    expect(result.findings[0].detail).toContain("NOT verified");
  });

  test("against a BARE v.id() it is UNKNOWN — no fabricated outage, no false pass", () => {
    const result = compareCall(idField({ type: "id", tableName: "organizations" }));
    expect(result.findings.filter((f) => f.severity === "BREAKING")).toHaveLength(0);
    expect(result.findings.length, "silence here would be the false PASS").toBeGreaterThan(0);
    expect(result.findings[0].severity).toBe("TYPE_UNKNOWN");
  });

  test("against v.union(v.id(), v.null()) it is CLEAN", () => {
    const result = compareCall(
      idField({ type: "union", value: [{ type: "id", tableName: "organizations" }, { type: "null" }] })
    );
    expect(result.findings).toHaveLength(0);
  });
});
