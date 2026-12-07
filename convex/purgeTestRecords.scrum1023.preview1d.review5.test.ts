import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { seedWorld as seedWorldWith, OCT_20 } from "../test-utils/scrum987Fixture";
import { DEPOSIT_MINOR } from "../test-utils/purgeDeposits1dFixture";
import { codes, preview, type Manifest } from "../test-utils/purgePreview";
import type { Id } from "./_generated/dataModel";
import { checkLiveApplicationOnKeptDeposit } from "./utils/purgeLegacyProofs";
import { PurgeSet, type ManifestRefusal, type Row } from "./utils/purgeSurvivors";

/**
 * SCRUM-1023 Phase 1d, REVIEW ROUND 5 (B5): a purged depositApplications row on a KEPT deposit that is still LIVE (APPLIED or
 * REVERSING) changes that deposit's live applied amount (convex/utils/depositApplications.ts liveAppliedMinorForDeposit), so it
 * refuses whatever the owner approved. A REVERSED one is outside that sum and may leave (subject to the report guard).
 * Read-only: the dry run never writes.
 */

const MODULES = import.meta.glob("./**/*.*s");
const seedWorld = (suffix: string) => seedWorldWith(MODULES, suffix, {});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(OCT_20));
});
afterEach(() => { vi.useRealTimers(); });

interface Shape { status: string; treatment?: string; depositStatus?: string; receipt?: Record<string, unknown>; approve?: boolean }

/** A purged (cancelled, deleted) sale whose application row names a KEPT deposit with one legacy IN receipt. */
async function keptDepositApplication(suffix: string, shape: Shape): Promise<{ m: Manifest; applicationId: Id<"depositApplications">; keptDeposit: Id<"deposits"> }> {
  const w = await seedWorld(suffix);
  const made = await w.t.run(async (ctx) => {
    const app = (await ctx.db.get(w.targets[0].applicationId as Id<"financeApplications">))!;
    const sale = await ctx.db.insert("sales", {
      orgId: w.orgId, vehicleId: app.vehicleId, customerId: app.customerId, salespersonId: w.actorId, salePrice: 1, saleDate: 1, status: "CANCELLED", isDeleted: true,
    } as never);
    const dep = await ctx.db.insert("deposits", {
      orgId: w.orgId, customerId: app.customerId, vehicleId: app.vehicleId, amount: 50, amountMinor: DEPOSIT_MINOR, currency: "JOD", status: shape.depositStatus ?? "APPLIED", holdActive: false,
      createdBy: w.actorId, createdAt: 1,
    } as never);
    const applicationId = await ctx.db.insert("depositApplications", {
      orgId: w.orgId, depositId: dep, vehicleId: app.vehicleId, saleId: sale, customerId: app.customerId, amountMinor: DEPOSIT_MINOR, currency: "JOD",
      treatment: shape.treatment ?? "CUSTOMER_RECEIVABLE", eventType: "DEPOSIT_APPLIED", eventSourceType: "deposit", eventSourceId: "s", eventVersion: 1, eventIdempotencyKey: `k-${suffix}`,
      status: shape.status, appliedAt: 1, appliedBy: w.actorId,
    } as never);
    if (shape.receipt) {
      await ctx.db.insert("transactions", {
        orgId: w.orgId, type: "IN", amount: 50, date: OCT_20, category: "DEPOSIT", description: "kept receipt", depositId: dep, ...shape.receipt,
      } as never);
    }
    return { saleId: sale, keptDeposit: dep, applicationId };
  });
  // A live application is a live-state row the owner may approve; a REVERSED one lifts nothing, and approving it is itself refused.
  const approved = shape.approve === false || shape.status === "REVERSED" ? [] : [made.applicationId];
  return { m: await preview(w, { saleIds: [made.saleId] }, [], approved), applicationId: made.applicationId, keptDeposit: made.keptDeposit };
}

const LIVE = "LIVE_APPLICATION_ON_KEPT_DEPOSIT";
const excluded = { excludedFromRevenue: true };

describe("B5: a LIVE purged application of a KEPT deposit refuses, approved or not", () => {
  test("K0 control: a REVERSED application whose receipt is excluded leaves (the production shape: FINANCED_SALE_CONSIDERATION)", async () => {
    const { m, applicationId } = await keptDepositApplication("b5-k0", { status: "REVERSED", treatment: "FINANCED_SALE_CONSIDERATION", receipt: excluded });
    expect(m.refusals).toEqual([]);
    expect(m.ok).toBe(true);
    expect(m.idsByTable.depositApplications).toEqual([applicationId]);
  });

  test("K1: an APPLIED application, no receipt, id approved: refuses", async () => {
    const { m, keptDeposit } = await keptDepositApplication("b5-k1", { status: "APPLIED" });
    expect(m.ok).toBe(false);
    expect(codes(m)).toContain(LIVE);
    expect(Object.values(m.idsByTable).flat()).not.toContain(keptDeposit);
  });

  test("K2: an APPLIED application whose receipt IS excluded from revenue, id approved: still refuses", async () => {
    const { m } = await keptDepositApplication("b5-k2", { status: "APPLIED", receipt: excluded });
    expect(m.ok).toBe(false);
    expect(codes(m)).toContain(LIVE);
  });

  test("K3: a REVERSING application, id approved: refuses", async () => {
    const { m } = await keptDepositApplication("b5-k3", { status: "REVERSING", receipt: excluded });
    expect(m.ok).toBe(false);
    expect(codes(m)).toContain(LIVE);
  });

  test.each(["HELD", "APPLIED"])("the kept deposit's own status (%s) does not matter: an APPLIED application refuses", async (depositStatus) => {
    const { m } = await keptDepositApplication(`b5-dep-${depositStatus}`, { status: "APPLIED", depositStatus, receipt: excluded });
    expect(codes(m)).toContain(LIVE);
  });

  test.each(["CUSTOMER_RECEIVABLE", "SUPPLIER_SETTLEMENT", "FINANCED_SALE_CONSIDERATION"])("treatment %s: an APPLIED application refuses", async (treatment) => {
    const { m } = await keptDepositApplication(`b5-tr-${treatment}`, { status: "APPLIED", treatment, receipt: excluded });
    expect(codes(m)).toContain(LIVE);
  });

  test("the refusal does not depend on the approval: the id NOT approved refuses with the same code", async () => {
    const { m } = await keptDepositApplication("b5-unapproved", { status: "APPLIED", receipt: excluded, approve: false });
    expect(codes(m)).toContain(LIVE);
  });

  test("a REVERSED application whose receipt is NOT excluded still refuses the report guard only (the existing guard is kept)", async () => {
    const { m } = await keptDepositApplication("b5-report", { status: "REVERSED", receipt: {} });
    expect(codes(m)).toEqual(["KEPT_DEPOSIT_REPORT_SHIFT"]);
  });
});

describe("checkLiveApplicationOnKeptDeposit judges only a PURGED application of a KEPT deposit", () => {
  const judge = (inSet: string[], deposits: string[], apps: Row[]): number => {
    const set = new PurgeSet();
    for (const id of inSet) set.add(id.startsWith("dep") ? "deposits" : "depositApplications", id);
    const out: ManifestRefusal[] = [];
    checkLiveApplicationOnKeptDeposit(set, new Map<string, Row[]>([["deposits", deposits.map((_id) => ({ _id }))], ["depositApplications", apps]]), out);
    return out.reduce((n, r) => n + r.count, 0);
  };
  const app = (_id: string, depositId: string, status: string): Row => ({ _id, depositId, status });

  test("the purged live application of a kept deposit counts; the same row KEPT does not; a deposit that is itself purged does not", () => {
    expect(judge(["app-a"], ["dep-kept"], [app("app-a", "dep-kept", "APPLIED")])).toBe(1);
    expect(judge([], ["dep-kept"], [app("app-a", "dep-kept", "APPLIED")])).toBe(0);
    expect(judge(["app-a", "dep-gone"], ["dep-gone"], [app("app-a", "dep-gone", "APPLIED")])).toBe(0);
    expect(judge(["app-a"], ["dep-kept"], [app("app-a", "dep-other", "APPLIED")])).toBe(0);
    expect(judge(["app-a"], ["dep-kept"], [app("app-a", "dep-kept", "REVERSED")])).toBe(0);
    expect(judge(["app-a", "app-b"], ["dep-kept"], [app("app-a", "dep-kept", "REVERSING"), app("app-b", "dep-kept", "APPLIED")])).toBe(2);
  });
});