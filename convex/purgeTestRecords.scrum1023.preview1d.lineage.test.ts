import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { seedWorld as seedWorldWith, OCT_20, type World } from "../test-utils/scrum987Fixture";
import { codes, preview, reverseDeal, type Manifest } from "../test-utils/purgePreview";
import type { Doc, Id } from "./_generated/dataModel";
import { buildPurgeManifest } from "./utils/purgeManifest";
import { LINEAGE_FINDING_CAP } from "./utils/purgeLineage";

/**
 * SCRUM-1023 Phase 1d, commitment LINEAGE (invariant I17 extended) and the follow-ups (a)-(f) of the brief. The unit that leaves is
 * the whole lineage (roots and claims linked by typed id fields), all or nothing. Every refusal test changes ONE fact of an otherwise
 * ok manifest. Read-only: the dry run never writes.
 */

const MODULES = import.meta.glob("./**/*.*s");
const seedWorld = (suffix: string) => seedWorldWith(MODULES, suffix, {});

vi.setConfig({ testTimeout: 60_000 });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(OCT_20));
});
afterEach(() => { vi.useRealTimers(); });

interface Lineage {
  w: World;
  app: Id<"financeApplications">;
  customerId: Id<"customers">;
  vehicleId: Id<"vehicles">;
  quoteId: Id<"quotes"> | undefined;
  sale: Id<"sales">;
  r1: Id<"commitmentRoots">;
  r2: Id<"commitmentRoots">;
  c2: Id<"vehicleCommitmentClaims">;
}

/**
 * Deal 0 fully reversed; a purged sale S; root R1 CONSUMED by S (bound: same car and customer); a dead restored successor R2
 * (RELEASED, restoredFromRootId R1) whose one RELEASED claim C2 rests on the purged application of deal 0.
 */
async function lineage(suffix: string): Promise<Lineage> {
  const w = await seedWorld(suffix);
  await reverseDeal(w, 0);
  const appId = w.targets[0].applicationId as Id<"financeApplications">;
  const made = await w.t.run(async (ctx) => {
    const app = (await ctx.db.get(appId))!;
    const sale = await ctx.db.insert("sales", {
      orgId: w.orgId, vehicleId: app.vehicleId, customerId: app.customerId, salespersonId: w.actorId, salePrice: 1, saleDate: 1, status: "CANCELLED", isDeleted: true,
      ...(app.quoteId ? { quoteId: app.quoteId } : {}),
    } as never);
    const r1 = await ctx.db.insert("commitmentRoots", {
      orgId: w.orgId, vehicleId: app.vehicleId, customerId: app.customerId, status: "CONSUMED", openedAt: 1, openedBy: w.actorId, closedAt: 2, consumedBySaleId: sale,
      ...(app.quoteId ? { headQuoteId: app.quoteId } : {}),
    });
    const r2 = await ctx.db.insert("commitmentRoots", {
      orgId: w.orgId, vehicleId: app.vehicleId, customerId: app.customerId, status: "RELEASED", openedAt: 3, openedBy: w.actorId, closedAt: 4, restoredFromRootId: r1,
    });
    const c2 = await ctx.db.insert("vehicleCommitmentClaims", {
      orgId: w.orgId, rootId: r2, vehicleId: app.vehicleId, evidenceKind: "FINANCE", status: "RELEASED", applicationId: appId, createdAt: 3, createdBy: w.actorId,
    } as never);
    return { sale, r1, r2, c2, customerId: app.customerId, vehicleId: app.vehicleId, quoteId: app.quoteId };
  });
  return { w, app: appId, ...made };
}

const run = (l: Lineage): Promise<Manifest> => preview(l.w, { saleIds: [l.sale], applicationIds: [l.app] });
const roots = (m: Manifest): string[] => m.idsByTable.commitmentRoots ?? [];

describe("a lineage leaves whole, or not at all", () => {
  test("a dead restored lineage (CONSUMED root, RELEASED successor, claim on a purged application) joins in full, itemised", async () => {
    const l = await lineage("lin-ok");
    const m = await run(l);
    expect(m.refusals).toEqual([]);
    expect(m.ok).toBe(true);
    expect(roots(m)).toEqual([l.r1, l.r2].sort((a, b) => a.localeCompare(b)));
    expect(m.idsByTable.vehicleCommitmentClaims).toEqual([l.c2]);
    expect(m.lineageFindingsTotal).toBe(3);
    expect(m.lineageFindings.map((f) => [f.rootId, f.claimId, f.status, f.evidence])).toEqual(
      expect.arrayContaining([[l.r2, l.c2, "RELEASED", "purged"], [l.r1, null, "CONSUMED", "none"], [l.r2, null, "RELEASED", "none"]]),
    );
    expect(LINEAGE_FINDING_CAP).toBeGreaterThan(0);
  });

  test("one OPEN member (a kept successor of the dead root) refuses COMMITMENT_CURRENT_FOR_VEHICLE and no root of the lineage appears", async () => {
    const l = await lineage("lin-open");
    await l.w.t.run((ctx) => ctx.db.insert("commitmentRoots", {
      orgId: l.w.orgId, vehicleId: l.vehicleId, customerId: l.customerId, status: "OPEN", openedAt: 5, openedBy: l.w.actorId, restoredFromRootId: l.r2,
    }));
    const m = await run(l);
    expect(codes(m)).toContain("COMMITMENT_CURRENT_FOR_VEHICLE");
    expect(m.ok).toBe(false);
    expect(roots(m)).toEqual([]);
  });

  test("a member claim whose evidence is a KEPT REFUNDED deposit refuses COMMITMENT_EVIDENCE_KEPT (the kept-terminal allowance is gone for members)", async () => {
    const l = await lineage("lin-kept-evidence");
    const deposit = await l.w.t.run((ctx) => ctx.db.insert("deposits", {
      orgId: l.w.orgId, customerId: l.customerId, vehicleId: l.vehicleId, amount: 1, amountMinor: 1000, currency: "JOD", status: "REFUNDED", holdActive: false, createdBy: l.w.actorId, createdAt: 1,
    }));
    await l.w.t.run((ctx) => ctx.db.patch(l.c2, { evidenceKind: "DEPOSIT", depositId: deposit, applicationId: undefined }));
    const m = await run(l);
    expect(codes(m)).toContain("COMMITMENT_EVIDENCE_KEPT");
    expect(m.ok).toBe(false);
    expect(roots(m)).toEqual([]);
    expect(m.lineageFindings.some((f) => f.claimId === l.c2 && f.evidence === "kept" && f.evidenceId === deposit)).toBe(true);
  });

  test("twin: the SAME kept REFUNDED deposit under the bound root's own claim is still the phase 1c allowance (leaves)", async () => {
    const l = await lineage("lin-bound-claim");
    const deposit = await l.w.t.run((ctx) => ctx.db.insert("deposits", {
      orgId: l.w.orgId, customerId: l.customerId, vehicleId: l.vehicleId, amount: 1, amountMinor: 1000, currency: "JOD", status: "REFUNDED", holdActive: false, createdBy: l.w.actorId, createdAt: 1,
    }));
    await l.w.t.run((ctx) => ctx.db.delete(l.c2));
    await l.w.t.run((ctx) => ctx.db.insert("vehicleCommitmentClaims", {
      orgId: l.w.orgId, rootId: l.r1, vehicleId: l.vehicleId, evidenceKind: "DEPOSIT", status: "ACTIVE", depositId: deposit, createdAt: 1, createdBy: l.w.actorId,
    } as never));
    const m = await run(l);
    expect(m.refusals).toEqual([]);
    expect(roots(m)).toContain(l.r1);
  });

  test("a root of ANOTHER vehicle that shares the quote and names the same sale is not bound: COMMITMENT_SHARED_LINEAGE", async () => {
    const l = await lineage("lin-other-vehicle");
    const otherVehicle = await l.w.t.run(async (ctx) => (await ctx.db.get(l.w.targets[1].applicationId as Id<"financeApplications">))!.vehicleId);
    await l.w.t.run((ctx) => ctx.db.insert("commitmentRoots", {
      orgId: l.w.orgId, vehicleId: otherVehicle, customerId: l.customerId, status: "CONSUMED", openedAt: 1, openedBy: l.w.actorId, closedAt: 2, consumedBySaleId: l.sale,
      ...(l.quoteId ? { headQuoteId: l.quoteId } : {}),
    }));
    const m = await run(l);
    expect(codes(m)).toContain("COMMITMENT_SHARED_LINEAGE");
    expect(m.ok).toBe(false);
    expect(roots(m)).toEqual([]);
  });

  test("two roots (of one car and customer) naming ONE sale refuse: no root is proven to be the sale's one commitment", async () => {
    const l = await lineage("lin-two-roots");
    await l.w.t.run((ctx) => ctx.db.insert("commitmentRoots", {
      orgId: l.w.orgId, vehicleId: l.vehicleId, customerId: l.customerId, status: "CONSUMED", openedAt: 1, openedBy: l.w.actorId, closedAt: 2, consumedBySaleId: l.sale,
    }));
    const m = await run(l);
    expect(codes(m)).toContain("COMMITMENT_SHARED_LINEAGE");
    expect(roots(m)).toEqual([]);
  });

  test("a KEPT sale consumed one claim of the lineage: the whole lineage stays, COMMITMENT_SHARED_LINEAGE", async () => {
    const l = await lineage("lin-kept-consumer");
    const keptSale = await l.w.t.run((ctx) => ctx.db.insert("sales", {
      orgId: l.w.orgId, vehicleId: l.vehicleId, customerId: l.customerId, salespersonId: l.w.actorId, salePrice: 1, saleDate: 1, status: "COMPLETED",
    } as never));
    await l.w.t.run((ctx) => ctx.db.patch(l.c2, { status: "CONSUMED", consumedBySaleId: keptSale }));
    const m = await run(l);
    expect(codes(m)).toContain("COMMITMENT_SHARED_LINEAGE");
    expect(roots(m)).toEqual([]);
  });

  test("a sibling only TRANSITIVELY linked (kept root of a kept successor of the lineage) makes the unit refuse: part of a lineage never leaves", async () => {
    const l = await lineage("lin-transitive");
    const next = await l.w.t.run((ctx) => ctx.db.insert("commitmentRoots", {
      orgId: l.w.orgId, vehicleId: l.vehicleId, customerId: l.customerId, status: "RELEASED", openedAt: 5, openedBy: l.w.actorId, closedAt: 6, restoredFromRootId: l.r2,
    }));
    await l.w.t.run((ctx) => ctx.db.insert("vehicleCommitmentClaims", {
      orgId: l.w.orgId, rootId: next, vehicleId: l.vehicleId, evidenceKind: "DEPOSIT", status: "RELEASED", depositId: undefined, createdAt: 5, createdBy: l.w.actorId,
    } as never));
    const m = await run(l);
    expect(m.ok).toBe(false);
    expect(roots(m)).toEqual([]);
  });

  test("free text never links: a kept root that only QUOTES the purged root in its closedReason is not pulled into the unit (and refuses as a kept referrer)", async () => {
    const l = await lineage("lin-free-text");
    const quoting = await l.w.t.run((ctx) => ctx.db.insert("commitmentRoots", {
      orgId: l.w.orgId, vehicleId: l.vehicleId, customerId: l.customerId, status: "RELEASED", openedAt: 7, openedBy: l.w.actorId, closedAt: 8, closedReason: `see ${l.r1}`,
    }));
    const m = await run(l);
    expect(roots(m)).not.toContain(quoting);
    expect(m.ok).toBe(false);
    expect(codes(m)).toContain("COMMITMENT_SHARED_LINEAGE");
  });
});

describe("lineage controls: binding by vehicle, and a member that was not read", () => {
  test("a CONSUMED root of ANOTHER vehicle but the same customer, the only root of the sale, is not bound: COMMITMENT_SHARED_LINEAGE", async () => {
    const l = await lineage("lin-vehicle-binding");
    const otherVehicle = await l.w.t.run(async (ctx) => (await ctx.db.get(l.w.targets[1].applicationId as Id<"financeApplications">))!.vehicleId);
    await l.w.t.run((ctx) => ctx.db.patch(l.r1, { vehicleId: otherVehicle }));
    const m = await run(l);
    expect(codes(m)).toContain("COMMITMENT_SHARED_LINEAGE");
    expect(roots(m)).toEqual([]);
  });

  test("a typed id that names a root which no longer exists makes the lineage unreadable: COMMITMENT_ROW_UNREAD, nothing leaves", async () => {
    const l = await lineage("lin-unread-member");
    const gone = await l.w.t.run(async (ctx) => {
      const id = await ctx.db.insert("commitmentRoots", { orgId: l.w.orgId, vehicleId: l.vehicleId, customerId: l.customerId, status: "RELEASED", openedAt: 1, openedBy: l.w.actorId, closedAt: 2 });
      await ctx.db.delete(id);
      return id;
    });
    await l.w.t.run((ctx) => ctx.db.patch(l.r2, { lineageRootId: gone }));
    const m = await run(l);
    expect(codes(m)).toContain("COMMITMENT_ROW_UNREAD");
    expect(roots(m)).toEqual([]);
  });
});

describe("follow-up (a): the quote reader must not go blind (modelled on assertNoQuoteLinkedReservationDeposit)", () => {
  /** R1 carries headQuoteId and an origin reservation whose deposit is a KEPT HELD one. */
  async function blindWorld(suffix: string, depositQuote: "none" | "same") {
    const l = await lineage(suffix);
    const ids = await l.w.t.run(async (ctx) => {
      const deposit = await ctx.db.insert("deposits", {
        orgId: l.w.orgId, customerId: l.customerId, vehicleId: l.vehicleId, amount: 1, amountMinor: 1000, currency: "JOD", status: "HELD", holdActive: false,
        createdBy: l.w.actorId, createdAt: 1, ...(depositQuote === "same" && l.quoteId ? { quoteId: l.quoteId } : {}),
      });
      const reservation = await ctx.db.insert("vehicleReservations", {
        orgId: l.w.orgId, vehicleId: l.vehicleId, customerId: l.customerId, status: "RELEASED", reservedBy: l.w.actorId, reservedAt: 1, depositId: deposit,
      });
      await ctx.db.patch(l.r1, { originReservationId: reservation });
      return { deposit, reservation };
    });
    return { l, ...ids };
  }

  test("a leaving root that is the only path to a kept live reservation deposit not on its quote refuses COMMITMENT_QUOTE_READER_BLIND", async () => {
    const { l } = await blindWorld("blind-none", "none");
    expect(l.quoteId).toBeDefined(); // the seeded application carries a quote: the rule under test needs one
    const m = await run(l);
    expect(codes(m)).toContain("COMMITMENT_QUOTE_READER_BLIND");
    expect(m.ok).toBe(false);
  });

  test("twin: the same deposit IS on the root's quote (the quote reader still finds it): no BLIND refusal", async () => {
    const { l } = await blindWorld("blind-same", "same");
    const m = await run(l);
    expect(codes(m)).not.toContain("COMMITMENT_QUOTE_READER_BLIND");
  });

  test("a leaving RESERVATION claim that is the only path to a kept live deposit not on its quote refuses COMMITMENT_QUOTE_READER_BLIND", async () => {
    const l = await lineage("blind-claim");
    const ids = await l.w.t.run(async (ctx) => {
      const deposit = await ctx.db.insert("deposits", {
        orgId: l.w.orgId, customerId: l.customerId, vehicleId: l.vehicleId, amount: 1, amountMinor: 1000, currency: "JOD", status: "HELD", holdActive: false, createdBy: l.w.actorId, createdAt: 1,
      });
      const reservation = await ctx.db.insert("vehicleReservations", {
        orgId: l.w.orgId, vehicleId: l.vehicleId, customerId: l.customerId, status: "RELEASED", reservedBy: l.w.actorId, reservedAt: 1,
      });
      return { deposit, reservation };
    });
    const quote = l.quoteId ?? (await l.w.t.run(async (ctx) => (await ctx.db.get(l.app))!.quoteId));
    await l.w.t.run((ctx) => ctx.db.patch(l.c2, { rootId: l.r1, evidenceKind: "RESERVATION", reservationId: ids.reservation, applicationId: undefined, depositId: ids.deposit, quoteId: quote } as never));
    const m = await run(l);
    expect(quote).toBeDefined();
    expect(codes(m)).toContain("COMMITMENT_QUOTE_READER_BLIND");
  });

  test("a leaving root whose origin reservation was not read refuses COMMITMENT_ROW_UNREAD", async () => {
    const { l, reservation } = await blindWorld("blind-unread", "none");
    await l.w.t.run((ctx) => ctx.db.delete(reservation));
    const m = await run(l);
    expect(codes(m)).toContain("COMMITMENT_ROW_UNREAD");
  });
});

describe("follow-up (b): every secondary id of a leaving claim naming a KEPT live row is COMMITMENT_EVIDENCE_LIVE", () => {
  const secondary = async (suffix: string, extra: (l: Lineage) => Promise<Partial<Doc<"vehicleCommitmentClaims">>>): Promise<Manifest> => {
    const l = await lineage(suffix);
    const fields = await extra(l);
    await l.w.t.run((ctx) => ctx.db.patch(l.c2, fields as never));
    return run(l);
  };
  const deposit = (l: Lineage, status: Doc<"deposits">["status"], extra: Partial<Doc<"deposits">> = {}) => l.w.t.run((ctx) => ctx.db.insert("deposits", {
    orgId: l.w.orgId, customerId: l.customerId, vehicleId: l.vehicleId, amount: 1, amountMinor: 1000, currency: "JOD", status, holdActive: false, createdBy: l.w.actorId, createdAt: 1, ...extra,
  }));

  test.each([["HELD", true], ["APPLIED", true], ["REFUNDED", false]] as const)("a secondary depositId of a %s kept deposit: refuses = %s", async (status, refuses) => {
    const m = await secondary(`sec-deposit-${status}`, async (l) => ({ depositId: await deposit(l, status) }));
    expect(codes(m).includes("COMMITMENT_EVIDENCE_LIVE")).toBe(refuses);
  });

  test("a secondary depositId of a kept deposit that is deleted is not live", async () => {
    const m = await secondary("sec-deposit-deleted", async (l) => ({ depositId: await deposit(l, "HELD", { isDeleted: true }) }));
    expect(codes(m)).not.toContain("COMMITMENT_EVIDENCE_LIVE");
  });

  test("a secondary reservation id of a kept reservation refuses", async () => {
    const m = await secondary("sec-reservation", async (l) => ({
      reservationId: await l.w.t.run((ctx) => ctx.db.insert("vehicleReservations", {
        orgId: l.w.orgId, vehicleId: l.vehicleId, customerId: l.customerId, status: "RELEASED", reservedBy: l.w.actorId, reservedAt: 1,
      })),
    }));
    expect(codes(m)).toContain("COMMITMENT_EVIDENCE_LIVE");
  });

});

describe("follow-up (c): a SLICED deposit names its claim through its hold rows", () => {
  const sliced = async (suffix: string, holdPointsTo: "other" | "nothing") => {
    const l = await lineage(suffix);
    const ids = await l.w.t.run(async (ctx) => {
      const keptRoot = await ctx.db.insert("commitmentRoots", {
        orgId: l.w.orgId, vehicleId: l.vehicleId, customerId: l.customerId, status: "OPEN", openedAt: 9, openedBy: l.w.actorId,
      });
      const keptClaim = await ctx.db.insert("vehicleCommitmentClaims", {
        orgId: l.w.orgId, rootId: keptRoot, vehicleId: l.vehicleId, evidenceKind: "DEPOSIT", status: "ACTIVE", createdAt: 9, createdBy: l.w.actorId,
      } as never);
      const dep = await ctx.db.insert("deposits", {
        orgId: l.w.orgId, customerId: l.customerId, vehicleId: l.vehicleId, amount: 1, amountMinor: 1000, currency: "JOD", status: "REFUNDED", holdActive: false,
        usesVehicleHoldRows: true, createdBy: l.w.actorId, createdAt: 1,
      });
      await ctx.db.insert("depositVehicleHolds", {
        orgId: l.w.orgId, depositId: dep, vehicleId: l.vehicleId, active: false, createdAt: 1, allocationStatus: "RESOLVED",
        ...(holdPointsTo === "other" ? { sourceCommitmentClaimId: keptClaim } : {}),
      });
      return { dep };
    });
    // The bound root's own claim rests on the sliced deposit (kept, REFUNDED: the phase 1c allowance applies only when it is BOUND to this claim).
    await l.w.t.run((ctx) => ctx.db.delete(l.c2));
    await l.w.t.run((ctx) => ctx.db.insert("vehicleCommitmentClaims", {
      orgId: l.w.orgId, rootId: l.r1, vehicleId: l.vehicleId, evidenceKind: "DEPOSIT", status: "RELEASED", depositId: ids.dep, createdAt: 1, createdBy: l.w.actorId,
    } as never));
    return run(l);
  };

  test("the hold row of a sliced REFUNDED deposit names ANOTHER kept claim: the deposit is that claim's evidence, so this claim refuses", async () => {
    expect(codes(await sliced("slice-other", "other"))).toContain("COMMITMENT_EVIDENCE_LIVE");
  });

  test("twin: the hold row names no claim: the claim leaves", async () => {
    const m = await sliced("slice-nothing", "nothing");
    expect(codes(m)).not.toContain("COMMITMENT_EVIDENCE_LIVE");
  });
});

describe("follow-up (d): an unread or deleted evidence row or root refuses for EVERY claim status", () => {
  test.each(["ACTIVE", "RELEASED", "CONSUMED"] as const)("a %s claim whose evidence deposit is a KEPT but DELETED row refuses COMMITMENT_ROW_UNREAD", async (status) => {
    const l = await lineage(`unread-deleted-${status}`);
    const dep = await l.w.t.run((ctx) => ctx.db.insert("deposits", {
      orgId: l.w.orgId, customerId: l.customerId, vehicleId: l.vehicleId, amount: 1, amountMinor: 1000, currency: "JOD", status: "REFUNDED", holdActive: false, isDeleted: true,
      createdBy: l.w.actorId, createdAt: 1,
    }));
    await l.w.t.run((ctx) => ctx.db.delete(l.c2));
    await l.w.t.run((ctx) => ctx.db.insert("vehicleCommitmentClaims", {
      orgId: l.w.orgId, rootId: l.r1, vehicleId: l.vehicleId, evidenceKind: "DEPOSIT", status, depositId: dep, createdAt: 1, createdBy: l.w.actorId,
      ...(status === "CONSUMED" ? { consumedBySaleId: l.sale } : {}),
    } as never));
    expect(codes(await run(l))).toContain("COMMITMENT_ROW_UNREAD");
  });

  test("a claim with no defining evidence id at all cannot be judged: COMMITMENT_ROW_UNREAD", async () => {
    const l = await lineage("unread-none");
    await l.w.t.run((ctx) => ctx.db.patch(l.c2, { applicationId: undefined } as never));
    expect(codes(await run(l))).toContain("COMMITMENT_ROW_UNREAD");
  });
});

describe("follow-up (f): an approved claim id never lifts anything and is reported", () => {
  test("a claim id in approvedLiveRowIds (a claim is judged by its rows, not by an id) refuses APPROVED_ROW_NOT_IN_PURGE", async () => {
    const l = await lineage("ledger-claim");
    const m = await preview(l.w, { saleIds: [l.sale], applicationIds: [l.app] }, [], [l.c2]);
    expect(codes(m)).toContain("APPROVED_ROW_NOT_IN_PURGE");
    expect(m.ok).toBe(false);
  });
});

describe("follow-up (e): once a read bound is hit every derived judgment is skipped, and OVER_BOUND alone keeps ok false", () => {
  const bounded = (l: Lineage, approvedLive: string[] = []) => l.w.t.run((ctx) => buildPurgeManifest(
    ctx, l.w.orgId, { saleIds: [l.sale], applicationIds: [l.app], expenseIds: [], transferEventIds: [] }, [], approvedLive, [], { perTableCap: 2, totalDocs: 24_000, totalRanges: 4000 },
  ));

  test("with a table over its cap, a world that WOULD refuse derived judgments (a kept OPEN successor) reports only OVER_BOUND", async () => {
    const l = await lineage("bound-derived");
    await l.w.t.run((ctx) => ctx.db.insert("commitmentRoots", {
      orgId: l.w.orgId, vehicleId: l.vehicleId, customerId: l.customerId, status: "OPEN", openedAt: 5, openedBy: l.w.actorId, restoredFromRootId: l.r2,
    }));
    const m = await bounded(l, ["not-a-row"]);
    expect([...new Set(m.refusals.map((r) => r.code))]).toEqual(["OVER_BOUND"]);
    expect(m.ok).toBe(false);
  });

  test("OVER_BOUND alone (nothing else wrong) still gives ok = false", async () => {
    const l = await lineage("bound-alone");
    const m = await bounded(l);
    expect(m.refusals.every((r) => r.code === "OVER_BOUND")).toBe(true);
    expect(m.refusals.length).toBeGreaterThan(0);
    expect(m.ok).toBe(false);
  });
});

describe("round 1 (review) R2: a standalone RELEASED lineage (no CONSUMED member) of a purged application leaves whole", () => {
  /** Deal 0 fully reversed and purged by its application; one RELEASED root with `claims` FINANCE claims on that application. */
  async function released(suffix: string, claims = 2) {
    const w = await seedWorld(suffix);
    await reverseDeal(w, 0);
    const app = w.targets[0].applicationId as Id<"financeApplications">;
    const made = await w.t.run(async (ctx) => {
      const a = (await ctx.db.get(app))!;
      const root = await ctx.db.insert("commitmentRoots", { orgId: w.orgId, vehicleId: a.vehicleId, customerId: a.customerId, status: "RELEASED", openedAt: 1, openedBy: w.actorId, closedAt: 2 });
      const ids: Id<"vehicleCommitmentClaims">[] = [];
      for (let i = 0; i < claims; i += 1) {
        ids.push(await ctx.db.insert("vehicleCommitmentClaims", { orgId: w.orgId, rootId: root, vehicleId: a.vehicleId, evidenceKind: "FINANCE", status: "RELEASED", applicationId: app, createdAt: 1 + i, createdBy: w.actorId } as never));
      }
      return { root, ids, customerId: a.customerId, vehicleId: a.vehicleId };
    });
    return { w, app, ...made };
  }
  const go = (r: { w: World; app: Id<"financeApplications"> }, live: string[] = []) => preview(r.w, { applicationIds: [r.app] }, [], live);

  test("a RELEASED-only lineage seeded by a claim on a purged application joins with all its claims: ok", async () => {
    const r = await released("r2-ok");
    const m = await go(r);
    expect(m.refusals).toEqual([]);
    expect(m.ok).toBe(true);
    expect(m.idsByTable.commitmentRoots).toEqual([r.root]);
    expect([...(m.idsByTable.vehicleCommitmentClaims ?? [])].sort((a, b) => a.localeCompare(b))).toEqual([...r.ids].sort((a, b) => a.localeCompare(b)));
  });

  test("one claim of the lineage rests on KEPT evidence: the whole lineage refuses COMMITMENT_EVIDENCE_KEPT and nothing of it leaves", async () => {
    const r = await released("r2-kept-member");
    const dep = await r.w.t.run((ctx) => ctx.db.insert("deposits", {
      orgId: r.w.orgId, customerId: r.customerId, vehicleId: r.vehicleId, amount: 1, amountMinor: 1000, currency: "JOD", status: "REFUNDED", holdActive: false, createdBy: r.w.actorId, createdAt: 1,
    }));
    await r.w.t.run((ctx) => ctx.db.patch(r.ids[1], { evidenceKind: "DEPOSIT", depositId: dep, applicationId: undefined } as never));
    const m = await go(r);
    expect(codes(m)).toContain("COMMITMENT_EVIDENCE_KEPT");
    expect(m.ok).toBe(false);
    expect(m.idsByTable.commitmentRoots ?? []).toEqual([]);
  });

  test("a real customer's RELEASED root whose claims rest on a kept CANCELLED application and a kept REFUNDED deposit never joins, whatever is approved", async () => {
    const r = await released("r2-real", 0);
    const keptApp = r.w.targets[1].applicationId as Id<"financeApplications">;
    const dep = await r.w.t.run((ctx) => ctx.db.insert("deposits", {
      orgId: r.w.orgId, customerId: r.customerId, vehicleId: r.vehicleId, amount: 1, amountMinor: 1000, currency: "JOD", status: "REFUNDED", holdActive: false, createdBy: r.w.actorId, createdAt: 1,
    }));
    const claims = await r.w.t.run(async (ctx) => [
      await ctx.db.insert("vehicleCommitmentClaims", { orgId: r.w.orgId, rootId: r.root, vehicleId: r.vehicleId, evidenceKind: "FINANCE", status: "RELEASED", applicationId: keptApp, createdAt: 1, createdBy: r.w.actorId } as never),
      await ctx.db.insert("vehicleCommitmentClaims", { orgId: r.w.orgId, rootId: r.root, vehicleId: r.vehicleId, evidenceKind: "DEPOSIT", status: "RELEASED", depositId: dep, createdAt: 2, createdBy: r.w.actorId } as never),
    ]);
    const m = await go(r, [r.root, ...claims]);
    expect(m.idsByTable.commitmentRoots ?? []).toEqual([]);
    expect(m.idsByTable.vehicleCommitmentClaims ?? []).toEqual([]);
    expect(codes(m)).toContain("APPROVED_ROW_NOT_IN_PURGE");
    // the lineage is not touched by this purge (no claim rests on purged evidence): it must not even be judged, so no lineage refusal appears
    expect(codes(m).filter((code) => code.startsWith("COMMITMENT_"))).toEqual([]);
  });

  test("a kept row that still names a member (a deposit's single claim pointer) refuses COMMITMENT_SHARED_LINEAGE", async () => {
    const r = await released("r2-kept-referrer");
    await r.w.t.run((ctx) => ctx.db.insert("deposits", {
      orgId: r.w.orgId, customerId: r.customerId, vehicleId: r.vehicleId, amount: 1, amountMinor: 1000, currency: "JOD", status: "HELD", holdActive: false, createdBy: r.w.actorId, createdAt: 1,
      singleVehicleCommitmentClaimId: r.ids[0],
    }));
    const m = await go(r);
    expect(codes(m)).toContain("COMMITMENT_SHARED_LINEAGE");
    expect(m.ok).toBe(false);
  });

  test("an ACTIVE claim in a standalone lineage (not RELEASED) keeps the whole lineage: COMMITMENT_SHARED_LINEAGE, nothing of it leaves", async () => {
    const r = await released("r2-active-claim");
    await r.w.t.run((ctx) => ctx.db.patch(r.ids[0], { status: "ACTIVE" }));
    const m = await go(r);
    expect(m.refusals.some((x) => x.code === "COMMITMENT_SHARED_LINEAGE" && x.detail.includes("standalone"))).toBe(true);
    expect(m.idsByTable.commitmentRoots ?? []).toEqual([]);
  });

  test("an OPEN member next to the RELEASED root refuses COMMITMENT_CURRENT_FOR_VEHICLE and no root leaves", async () => {
    const r = await released("r2-open");
    await r.w.t.run((ctx) => ctx.db.insert("commitmentRoots", { orgId: r.w.orgId, vehicleId: r.vehicleId, customerId: r.customerId, status: "OPEN", openedAt: 5, openedBy: r.w.actorId, restoredFromRootId: r.root }));
    const m = await go(r);
    expect(codes(m)).toContain("COMMITMENT_CURRENT_FOR_VEHICLE");
    expect(m.idsByTable.commitmentRoots ?? []).toEqual([]);
  });
});

describe("round 1 (review): guards that had no test of their own", () => {
  test("LA/LN: a successor root CONSUMED by a KEPT sale does not join; the whole lineage stays (COMMITMENT_SHARED_LINEAGE)", async () => {
    const l = await lineage("g-kept-successor-sale");
    const keptSale = await l.w.t.run((ctx) => ctx.db.insert("sales", {
      orgId: l.w.orgId, vehicleId: l.vehicleId, customerId: l.customerId, salespersonId: l.w.actorId, salePrice: 1, saleDate: 1, status: "COMPLETED",
    } as never));
    const r3 = await l.w.t.run((ctx) => ctx.db.insert("commitmentRoots", {
      orgId: l.w.orgId, vehicleId: l.vehicleId, customerId: l.customerId, status: "CONSUMED", openedAt: 5, openedBy: l.w.actorId, closedAt: 6, consumedBySaleId: keptSale, restoredFromRootId: l.r2,
    }));
    const m = await run(l);
    expect(codes(m)).toContain("COMMITMENT_SHARED_LINEAGE");
    expect(m.ok).toBe(false);
    expect(roots(m)).toEqual([]);
    expect(roots(m)).not.toContain(r3);
  });

  test("CA: a RELEASED claim whose root row is gone refuses COMMITMENT_ROW_UNREAD on the claim itself", async () => {
    const l = await lineage("g-unread-root");
    const ghost = await l.w.t.run(async (ctx) => {
      const root = await ctx.db.insert("commitmentRoots", { orgId: l.w.orgId, vehicleId: l.vehicleId, customerId: l.customerId, status: "RELEASED", openedAt: 9, openedBy: l.w.actorId, closedAt: 10 });
      const claim = await ctx.db.insert("vehicleCommitmentClaims", { orgId: l.w.orgId, rootId: root, vehicleId: l.vehicleId, evidenceKind: "FINANCE", status: "RELEASED", applicationId: l.app, createdAt: 9, createdBy: l.w.actorId } as never);
      await ctx.db.delete(root);
      return claim;
    });
    const m = await run(l);
    expect(m.ok).toBe(false);
    expect(m.idsByTable.vehicleCommitmentClaims ?? []).toContain(ghost);
    expect(m.refusals.some((r) => r.code === "COMMITMENT_ROW_UNREAD" && r.table === "vehicleCommitmentClaims")).toBe(true);
  });

  test("CF: a leaving claim that also names a KEPT live application (secondary reference) refuses COMMITMENT_EVIDENCE_LIVE", async () => {
    const l = await lineage("g-secondary-application");
    const deposit = await l.w.t.run((ctx) => ctx.db.insert("deposits", {
      orgId: l.w.orgId, customerId: l.customerId, vehicleId: l.vehicleId, amount: 1, amountMinor: 1000, currency: "JOD", status: "REFUNDED", holdActive: false, createdBy: l.w.actorId, createdAt: 1,
    }));
    const keptApp = l.w.targets[1].applicationId as Id<"financeApplications">;
    // the seeded deals are cancelled; a LIVE application is what the rule is about
    await l.w.t.run((ctx) => ctx.db.patch(keptApp, { status: "APPROVED" }));
    await l.w.t.run((ctx) => ctx.db.delete(l.c2));
    await l.w.t.run((ctx) => ctx.db.insert("vehicleCommitmentClaims", {
      orgId: l.w.orgId, rootId: l.r1, vehicleId: l.vehicleId, evidenceKind: "DEPOSIT", status: "ACTIVE", depositId: deposit, applicationId: keptApp, createdAt: 1, createdBy: l.w.actorId,
    } as never));
    const m = await run(l);
    expect(m.refusals.some((r) => r.code === "COMMITMENT_EVIDENCE_LIVE" && r.table === "vehicleCommitmentClaims")).toBe(true);
    expect(m.ok).toBe(false);
  });
});



