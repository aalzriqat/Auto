import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { seedWorld as seedWorldWith, OCT_20 } from "../test-utils/scrum987Fixture";
import { codes, preview } from "../test-utils/purgePreview";
import type { Id } from "./_generated/dataModel";
import { makeDepositFixture } from "../test-utils/purgeDeposits1dFixture";

/**
 * SCRUM-1023 Phase 1d, round 2 (coordinator): the PRODUCTION shape of a standalone released lineage. Both writers that release a root
 * (commitments.ts) patch only the root and leave its claims ACTIVE, so a RELEASED root with ACTIVE claims must leave when every claim's
 * evidence is purged, and the real-customer protections (kept evidence, kept live secondary reference) must still refuse. Read-only.
 */

const MODULES = import.meta.glob("./**/*.*s");
const seedWorld = (suffix: string) => seedWorldWith(MODULES, suffix, {});
const { world: depositWorld } = makeDepositFixture(seedWorld);

vi.setConfig({ testTimeout: 60_000 });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(OCT_20));
});
afterEach(() => { vi.useRealTimers(); });
describe("round 2 (coordinator): the production shape, a RELEASED root whose claims are still ACTIVE (no writer patches the claims when it releases the root)", () => {
  /** Deal 0 reversed plus a REFUNDED test deposit root; one RELEASED root (optionally the restored successor of a purged CONSUMED root) with `kinds` ACTIVE claims. */
  async function prod(suffix: string, kinds: Array<"DEPOSIT" | "FINANCE">, withConsumed: boolean) {
    const d = await depositWorld(suffix);
    const app = d.w.targets[0].applicationId as Id<"financeApplications">;
    const made = await d.w.t.run(async (ctx) => {
      let restoredFromRootId: Id<"commitmentRoots"> | undefined;
      let sale: Id<"sales"> | undefined;
      if (withConsumed) {
        sale = await ctx.db.insert("sales", { orgId: d.w.orgId, vehicleId: d.vehicleId, customerId: d.customerId, salespersonId: d.w.actorId, salePrice: 1, saleDate: 1, status: "CANCELLED", isDeleted: true } as never);
        restoredFromRootId = await ctx.db.insert("commitmentRoots", { orgId: d.w.orgId, vehicleId: d.vehicleId, customerId: d.customerId, status: "CONSUMED", openedAt: 1, openedBy: d.w.actorId, closedAt: 2, consumedBySaleId: sale });
      }
      const root = await ctx.db.insert("commitmentRoots", {
        orgId: d.w.orgId, vehicleId: d.vehicleId, customerId: d.customerId, status: "RELEASED", openedAt: 3, openedBy: d.w.actorId, closedAt: 4, ...(restoredFromRootId ? { restoredFromRootId } : {}),
      });
      const ids: Id<"vehicleCommitmentClaims">[] = [];
      for (const [i, kind] of kinds.entries()) {
        ids.push(await ctx.db.insert("vehicleCommitmentClaims", {
          orgId: d.w.orgId, rootId: root, vehicleId: d.vehicleId, evidenceKind: kind, status: "ACTIVE", createdAt: 3 + i, createdBy: d.w.actorId,
          ...(kind === "DEPOSIT" ? { depositId: d.depositId } : { applicationId: app }),
        } as never));
      }
      return { root, ids, sale, restoredFromRootId };
    });
    const m = await preview(d.w, { applicationIds: [app], depositIds: [d.depositId], ...(made.sale ? { saleIds: [made.sale] } : {}) }, [], [d.inPaymentId, d.outPaymentId]);
    return { d, m, ...made };
  }
  const sortIds = (xs: readonly string[]): string[] => [...xs].sort((a, b) => a.localeCompare(b));

  test.each([
    ["one FINANCE claim", ["FINANCE"]],
    ["DEPOSIT and FINANCE", ["DEPOSIT", "FINANCE"]],
    ["three claims, DEPOSIT / FINANCE / DEPOSIT", ["DEPOSIT", "FINANCE", "DEPOSIT"]],
  ] as const)("standalone RELEASED root, %s, every claim ACTIVE, evidence purged: ok, root and claims leave", async (label, kinds) => {
    const r = await prod(`p-${label.replace(/\W+/g, "-")}`, [...kinds], false);
    expect(r.m.refusals).toEqual([]);
    expect(r.m.ok).toBe(true);
    expect(r.m.idsByTable.commitmentRoots).toEqual([r.root]);
    expect(sortIds(r.m.idsByTable.vehicleCommitmentClaims ?? [])).toEqual(sortIds(r.ids));
  });

  test.each([2, 4])("CONSUMED + RELEASED lineage whose RELEASED member has %i ACTIVE DEPOSIT claims on a purged deposit: ok", async (n) => {
    const r = await prod(`pc-${n}`, Array.from({ length: n }, () => "DEPOSIT" as const), true);
    expect(r.m.refusals).toEqual([]);
    expect(r.m.ok).toBe(true);
    expect(sortIds(r.m.idsByTable.commitmentRoots ?? [])).toEqual(sortIds([r.root, r.restoredFromRootId as string]));
    expect(sortIds(r.m.idsByTable.vehicleCommitmentClaims ?? [])).toEqual(sortIds(r.ids));
  });

  test("the owner's list words a RELEASED root as a released root of a purged lineage, not as consumed by a sale with an empty id", async () => {
    const r = await prod("p-wording", ["FINANCE"], false);
    const item = r.m.commitmentItems.find((i) => i.kind === "root" && i.id === r.root);
    expect(item?.evidence).toBe("released root of a purged lineage");
  });

  test("a CONSUMED claim in a lineage with no CONSUMED root is inconsistent data: refuses COMMITMENT_SHARED_LINEAGE, nothing leaves", async () => {
    const r = await prod("p-consumed-claim", ["FINANCE"], false);
    // no consumedBySaleId: only the claim status is inconsistent, so the "consumed by a sale that stays" rule cannot be what refuses
    await r.d.w.t.run((ctx) => ctx.db.patch(r.ids[0], { status: "CONSUMED" }));
    const m = await preview(r.d.w, { applicationIds: [r.d.w.targets[0].applicationId as Id<"financeApplications">], depositIds: [r.d.depositId] }, [], [r.d.inPaymentId, r.d.outPaymentId]);
    expect(m.refusals.some((x) => x.code === "COMMITMENT_SHARED_LINEAGE" && x.table === "commitmentRoots")).toBe(true);
    expect(m.idsByTable.commitmentRoots ?? []).toEqual([]);
  });

  test("an ACTIVE DEPOSIT claim of the standalone lineage that also names a KEPT live application refuses COMMITMENT_EVIDENCE_LIVE and nothing leaves", async () => {
    const r = await prod("p-secondary-app", ["DEPOSIT"], false);
    const keptApp = r.d.w.targets[1].applicationId as Id<"financeApplications">;
    await r.d.w.t.run((ctx) => ctx.db.patch(keptApp, { status: "APPROVED" }));
    await r.d.w.t.run((ctx) => ctx.db.patch(r.ids[0], { applicationId: keptApp } as never));
    const m = await preview(r.d.w, { applicationIds: [r.d.w.targets[0].applicationId as Id<"financeApplications">], depositIds: [r.d.depositId] }, [], [r.d.inPaymentId, r.d.outPaymentId]);
    expect(m.refusals.some((x) => x.code === "COMMITMENT_EVIDENCE_LIVE")).toBe(true);
    expect(m.ok).toBe(false);
  });

  test("an ACTIVE claim of the standalone lineage whose deposit is KEPT (real customer) refuses COMMITMENT_EVIDENCE_KEPT and nothing leaves", async () => {
    const r = await prod("p-kept-deposit", ["FINANCE"], false);
    const keptDeposit = await r.d.w.t.run((ctx) => ctx.db.insert("deposits", {
      orgId: r.d.w.orgId, customerId: r.d.customerId, vehicleId: r.d.vehicleId, amount: 1, amountMinor: 1000, currency: "JOD", status: "REFUNDED", holdActive: false, createdBy: r.d.w.actorId, createdAt: 1,
    }));
    await r.d.w.t.run((ctx) => ctx.db.insert("vehicleCommitmentClaims", {
      orgId: r.d.w.orgId, rootId: r.root, vehicleId: r.d.vehicleId, evidenceKind: "DEPOSIT", status: "ACTIVE", depositId: keptDeposit, createdAt: 9, createdBy: r.d.w.actorId,
    } as never));
    const m = await preview(r.d.w, { applicationIds: [r.d.w.targets[0].applicationId as Id<"financeApplications">], depositIds: [r.d.depositId] }, [], [r.d.inPaymentId, r.d.outPaymentId]);
    expect(codes(m)).toContain("COMMITMENT_EVIDENCE_KEPT");
    expect(m.idsByTable.commitmentRoots ?? []).toEqual([]);
  });
});
