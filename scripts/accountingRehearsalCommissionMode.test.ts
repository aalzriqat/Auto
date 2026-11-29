import { describe, expect, it, vi } from "vitest";

// @ts-expect-error -- plain .mjs harness module without type declarations
import { chooseAutomaticCommission } from "./accountingRehearsalCommissionMode.mjs";

type Mode = string | undefined;

function setup(initial: Mode, afterWrite: Mode = "AUTO_MEMBER") {
  let mode: Mode = initial;
  const calls: Array<{ kind: string; name: string; args: Record<string, unknown> }> = [];
  const ownerMust = vi.fn(async (kind: string, name: string, args: Record<string, unknown>) => {
    calls.push({ kind, name, args });
    if (name === "orgSettings:setCommissionMode") {
      mode = afterWrite;
      return null;
    }
    return mode;
  });
  const expectEqual = vi.fn((actual: unknown, expected: unknown, label: string) => {
    if (actual !== expected) throw new Error(`${label}: expected ${String(expected)}, got ${String(actual)}`);
  });
  const fail = vi.fn((message: string) => {
    throw new Error(message);
  });
  return { ownerMust, expectEqual, fail, calls };
}

describe("rehearsal S853 explicit automatic commission policy", () => {
  it.each(["MANUAL", "AUTO_MEMBER"])("accepts initial %s and stores AUTO_MEMBER once", async (initial) => {
    const h = setup(initial);
    await chooseAutomaticCommission({ ownerMust: h.ownerMust, orgId: "org1", expectEqual: h.expectEqual, fail: h.fail });
    const writes = h.calls.filter((c) => c.kind === "mutation");
    expect(writes).toEqual([{ kind: "mutation", name: "orgSettings:setCommissionMode", args: { orgId: "org1", commissionMode: "AUTO_MEMBER" } }]);
    expect(h.fail).not.toHaveBeenCalled();
  });

  it.each(["AUTO_TIERS", undefined])("fails on unexpected initial mode %s without writing", async (initial) => {
    const h = setup(initial);
    await expect(
      chooseAutomaticCommission({ ownerMust: h.ownerMust, orgId: "org1", expectEqual: h.expectEqual, fail: h.fail }),
    ).rejects.toThrow("S853 initial effective policy: expected MANUAL or AUTO_MEMBER, got " + String(initial));
    expect(h.calls.some((c) => c.kind === "mutation")).toBe(false);
  });

  it("fails when the re-read after the write is not AUTO_MEMBER", async () => {
    const h = setup("MANUAL", "MANUAL");
    await expect(
      chooseAutomaticCommission({ ownerMust: h.ownerMust, orgId: "org1", expectEqual: h.expectEqual, fail: h.fail }),
    ).rejects.toThrow("S853 explicit automatic policy");
  });
});