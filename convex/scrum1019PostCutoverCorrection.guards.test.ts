import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { dbSnapshot } from "../test-utils/dbSnapshot";
import {
  allTables, NOV_29_NOON, reverseDirectRef, reverseWorkflowRef, run, seedWorld as seedWorldWith, type World,
} from "../test-utils/scrum1019Fixture";
import { postAccountingEvent } from "./accounting/postingEngine";
import type { Id } from "./_generated/dataModel";

/**
 * SCRUM-1019 (3 of 3): (1) an applied C item stands on the finance-company forward, so the forward cannot be reversed
 * (direct, workflow in an open period, workflow deferred) until the C items are undone, with the registry emptied too;
 * (2) the engine hook is the deciding refusal when the door is bypassed.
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

describe("an applied C item stands on the finance-company forward", () => {
  const forwardOf = (w: World) => w.registry.find((item) => item.id === "C1")!.forward!;
  const reverseDirect = (w: World, key = "rev-direct") =>
    w.t.mutation(reverseDirectRef, { orgId: w.orgId, originalEventId: forwardOf(w).accountingEventId as Id<"accountingEvents">, reversalDate: NOV_29_NOON, actorId: w.ownerId, key });
  const reverseWorkflow = (w: World, key: string, reversalDate = NOV_29_NOON) => {
    const forward = forwardOf(w);
    return w.t.mutation(reverseWorkflowRef, {
      orgId: w.orgId, sourceType: forward.sourceType, sourceId: forward.sourceId, eventType: forward.eventType, reversalDate, actorId: w.ownerId, key,
    });
  };
  const pending = (w: World) => w.t.run((ctx) => ctx.db.query("pendingAccountingEvents").collect());
  const OFFSET = /Undo that correction first/;

  test("C2 applied: the workflow reversal in an open period refuses and writes nothing", async () => {
    const w = await seedWorld("c-open");
    await run(w, "apply", ["C2"]);
    await refusesWithoutWriting(w, () => reverseWorkflow(w, "rev-open"), OFFSET);
  });

  test("C2 applied: the deferred path (no open period) refuses before queueing", async () => {
    const w = await seedWorld("c-deferred");
    await run(w, "apply", ["C2"]);
    await refusesWithoutWriting(w, () => reverseWorkflow(w, "rev-def", Date.UTC(2027, 2, 1)), OFFSET);
    expect(await pending(w)).toEqual([]);
  });

  test("C1 applied: the direct reversal refuses and writes nothing", async () => {
    const w = await seedWorld("c-direct");
    await run(w, "apply", ["C1"]);
    await refusesWithoutWriting(w, () => reverseDirect(w), OFFSET);
  });

  test("the guard does not depend on the registry: emptied registry, all three paths still refuse", async () => {
    const w = await seedWorld("c-empty");
    await run(w, "apply", ["C1", "C2"]);
    allow.items = [];
    allow.org = undefined;
    await refusesWithoutWriting(w, () => reverseDirect(w), OFFSET);
    await refusesWithoutWriting(w, () => reverseWorkflow(w, "rev-e1"), OFFSET);
    await refusesWithoutWriting(w, () => reverseWorkflow(w, "rev-e2", Date.UTC(2027, 2, 1)), OFFSET);
  });

  test("undoing one of two still refuses; undoing both lifts the refusal and the reversal then succeeds", async () => {
    const w = await seedWorld("c-undo");
    await run(w, "apply", ["C1", "C2"]);
    await run(w, "undo", ["C2"]);
    await refusesWithoutWriting(w, () => reverseDirect(w), OFFSET);
    await run(w, "undo", ["C1"]);
    await reverseDirect(w);
    const forward = await w.t.run((ctx) => ctx.db.get(forwardOf(w).accountingEventId as Id<"accountingEvents">));
    expect(forward?.status).toBe("REVERSED");
  });

  test("control: with no C item applied the forward reverses normally", async () => {
    const w = await seedWorld("c-control");
    await reverseDirect(w);
    const forward = await w.t.run((ctx) => ctx.db.get(forwardOf(w).accountingEventId as Id<"accountingEvents">));
    expect(forward?.status).toBe("REVERSED");
  });

  test("the C payloads carry the forward's event id; A and B payloads carry no such field", async () => {
    const w = await seedWorld("c-payload");
    await run(w, "apply", ["A1", "B1", "C1"]);
    const events = await w.t.run((ctx) => ctx.db.query("accountingEvents").collect());
    const payload = (itemId: string) => events.find((e) => e.eventType === "POST_CUTOVER_CORRECTION" && (e.payload as { itemId: string }).itemId === itemId)!.payload as Record<string, unknown>;
    expect(payload("C1").standsOnEventId).toBe(forwardOf(w).accountingEventId);
    expect("standsOnEventId" in payload("A1")).toBe(false);
    expect("standsOnEventId" in payload("B1")).toBe(false);
  });
});

describe("the engine hook is the deciding refusal when the door is bypassed", () => {
  const command = (w: World, id: string, direction: "apply" | "undo" = "apply", over: Record<string, unknown> = {}) => {
    const item = w.registry.find((candidate) => candidate.id === id)!;
    return {
      orgId: w.orgId, eventType: "POST_CUTOVER_CORRECTION", sourceType: "postCutoverCorrections",
      sourceId: item.original?.accountingEventId ?? id, eventVersion: direction === "apply" ? 1 : 2, accountingDate: item.accountingDateMs, occurredAt: NOV_29_NOON,
      currency: "JOD", idempotencyKey: `post_cutover_correction_${id}_${direction}`, actorId: w.ownerId,
      payload: {
        itemId: id, direction, lines: item.lines,
        ...(item.original ? { originalEventId: item.original.accountingEventId, originalCashSide: item.original.cashSide, originalCashAmountMinor: item.original.cashAmountMinor } : {}),
        ...(item.forward ? { standsOnEventId: item.forward.accountingEventId } : {}),
      },
      ...over,
    };
  };
  const post = (w: World, cmd: ReturnType<typeof command>) => w.t.run((ctx) => postAccountingEvent(ctx, cmd as never));

  test("control: the exact command posts", async () => {
    const w = await seedWorld("l1-control");
    await expect(post(w, command(w, "A1"))).resolves.toMatchObject({ alreadyPosted: false });
  });

  test("a reversed original", async () => {
    const w = await seedWorld("l1-reversed");
    await w.t.run((ctx) => ctx.db.patch(w.originals.A1, { status: "REVERSED" }));
    await refusesWithoutWriting(w, () => post(w, command(w, "A1")), /could not be verified.*not POSTED/);
  });

  test("B2 before B1", async () => {
    const w = await seedWorld("l1-b2");
    await refusesWithoutWriting(w, () => post(w, command(w, "B2")), /B1 must be applied first/);
  });

  test("an undo dated before its apply", async () => {
    const w = await seedWorld("l1-undo-date");
    await run(w, "apply", ["A1"]);
    const item = w.registry.find((candidate) => candidate.id === "A1")!;
    await refusesWithoutWriting(w, () => post(w, command(w, "A1", "undo", { accountingDate: item.accountingDateMs - 86_400_000 })), /undo date/);
  });
});
