// @vitest-environment node
// NON-PILOT-CERTIFYING: the one-time door posts partner and payroll movements the pilot switches keep closed; it is not a pilot door and certifies nothing about them.
// SCRUM-1083 (finding, HIGH): the payroll and advance events the November close wrote through the ordinary payroll hooks
// (PAYROLL_ACCRUED, PAYROLL_PAID, EMPLOYEE_ADVANCE_PAID, EMPLOYEE_ADVANCE_RECOVERED) cannot be reversed at any reversal door;
// the same event types of every other run, advance and recovery still can.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { dbSnapshot } from "../test-utils/dbSnapshot";
import { applyRef, seedDoorWorld, seedHookRef, type DoorWorld } from "../test-utils/scrum1083DoorFixture";
import { DEC_2_NOON, HARNESS_MODULES, reverseDirectRef, reverseWorkflowRef } from "../test-utils/scrum1083Fixture";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { enqueuePendingReversal } from "./accounting/outboxIngress";
import schema from "./schema";
import { SCRUM1083_CLOSE_INSTANT } from "./utils/scrum1083CloseEntryPayload";
import type { DoorTargets } from "./utils/scrum1083DoorTargets";
import { SCRUM1083_PAID_AT, type PartnerMovementTarget } from "./utils/scrum1083Targets";

const allow = vi.hoisted(() => ({
  door: undefined as unknown, org: undefined as string | undefined, movements: undefined as unknown, increase: undefined as unknown,
}));
vi.mock("./utils/scrum1083DoorTargets", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./utils/scrum1083DoorTargets")>();
  return { ...actual, get SCRUM1083_DOOR() { return (allow.door as DoorTargets | undefined) ?? actual.SCRUM1083_DOOR; } };
});
vi.mock("./utils/scrum1083Targets", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./utils/scrum1083Targets")>();
  return {
    ...actual,
    get SCRUM1083_ORG_ID() { return allow.org ?? actual.SCRUM1083_ORG_ID; },
    get SCRUM1083_PARTNER_MOVEMENTS() { return (allow.movements as ReadonlyArray<PartnerMovementTarget> | undefined) ?? actual.SCRUM1083_PARTNER_MOVEMENTS; },
    get SCRUM1083_PAYABLE_INCREASE() { return (allow.increase as typeof actual.SCRUM1083_PAYABLE_INCREASE | undefined) ?? actual.SCRUM1083_PAYABLE_INCREASE; },
  };
});
const MODULES = { ...import.meta.glob("./**/*.*s"), ...HARNESS_MODULES };
const allTables = Object.keys(schema.tables);
/** What a refused reversal must leave exactly as it was: the ledger and the payroll and advance rows. */
const MONEY_TABLES = [
  "accountingEvents", "journalEntries", "journalLines", "accountBalanceSnapshots", "payrollRuns", "payrollItems", "employeeAdvances", "employeeAdvanceRecoveries",
] as const;
const CODE = "NOVEMBER_CLOSE_OCCURRENCE_NOT_REVERSIBLE";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(DEC_2_NOON));
});
afterEach(() => {
  vi.useRealTimers();
  allow.door = undefined; allow.org = undefined; allow.movements = undefined; allow.increase = undefined;
});

/** A fresh organisation with the close applied, so a test that did reverse something cannot leak into the next. */
let counter = 0;
async function world(): Promise<DoorWorld> {
  counter += 1;
  const w = await seedDoorWorld(MODULES, `occ${counter}`);
  allow.door = w.targets; allow.org = String(w.orgId); allow.movements = w.movements; allow.increase = w.increase;
  await w.t.mutation(applyRef, { actorId: w.ownerId, confirm: "SCRUM-1083", mode: "apply" });
  return w;
}
type CloseKind = "PAYROLL_ACCRUED" | "PAYROLL_PAID" | "EMPLOYEE_ADVANCE_PAID" | "EMPLOYEE_ADVANCE_RECOVERED";
const KINDS: ReadonlyArray<CloseKind> = ["PAYROLL_ACCRUED", "PAYROLL_PAID", "EMPLOYEE_ADVANCE_PAID", "EMPLOYEE_ADVANCE_RECOVERED"];

/** The POSTED event of `kind` that the door wrote: found by the row it points at carrying the close instant. */
async function closeEvent(w: DoorWorld, kind: CloseKind): Promise<Doc<"accountingEvents">> {
  const found = await w.t.run(async (ctx) => {
    const events = (await ctx.db.query("accountingEvents").collect()).filter((e) => e.orgId === w.orgId && e.eventType === kind && e.status === "POSTED");
    for (const event of events) {
      if (kind === "PAYROLL_ACCRUED" || kind === "PAYROLL_PAID") {
        const item = await ctx.db.get(ctx.db.normalizeId("payrollItems", event.sourceId.replace(/^(accrued|paid)_/, "")) as Id<"payrollItems">);
        if (item?.createdAt === SCRUM1083_PAID_AT) return event;
      } else if (kind === "EMPLOYEE_ADVANCE_PAID") {
        const advance = await ctx.db.get(ctx.db.normalizeId("employeeAdvances", event.sourceId) as Id<"employeeAdvances">);
        if (advance?.createdAt === SCRUM1083_PAID_AT) return event;
      } else {
        const recovery = await ctx.db.get(ctx.db.normalizeId("employeeAdvanceRecoveries", event.sourceId.replace(/^recovery_/, "")) as Id<"employeeAdvanceRecoveries">);
        if (recovery?.recoveredAt === SCRUM1083_PAID_AT) return event;
      }
    }
    return null;
  });
  if (!found) throw new Error(`the door wrote no ${kind} event`);
  return found;
}

async function refusedWithCode(attempt: () => Promise<unknown>): Promise<void> {
  const error = await attempt().then(() => null, (e: unknown) => e as { data?: { code?: string }; message?: string });
  expect(error, "the reversal must be refused").not.toBeNull();
  expect(error?.data?.code ?? error?.message).toBe(CODE);
}

/** A REVERSE row written straight into the outbox, as if queued before any refusal existed. */
async function queuedReversal(w: DoorWorld, original: Doc<"accountingEvents">, key: string): Promise<Id<"pendingAccountingEvents">> {
  return await w.t.run((ctx) => ctx.db.insert("pendingAccountingEvents", {
    orgId: w.orgId, kind: "REVERSE", status: "PENDING", idempotencyKey: key, accountingDate: DEC_2_NOON, actorId: w.ownerId,
    reason: "attempt", attempts: 0, createdAt: Date.now(), sourceType: original.sourceType, sourceId: original.sourceId, originalEventId: original._id,
  }));
}
describe("the close's own payroll and advance events cannot be reversed at any door", () => {
  test("the close instant of the permanent leaf is the instant the door writes", () => {
    expect(SCRUM1083_CLOSE_INSTANT).toBe(SCRUM1083_PAID_AT);
  });

  // The scenario record regression/scenarios/money/scrum1083-close-payroll-accrual-cannot-be-reversed.scenario.json names this test.
  test("reversing the close payroll accrual through the ledger is refused and the books stay as closed", async () => {
    const w = await world();
    const original = await closeEvent(w, "PAYROLL_ACCRUED");
    const before = await dbSnapshot(w.t, allTables);
    await refusedWithCode(() => w.asOwner.mutation(internal.accountingLedger.reverse, {
      orgId: w.orgId, originalEventId: original._id, reversalDate: Date.UTC(2026, 10, 30), reason: "attempt", idempotencyKey: "rev-scenario-accrual",
    }));
    expect(await dbSnapshot(w.t, allTables)).toEqual(before);
  }, 120_000);

  describe.each(KINDS)("%s", (kind) => {
    test("internal accountingLedger.reverse refuses and writes nothing", async () => {
      const w = await world();
      const original = await closeEvent(w, kind);
      const before = await dbSnapshot(w.t, allTables);
      await refusedWithCode(() => w.asOwner.mutation(internal.accountingLedger.reverse, {
        orgId: w.orgId, originalEventId: original._id, reversalDate: Date.UTC(2026, 10, 30), reason: "attempt", idempotencyKey: `rev-ledger-${kind}`,
      }));
      expect(await dbSnapshot(w.t, allTables)).toEqual(before);
    }, 120_000);

    test("the engine refuses a reversal dated in November and writes nothing", async () => {
      const w = await world();
      const original = await closeEvent(w, kind);
      const before = await dbSnapshot(w.t, allTables);
      await refusedWithCode(() => w.t.mutation(reverseDirectRef, { orgId: w.orgId, originalEventId: original._id, reversalDate: Date.UTC(2026, 10, 30), actorId: w.ownerId, key: `rev-nov-${kind}` }));
      expect(await dbSnapshot(w.t, allTables)).toEqual(before);
    }, 120_000);

    test("the workflow reversal refuses in an open period and writes nothing", async () => {
      const w = await world();
      const original = await closeEvent(w, kind);
      const before = await dbSnapshot(w.t, allTables);
      await refusedWithCode(() => w.t.mutation(reverseWorkflowRef, {
        orgId: w.orgId, sourceType: original.sourceType, sourceId: original.sourceId, eventType: kind, eventVersion: original.eventVersion,
        reversalDate: DEC_2_NOON, actorId: w.ownerId, key: `rev-wf-${kind}`,
      }));
      expect(await dbSnapshot(w.t, allTables)).toEqual(before);
    }, 120_000);

    test("the deferred workflow reversal refuses where no period is open, before queueing anything", async () => {
      const w = await world();
      const original = await closeEvent(w, kind);
      const before = await dbSnapshot(w.t, allTables);
      await refusedWithCode(() => w.t.mutation(reverseWorkflowRef, {
        orgId: w.orgId, sourceType: original.sourceType, sourceId: original.sourceId, eventType: kind, eventVersion: original.eventVersion,
        reversalDate: Date.UTC(2027, 5, 1), actorId: w.ownerId, key: `rev-wf-deferred-${kind}`,
      }));
      expect(await dbSnapshot(w.t, allTables)).toEqual(before);
      expect(await w.t.run((ctx) => ctx.db.query("pendingAccountingEvents").collect())).toEqual([]);
    }, 120_000);

    test("a REVERSE row already in the outbox is refused by the worker and reverses nothing", async () => {
      const w = await world();
      const original = await closeEvent(w, kind);
      const rowId = await queuedReversal(w, original, `rev-outbox-${kind}`);
      const before = await dbSnapshot(w.t, MONEY_TABLES);
      const claim = await w.t.mutation(internal.accountingOutbox.claimOutboxRow, { rowId });
      if (!claim.claimed) throw new Error("the row was not claimed");
      await refusedWithCode(() => w.t.mutation(internal.accountingOutbox.postOutboxRow, { rowId, attemptId: claim.attemptId, generation: claim.generation }));
      expect(await dbSnapshot(w.t, MONEY_TABLES)).toEqual(before);
      expect((await w.t.run((ctx) => ctx.db.get(original._id)))?.status).toBe("POSTED");
    }, 120_000);  });

  test.each(KINDS)("the deferred-reversal queue itself refuses a %s of the close (every enqueuer passes it)", async (kind) => {
    const w = await world();
    const original = await closeEvent(w, kind);
    const before = await dbSnapshot(w.t, allTables);
    await refusedWithCode(() => w.t.run((ctx) => enqueuePendingReversal(ctx, {
      orgId: w.orgId, originalEventId: original._id, reversalDate: Date.UTC(2027, 5, 1), reason: "attempt", actorId: w.ownerId,
      idempotencyKey: `rev-queue-${kind}`, sourceType: original.sourceType, sourceId: original.sourceId,
    })));
    expect(await dbSnapshot(w.t, allTables)).toEqual(before);
  }, 120_000);

  test("the close entries and the partner movements keep their own refusals", async () => {
    const w = await world();
    const events = await w.t.run(async (ctx) => (await ctx.db.query("accountingEvents").collect()).filter((e) => e.orgId === w.orgId && e.status === "POSTED"));
    const closeEntry = events.find((e) => e.eventType === "SCRUM1083_CLOSE_ENTRY")!;
    const partner = events.find((e) => e.sourceType === "partnerEquityTransactions")!;
    const before = await dbSnapshot(w.t, allTables);
    for (const [original, pattern] of [[closeEntry, /cannot be reversed here/], [partner, /Partner movements cannot be reversed/]] as const) {
      await expect(w.t.mutation(reverseDirectRef, { orgId: w.orgId, originalEventId: original._id, reversalDate: DEC_2_NOON, actorId: w.ownerId, key: `rev-keep-${original._id}` })).rejects.toThrow(pattern);
    }
    expect(await dbSnapshot(w.t, allTables)).toEqual(before);
  }, 120_000);
});

describe("the same event types of everything else still reverse", () => {
  const ledgerReverse = (w: DoorWorld, id: Id<"accountingEvents">, key: string) =>
    w.asOwner.mutation(internal.accountingLedger.reverse, { orgId: w.orgId, originalEventId: id, reversalDate: DEC_2_NOON, reason: "control", idempotencyKey: key });

  test("an ordinary payroll accrual of another run reverses through the ledger door, and the workflow door too", async () => {
    const w = await world();
    const ids = await w.t.run(async (ctx) => {
      const runId = await ctx.db.insert("payrollRuns", {
        orgId: w.orgId, periodYear: 2026, periodMonth: 12, currency: "JOD", status: "APPROVED", totalGrossMinor: 500_000, totalNetMinor: 500_000,
        createdBy: w.ownerId, createdAt: Date.now(), updatedAt: Date.now(),
      });
      const mk = (userId: Id<"users">) => ctx.db.insert("payrollItems", {
        orgId: w.orgId, runId, userId, baseSalaryMinor: 250_000, commissionMinor: 0, otherEarningsMinor: 0, advanceDeductionMinor: 0, otherDeductionMinor: 0,
        grossMinor: 250_000, netMinor: 250_000, currency: "JOD", createdAt: Date.now(), commissionSaleIds: [],
      });
      return { runId, one: await mk(w.users.baker), two: await mk(w.users.amer) };
    });
    for (const itemId of [ids.one, ids.two]) {
      await w.t.mutation(seedHookRef, { kind: "payrollAccrued", args: { orgId: w.orgId, itemId, runId: ids.runId, userId: w.users.baker, amountMinor: 250_000, currency: "JOD", actorId: w.ownerId, occurredAt: DEC_2_NOON } });
    }
    const keyed = (itemId: Id<"payrollItems">) => w.t.run(async (ctx) => (await ctx.db.query("accountingEvents").withIndex("by_org_idempotency", (q) => q.eq("orgId", w.orgId).eq("idempotencyKey", `payroll_accrued_${itemId}`)).unique())!);
    const first = await keyed(ids.one);
    await ledgerReverse(w, first._id, "control-accrual-ledger");
    expect((await w.t.run((ctx) => ctx.db.get(first._id)))?.status).toBe("REVERSED");
    const second = await keyed(ids.two);
    await w.t.mutation(reverseWorkflowRef, {
      orgId: w.orgId, sourceType: second.sourceType, sourceId: second.sourceId, eventType: "PAYROLL_ACCRUED", eventVersion: second.eventVersion,
      reversalDate: DEC_2_NOON, actorId: w.ownerId, key: "control-accrual-workflow",
    });
    expect((await w.t.run((ctx) => ctx.db.get(second._id)))?.status).toBe("REVERSED");
  }, 120_000);

  test("the outbox worker still reverses a queued reversal of an ordinary payroll accrual (so the refusals above test a live path)", async () => {
    const w = await world();
    const itemId = await w.t.run(async (ctx) => {
      const runId = await ctx.db.insert("payrollRuns", {
        orgId: w.orgId, periodYear: 2026, periodMonth: 12, currency: "JOD", status: "APPROVED", totalGrossMinor: 250_000, totalNetMinor: 250_000,
        createdBy: w.ownerId, createdAt: Date.now(), updatedAt: Date.now(),
      });
      const item = await ctx.db.insert("payrollItems", {
        orgId: w.orgId, runId, userId: w.users.baker, baseSalaryMinor: 250_000, commissionMinor: 0, otherEarningsMinor: 0, advanceDeductionMinor: 0, otherDeductionMinor: 0,
        grossMinor: 250_000, netMinor: 250_000, currency: "JOD", createdAt: Date.now(), commissionSaleIds: [],
      });
      await ctx.db.patch(runId, { status: "APPROVED" });
      return { runId, item };
    });
    await w.t.mutation(seedHookRef, { kind: "payrollAccrued", args: { orgId: w.orgId, itemId: itemId.item, runId: itemId.runId, userId: w.users.baker, amountMinor: 250_000, currency: "JOD", actorId: w.ownerId, occurredAt: DEC_2_NOON } });
    const accrual = await w.t.run(async (ctx) => (await ctx.db.query("accountingEvents").withIndex("by_org_idempotency", (q) => q.eq("orgId", w.orgId).eq("idempotencyKey", `payroll_accrued_${itemId.item}`)).unique())!);
    const rowId = await queuedReversal(w, accrual, "control-outbox");
    const claim = await w.t.mutation(internal.accountingOutbox.claimOutboxRow, { rowId });
    if (!claim.claimed) throw new Error("the row was not claimed");
    const done = await w.t.mutation(internal.accountingOutbox.postOutboxRow, { rowId, attemptId: claim.attemptId, generation: claim.generation });
    expect(done.outcome).toBe("POSTED");
    expect((await w.t.run((ctx) => ctx.db.get(accrual._id)))?.status).toBe("REVERSED");
  }, 120_000);

  test("an ordinary advance payment and an ordinary recovery still reverse", async () => {
    const w = await world();
    const made = await w.t.run(async (ctx) => {
      const advanceId = await ctx.db.insert("employeeAdvances", {
        orgId: w.orgId, userId: w.users.baker, amountMinor: 30_000, recoveredMinor: 10_000, currency: "JOD", date: Date.now(), method: "CASH", status: "OUTSTANDING",
        createdBy: w.ownerId, createdAt: Date.now(), updatedAt: Date.now(),
      });
      const recoveryId = await ctx.db.insert("employeeAdvanceRecoveries", {
        orgId: w.orgId, advanceId, userId: w.users.baker, amountMinor: 10_000, currency: "JOD", method: "CASH", source: "DIRECT", recoveredAt: Date.now(), recoveredBy: w.ownerId,
      });
      return { advanceId, recoveryId };
    });
    await w.t.mutation(seedHookRef, { kind: "advancePaid", args: { orgId: w.orgId, advanceId: made.advanceId, userId: w.users.baker, amountMinor: 30_000, currency: "JOD", paymentMethod: "CASH", actorId: w.ownerId, occurredAt: DEC_2_NOON } });
    await w.t.mutation(seedHookRef, { kind: "advanceRecovered", args: { orgId: w.orgId, advanceId: made.advanceId, recoveryId: made.recoveryId, userId: w.users.baker, amountMinor: 10_000, currency: "JOD", paymentMethod: "CASH", actorId: w.ownerId, occurredAt: DEC_2_NOON } });
    const byKey = (key: string) => w.t.run(async (ctx) => (await ctx.db.query("accountingEvents").withIndex("by_org_idempotency", (q) => q.eq("orgId", w.orgId).eq("idempotencyKey", key)).unique())!);
    const paid = await byKey(`employee_advance_paid_${made.advanceId}`);
    const recovered = await byKey(`employee_advance_recovered_${made.recoveryId}`);
    await ledgerReverse(w, recovered._id, "control-recovered");
    await ledgerReverse(w, paid._id, "control-paid");
    expect((await w.t.run((ctx) => ctx.db.get(paid._id)))?.status).toBe("REVERSED");
    expect((await w.t.run((ctx) => ctx.db.get(recovered._id)))?.status).toBe("REVERSED");
  }, 120_000);

  test("an ordinary payroll payment reverses", async () => {
    const w = await world();
    const itemId = await w.t.run(async (ctx) => {
      const runId = await ctx.db.insert("payrollRuns", {
        orgId: w.orgId, periodYear: 2027, periodMonth: 1, currency: "JOD", status: "APPROVED", totalGrossMinor: 250_000, totalNetMinor: 250_000,
        createdBy: w.ownerId, createdAt: Date.now(), updatedAt: Date.now(),
      });
      return await ctx.db.insert("payrollItems", {
        orgId: w.orgId, runId, userId: w.users.baker, baseSalaryMinor: 250_000, commissionMinor: 0, otherEarningsMinor: 0, advanceDeductionMinor: 0, otherDeductionMinor: 0,
        grossMinor: 250_000, netMinor: 250_000, currency: "JOD", createdAt: Date.now(), commissionSaleIds: [],
      });
    });
    await w.t.mutation(seedHookRef, { kind: "payrollPaid", args: {
      orgId: w.orgId, itemId, userId: w.users.baker, salaryMinor: 250_000, commissionMinor: 0, advanceRecoveredMinor: 0, netMinor: 250_000, currency: "JOD",
      paymentMethod: "CASH", actorId: w.ownerId, occurredAt: DEC_2_NOON,
    } });
    const paid = await w.t.run(async (ctx) => (await ctx.db.query("accountingEvents").withIndex("by_org_idempotency", (q) => q.eq("orgId", w.orgId).eq("idempotencyKey", `payroll_paid_${itemId}`)).unique())!);
    await ledgerReverse(w, paid._id, "control-paid-payroll");
    expect((await w.t.run((ctx) => ctx.db.get(paid._id)))?.status).toBe("REVERSED");
  }, 120_000);
});
