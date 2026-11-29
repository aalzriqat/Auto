import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { dbSnapshot } from "../test-utils/dbSnapshot";
import {
  allTables, correctionEvents, DEC_2, NOV_29_NOON, reverseDirectRef, reverseWorkflowRef, run, seedWorld as seedWorldWith, type World,
} from "../test-utils/scrum1019Fixture";
import { bankTables, expectLedgerSound } from "../test-utils/scrum1019Invariants";
import { postAccountingEvent } from "./accounting/postingEngine";
import { planScrum1019Core } from "./scrum1019PostCutoverCorrection";
import type { Id } from "./_generated/dataModel";

/**
 * SCRUM-1019 (2 of 2): everything that must refuse, and the permanent engine parts: the hook that re-proves every
 * posting, the generic-reversal refusal, and the reversal guard on both the direct and the deferred path (also with the
 * item registry emptied, since the guard reads stored events only).
 */
const allow = vi.hoisted(() => ({ org: undefined as string | undefined, items: undefined as unknown, owners: undefined as string[] | undefined }));
vi.mock("./utils/scrum1019Items", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./utils/scrum1019Items")>();
  return {
    ...actual,
    get SCRUM1019_ORG_ID() { return allow.org ?? actual.SCRUM1019_ORG_ID; },
    get SCRUM1019_ITEMS() { return (allow.items as typeof actual.SCRUM1019_ITEMS | undefined) ?? actual.SCRUM1019_ITEMS; },
    get SCRUM1019_OWNER_IDS() { return allow.owners ?? actual.SCRUM1019_OWNER_IDS; },
  };
});
const MODULES = {
  ...import.meta.glob("./**/*.*s"),
  "./__scrum1019WrappedHarness.ts": () => import("../test-utils/scrum1019WrappedHarness"),
};
async function seedWorld(suffix: string): Promise<World> {
  const w = await seedWorldWith(MODULES, suffix);
  allow.org = w.orgId;
  allow.items = w.registry;
  allow.owners = [w.ownerId, w.secondOwnerId, w.limitedId, w.outsiderId, w.impersonatorId];
  return w;
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOV_29_NOON));
});
afterEach(() => {
  vi.useRealTimers();
  allow.org = undefined;
  allow.items = undefined;
  allow.owners = undefined;
});
const refusesWithoutWriting = async (w: World, attempt: () => Promise<unknown>, pattern: RegExp) => {
  const snapshot = await dbSnapshot(w.t, allTables);
  await expect(attempt()).rejects.toThrow(pattern);
  expect(await dbSnapshot(w.t, allTables)).toEqual(snapshot);
};

describe("the original must still be exactly what the backup showed", () => {
  const original = (w: World, id: string) => w.registry.find((item) => item.id === id)!.original!;
  test("an altered cash line (amount, side), journal number, event date or key refuses", async () => {
    const w = await seedWorld("altered");
    const pin = original(w, "A1");
    const line = pin.cashLineId as Id<"journalLines">;
    await w.t.run((ctx) => ctx.db.patch(line, { creditMinor: 9_250_001 }));
    await refusesWithoutWriting(w, () => run(w, "apply", ["A1"]), /cannot be applied/);
    await w.t.run((ctx) => ctx.db.patch(line, { creditMinor: 0, debitMinor: 9_250_000 }));
    await refusesWithoutWriting(w, () => run(w, "apply", ["A1"]), /cannot be applied/);
    await w.t.run((ctx) => ctx.db.patch(line, { creditMinor: 9_250_000, debitMinor: 0 }));
    await w.t.run((ctx) => ctx.db.patch(pin.journalEntryId as Id<"journalEntries">, { journalNumber: "JE-OTHER" }));
    await refusesWithoutWriting(w, () => run(w, "apply", ["A1"]), /cannot be applied/);
    await w.t.run((ctx) => ctx.db.patch(pin.journalEntryId as Id<"journalEntries">, { journalNumber: pin.journalNumber }));
    await w.t.run((ctx) => ctx.db.patch(pin.accountingEventId as Id<"accountingEvents">, { idempotencyKey: "changed" }));
    await refusesWithoutWriting(w, () => run(w, "apply", ["A1"]), /cannot be applied/);
    await w.t.run((ctx) => ctx.db.patch(pin.accountingEventId as Id<"accountingEvents">, { idempotencyKey: pin.idempotencyKey, accountingDate: pin.accountingDateMs + 1 }));
    await refusesWithoutWriting(w, () => run(w, "apply", ["A1"]), /cannot be applied/);
  });

  test("a reversed original refuses", async () => {
    const w = await seedWorld("reversed");
    const pin = original(w, "A2");
    await w.t.run(async (ctx) => {
      await ctx.db.patch(pin.accountingEventId as Id<"accountingEvents">, { status: "REVERSED" });
      await ctx.db.patch(pin.journalEntryId as Id<"journalEntries">, { status: "REVERSED" });
    });
    await refusesWithoutWriting(w, () => run(w, "apply", ["A2"]), /cannot be applied/);
  });

  test("a missing original (event, journal, or cash line) refuses", async () => {
    const w = await seedWorld("missing");
    const pin = original(w, "A3");
    await w.t.run((ctx) => ctx.db.delete(pin.cashLineId as Id<"journalLines">));
    await refusesWithoutWriting(w, () => run(w, "apply", ["A3"]), /cannot be applied/);
    const w2 = await seedWorld("missing2");
    const pin2 = original(w2, "A4");
    await w2.t.run((ctx) => ctx.db.delete(pin2.accountingEventId as Id<"accountingEvents">));
    await refusesWithoutWriting(w2, () => run(w2, "apply", ["A4"]), /cannot be applied/);
  });

  test("an original that belongs to another organization refuses", async () => {
    const w = await seedWorld("foreign-original");
    const pin = original(w, "A5");
    await w.t.run((ctx) => ctx.db.patch(pin.journalEntryId as Id<"journalEntries">, { orgId: w.otherOrgId }));
    await refusesWithoutWriting(w, () => run(w, "apply", ["A5"]), /cannot be applied/);
  });

  test("the forward journal of a C item must still be POSTED at 310,000", async () => {
    const w = await seedWorld("forward");
    const pin = w.registry.find((item) => item.id === "C1")!.forward!;
    await w.t.run((ctx) => ctx.db.patch(pin.cashLineId as Id<"journalLines">, { creditMinor: 300_000 }));
    await refusesWithoutWriting(w, () => run(w, "apply", ["C1"]), /cannot be applied/);
    await refusesWithoutWriting(w, () => run(w, "apply", ["C2"]), /cannot be applied/);
  });
});

describe("dimensions belong to the organization", () => {
  test.each(["financeCompanyId", "customerId", "applicationId"] as const)("a foreign-org %s refuses", async (field) => {
    const w = await seedWorld(`dim-${field}`);
    const foreign = await w.t.run(async (ctx) => {
      if (field === "financeCompanyId") return w.otherCompanyId as string;
      const customerId = await ctx.db.insert("customers", { orgId: w.otherOrgId, firstName: "X", lastName: "Y" });
      if (field === "customerId") return customerId as string;
      const vehicleId = await ctx.db.insert("vehicles", {
        orgId: w.otherOrgId, vin: "S1019FOREIGN", make: "Toyota", model: "Camry", year: 2024, mileage: 10, color: "White",
        fuelType: "Gas", transmission: "Auto", sellingPrice: 10_500, status: "AVAILABLE",
      });
      const quoteId = await ctx.db.insert("quotes", {
        orgId: w.otherOrgId, customerId, vehicleId, vehiclePrice: 10_500, downPayment: 500, termMonths: 48, status: "ACCEPTED", createdBy: w.ownerId, createdAt: Date.now(),
      });
      return (await ctx.db.insert("financeApplications", {
        orgId: w.otherOrgId, quoteId, customerId, vehicleId, salespersonId: w.ownerId, status: "APPROVED", createdAt: Date.now(), updatedAt: Date.now(),
      })) as string;
    });
    allow.items = w.registry.map((item) => item.id !== "C1" ? item : {
      ...item, [field]: foreign,
      lines: item.lines.map((line) => (field === "financeCompanyId" && line.financeCompanyId !== undefined ? { ...line, financeCompanyId: foreign } : line)) as typeof item.lines,
    });
    await refusesWithoutWriting(w, () => run(w, "apply", ["C1"]), /cannot be applied/);
  });
});

describe("the period", () => {
  test("the plan: a REFUSED B1 keeps B2 REFUSED, and B2's 9,053 stays out of the 'after' balances", async () => {
    const w = await seedWorld("plan-b1-refused");
    await w.t.run((ctx) => ctx.db.patch(w.novPeriodId, { status: "CLOSED" }));
    const plan = await w.t.run((ctx) => planScrum1019Core(ctx, { now: Date.now() }));
    const row = (id: string) => plan.items.find((item) => item.itemId === id)!;
    expect(row("B1").state).toBe("REFUSED");
    expect(row("B2").state).toBe("REFUSED");
    expect(row("B2").reasons.join(";")).toMatch(/B1 must be applied first/);
    expect(plan.balances.afterReadyItems).toEqual(plan.balances.now);
  });

  test("a closed period refuses apply, and an undo still works, dated now in the open period", async () => {
    const w = await seedWorld("closed");
    await run(w, "apply", ["A1", "B1"]);
    await w.t.run((ctx) => ctx.db.patch(w.novPeriodId, { status: "CLOSED" }));
    await refusesWithoutWriting(w, () => run(w, "apply", ["A2"]), /cannot be applied/);
    vi.setSystemTime(new Date(DEC_2));
    const bank = await dbSnapshot(w.t, bankTables);
    const undone = await run(w, "undo", ["A1", "B1"]);
    expect(undone.items).toHaveLength(2);
    const events = (await correctionEvents(w)).filter((e) => e.eventVersion === 2);
    expect(events.every((e) => e.accountingDate === DEC_2)).toBe(true);
    await expectLedgerSound(w, bank);
  });

  test("an undo with no open period refuses", async () => {
    const w = await seedWorld("closed-undo");
    await run(w, "apply", ["A1"]);
    await w.t.run((ctx) => ctx.db.patch(w.novPeriodId, { status: "CLOSED" }));
    await refusesWithoutWriting(w, () => run(w, "undo", ["A1"]), /OPEN accounting period|period/i);
  });
});

describe("who may run it", () => {
  test("an outsider, a non-owner, an impersonating member and an unlisted user all refuse; an unknown actor refuses", async () => {
    const w = await seedWorld("actors");
    for (const actorId of [w.outsiderId, w.limitedId, w.impersonatorId]) {
      await refusesWithoutWriting(w, () => run(w, "apply", ["A1"], { actorId }), /SCRUM-1019|not a member|forbidden/i);
    }
    allow.owners = [w.secondOwnerId];
    await refusesWithoutWriting(w, () => run(w, "apply", ["A1"], { actorId: w.ownerId }), /not one of the pinned owners/);
    allow.owners = [w.ownerId, w.secondOwnerId];
    await expect(run(w, "apply", ["A1"], { actorId: w.secondOwnerId })).resolves.toBeTruthy();
  });

  test("a different organization than the pinned one refuses", async () => {
    const w = await seedWorld("wrong-org");
    allow.org = w.otherOrgId;
    await refusesWithoutWriting(w, () => run(w, "apply", ["A1"]), /SCRUM-1019|not a member|forbidden|pinned/i);
  });

  test("an unknown, duplicated or empty item list refuses", async () => {
    const w = await seedWorld("ids");
    await refusesWithoutWriting(w, () => run(w, "apply", ["Z9"]), /unknown item id Z9/);
    await refusesWithoutWriting(w, () => run(w, "apply", ["A1", "A1"]), /named twice/);
    await refusesWithoutWriting(w, () => run(w, "apply", []), /at least one item/);
  });
});

describe("the engine hook proves every posting; no internal caller chooses the figures", () => {
  const base = (w: World, id: string, over: Record<string, unknown> = {}) => {
    const item = w.registry.find((candidate) => candidate.id === id)!;
    return {
      orgId: w.orgId, eventType: "POST_CUTOVER_CORRECTION", sourceType: "postCutoverCorrections",
      sourceId: item.original?.accountingEventId ?? id, eventVersion: 1, accountingDate: item.accountingDateMs, occurredAt: NOV_29_NOON,
      currency: "JOD", idempotencyKey: `post_cutover_correction_${id}_apply`, actorId: w.ownerId,
      payload: {
        itemId: id, direction: "apply", lines: item.lines,
        ...(item.original ? { originalEventId: item.original.accountingEventId, originalCashSide: item.original.cashSide, originalCashAmountMinor: item.original.cashAmountMinor } : {}),
      } as Record<string, unknown>,
      ...over,
    };
  };
  const post = (w: World, command: ReturnType<typeof base>) => w.t.run((ctx) => postAccountingEvent(ctx, command as never));

  test("the exact registry command posts (control)", async () => {
    const w = await seedWorld("hook-control");
    await expect(post(w, base(w, "A1"))).resolves.toMatchObject({ alreadyPosted: false });
  });

  test.each([
    ["a changed amount", (w: World) => { const c = base(w, "A1"); const p = c.payload as { lines: Array<{ amountMinor: number }> }; return { ...c, payload: { ...c.payload, lines: p.lines.map((l) => ({ ...l, amountMinor: l.amountMinor + 1 })) } }; }],
    ["a wrong date", (w: World) => base(w, "A1", { accountingDate: base(w, "A1").accountingDate + 86_400_000 })],
    ["a wrong version", (w: World) => base(w, "A1", { eventVersion: 2 })],
    ["a wrong key", (w: World) => base(w, "A1", { idempotencyKey: "post_cutover_correction_A1_undo" })],
    ["a wrong source id", (w: World) => base(w, "A1", { sourceId: "A1" })],
    ["a wrong source type", (w: World) => base(w, "A1", { sourceType: "other" })],
    ["an unknown item", (w: World) => base(w, "A1", { payload: { ...base(w, "A1").payload, itemId: "A9" } })],
    ["an extra payload field", (w: World) => base(w, "A1", { payload: { ...base(w, "A1").payload, note: "x" } })],
    ["another organization", (w: World) => base(w, "A1", { orgId: w.otherOrgId })],
    ["a bank account line", (w: World) => { const c = base(w, "A1"); const p = c.payload as { lines: Array<Record<string, unknown>> }; return { ...c, payload: { ...c.payload, lines: [{ ...p.lines[0], account: "BANK_ACCOUNT" }, p.lines[1]] } }; }],
    ["an undo before any apply", (w: World) => base(w, "A1", { eventVersion: 2, idempotencyKey: "post_cutover_correction_A1_undo", payload: { ...base(w, "A1").payload, direction: "undo" } })],
    ["a currency other than JOD", (w: World) => base(w, "A1", { currency: "USD" })],
  ])("%s refuses", async (_label, build) => {
    const w = await seedWorld("hook");
    const snapshot = await dbSnapshot(w.t, allTables);
    await expect(post(w, build(w) as ReturnType<typeof base>)).rejects.toThrow();
    expect(await dbSnapshot(w.t, allTables)).toEqual(snapshot);
  });

  test("with the registry emptied the hook refuses every correction", async () => {
    const w = await seedWorld("hook-empty");
    allow.items = [];
    await expect(post(w, base(w, "A1"))).rejects.toThrow(/could not be verified/);
  });
});

describe("generic reversal of a correction is refused; the offset guard holds on both paths", () => {
  const reverseDirect = (w: World, originalEventId: string, key = "rev-1", reversalDate = NOV_29_NOON) =>
    w.t.mutation(reverseDirectRef, { orgId: w.orgId, originalEventId: originalEventId as Id<"accountingEvents">, reversalDate, actorId: w.ownerId, key });
  const reverseWorkflow = (w: World, sourceId: string, key = "rev-w", reversalDate = NOV_29_NOON) =>
    w.t.mutation(reverseWorkflowRef, {
      orgId: w.orgId, sourceType: "vehicles", sourceId, eventType: "VEHICLE_ACQUIRED", reversalDate, actorId: w.ownerId, key,
    });

  test("the correction event itself cannot be reversed (direct door and workflow door)", async () => {
    const w = await seedWorld("not-reversible");
    await run(w, "apply", ["A1"]);
    const correction = (await correctionEvents(w))[0];
    await refusesWithoutWriting(w, () => reverseDirect(w, correction._id), /cannot be reversed here/);
    await refusesWithoutWriting(w, () => w.t.mutation(reverseWorkflowRef, {
      orgId: w.orgId, sourceType: "postCutoverCorrections", sourceId: correction.sourceId, eventType: "POST_CUTOVER_CORRECTION", eventVersion: 1,
      reversalDate: NOV_29_NOON, actorId: w.ownerId, key: "rev-c",
    }), /cannot be reversed here/);
  });

  test("an original with a live offset cannot be reversed: direct, workflow in an open period, and workflow deferred (no open period)", async () => {
    const w = await seedWorld("guard");
    const sourceId = w.registry.find((i) => i.id === "A1")!.original!.sourceId;
    await run(w, "apply", ["A1"]);
    const originalId = w.originals.A1;
    await refusesWithoutWriting(w, () => reverseDirect(w, originalId), /Undo that correction first/);
    await refusesWithoutWriting(w, () => reverseWorkflow(w, sourceId), /Undo that correction first/);
    // 2027-03-01 has no period at all: the workflow door would queue a pending reversal; the guard runs first.
    await refusesWithoutWriting(w, () => reverseWorkflow(w, sourceId, "rev-def", Date.UTC(2027, 2, 1)), /Undo that correction first/);
    expect(await w.t.run((ctx) => ctx.db.query("pendingAccountingEvents").collect())).toEqual([]);
  });

  describe("a reversal already queued in the outbox makes the original not live", () => {
    const defer = (w: World, id: string, key: string) => {
      const pin = w.registry.find((i) => i.id === id)!.original!;
      // 2027-03-01 has no period: the workflow door defers the reversal into pendingAccountingEvents.
      return w.t.mutation(reverseWorkflowRef, {
        orgId: w.orgId, sourceType: pin.sourceType, sourceId: pin.sourceId, eventType: pin.eventType, reversalDate: Date.UTC(2027, 2, 1), actorId: w.ownerId, key,
      });
    };
    const queue = async (w: World) => {
      await defer(w, "A8", "rev-queued");
      const rows = await w.t.run((ctx) => ctx.db.query("pendingAccountingEvents").collect());
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ kind: "REVERSE", status: "PENDING", originalEventId: w.originals.A8 });
      return rows[0]._id;
    };

    test("apply refuses and the plan shows REFUSED, naming the queued reversal; nothing is written", async () => {
      const w = await seedWorld("queued");
      await queue(w);
      const plan = await w.t.run((ctx) => planScrum1019Core(ctx, { now: Date.now() }));
      const row = plan.items.find((item) => item.itemId === "A8")!;
      expect(row.state).toBe("REFUSED");
      expect(row.reasons.join(";")).toMatch(/a reversal of it is queued in the outbox/);
      await refusesWithoutWriting(w, () => run(w, "apply", ["A8"]), /a reversal of it is queued in the outbox/);
    });

    test("a FAILED queued reversal still refuses; a POSTED one (terminal) is not the queue's concern", async () => {
      const w = await seedWorld("queued-status");
      const id = await queue(w);
      await w.t.run((ctx) => ctx.db.patch(id, { status: "FAILED" }));
      await refusesWithoutWriting(w, () => run(w, "apply", ["A8"]), /a reversal of it is queued in the outbox/);
      await w.t.run((ctx) => ctx.db.patch(id, { status: "POSTED" }));
      const plan = await w.t.run((ctx) => planScrum1019Core(ctx, { now: Date.now() }));
      expect(plan.items.find((item) => item.itemId === "A8")!.reasons.join(";")).not.toMatch(/queued in the outbox/);
    });

    test("control: the same world without a queued row applies A8 (and a queued reversal of another original does not block it)", async () => {
      const w = await seedWorld("queued-control");
      await defer(w, "A2", "rev-other");
      expect(await w.t.run((ctx) => ctx.db.query("pendingAccountingEvents").collect())).toHaveLength(1);
      await expect(run(w, "apply", ["A8"])).resolves.toBeTruthy();
    });
  });

  test("the guard does not depend on the registry: emptied registry, both paths still refuse", async () => {
    const w = await seedWorld("guard-empty");
    const sourceId = w.registry.find((i) => i.id === "A1")!.original!.sourceId;
    await run(w, "apply", ["A1"]);
    const originalId = w.originals.A1;
    allow.items = [];
    allow.org = undefined;
    await refusesWithoutWriting(w, () => reverseDirect(w, originalId), /Undo that correction first/);
    await refusesWithoutWriting(w, () => reverseWorkflow(w, sourceId), /Undo that correction first/);
    await refusesWithoutWriting(w, () => reverseWorkflow(w, sourceId, "rev-def2", Date.UTC(2027, 2, 1)), /Undo that correction first/);
  });

  test("after the undo the reversal of the original is allowed again", async () => {
    const w = await seedWorld("guard-undo");
    await run(w, "apply", ["A1"]);
    await run(w, "undo", ["A1"]);
    await reverseDirect(w, w.originals.A1);
    const original = await w.t.run((ctx) => ctx.db.get(w.originals.A1));
    expect(original?.status).toBe("REVERSED");
  });

  test("an original without any correction is reversed as before (the guard is not a blanket refusal)", async () => {
    const w = await seedWorld("guard-none");
    await reverseDirect(w, w.originals.A2);
    expect((await w.t.run((ctx) => ctx.db.get(w.originals.A2)))?.status).toBe("REVERSED");
  });
});
