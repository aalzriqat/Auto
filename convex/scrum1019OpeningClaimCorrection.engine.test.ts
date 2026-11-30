import { afterEach, describe, expect, test, vi } from "vitest";
import { dbSnapshot } from "../test-utils/dbSnapshot";
import {
  approveRecognition, approveUndo, codeOf, previewRecognition, requestRecognition, requestUndo, type ApproveArgs,
} from "../test-utils/preSystemRecognitionFixture";
import {
  ALLOCATION, CORRECTED, claimRow, door, ledgerSoundProblems, net, OPENING_DATE, OPENING_RETAINED, receive, RETAINED, RETAINED_KEY, rowsSum, seedClaimWorld, type ClaimWorld,
} from "../test-utils/openingClaimFixture";
import { postSupplierCostRecoveryReceipt } from "./accounting/supplierCostRecoveryPosting";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

/**
 * SCRUM-1019 opening supplier-claim correction (4 of 4): the engine and the pre-system ceiling. The receipt bound is proven
 * past the public command, straight through the posting engine; the recognisable ceiling falls by the retained part.
 */
const allow = vi.hoisted(() => ({ org: undefined as string | undefined, items: undefined as unknown, owners: undefined as string[] | undefined }));
vi.mock("./utils/scrum1019Items", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./utils/scrum1019Items")>();
  return {
    ...actual,
    get SCRUM1019_ORG_ID() { return allow.org ?? actual.SCRUM1019_ORG_ID; },
    get SCRUM1019_OWNER_IDS() { return allow.owners ?? actual.SCRUM1019_OWNER_IDS; },
  };
});
vi.mock("./utils/scrum1019OpeningClaimItems", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./utils/scrum1019OpeningClaimItems")>();
  return { ...actual, get SCRUM1019_OPENING_CLAIM_ITEMS() { return (allow.items as typeof actual.SCRUM1019_OPENING_CLAIM_ITEMS | undefined) ?? actual.SCRUM1019_OPENING_CLAIM_ITEMS; } };
});

const MODULES = import.meta.glob("./**/*.*s");
const tables = Object.keys(schema.tables);
async function seedWorld(label: string): Promise<ClaimWorld> {
  const w = await seedClaimWorld(MODULES, label);
  allow.org = w.orgId;
  allow.items = [w.item];
  allow.owners = [w.ownerId, w.owner2Id];
  return w;
}
afterEach(() => {
  vi.useRealTimers();
  allow.org = undefined;
  allow.items = undefined;
  allow.owners = undefined;
});

/** Inserts a POSTING receipt on the claim row and posts it straight through the engine, past the public command. */
async function engineReceipt(w: ClaimWorld, amountMinor: number): Promise<void> {
  const recoveryId = w.recoveries["oballoc-5"];
  const receivedDate = Date.now() - 60_000;
  const receiptId = await w.t.run(async (ctx) => {
    const row = await ctx.db.get(recoveryId);
    if (!row || row.origin !== "OPENING") throw new Error("claim row");
    return await ctx.db.insert("supplierCostRecoveryReceipts", {
      orgId: w.orgId, recoveryId, origin: "OPENING", openingBalanceDraftId: row.openingBalanceDraftId, openingRowKey: row.openingRowKey,
      seq: 1, amountMinor, currency: row.currency, method: "CASH", receivedDate, idempotencyKey: `oc-engine-${amountMinor}`,
      status: "POSTING", createdBy: w.ownerId, createdAt: Date.now(),
    });
  });
  await w.t.run(async (ctx) => {
    const row = await ctx.db.get(recoveryId);
    if (!row || row.origin !== "OPENING") throw new Error("claim row");
    await postSupplierCostRecoveryReceipt(ctx, {
      orgId: w.orgId, receiptId, recoveryId, openingSource: { draftId: row.openingBalanceDraftId, rowKey: row.openingRowKey }, supplierId: row.supplierId,
      sourcedFromName: row.sourcedFromName, amountMinor, currency: row.currency, paymentMethod: "CASH", receivedDate, actorId: w.ownerId,
    });
  });
}

describe("the receipt bound at engine level", () => {
  test("opening claim correction engine posting of exactly the corrected remaining is accepted past the command", async () => {
    const w = await seedWorld("engine-exact");
    await door(w, "apply");
    await engineReceipt(w, CORRECTED);
    const events = await w.t.run(async (ctx) => (await ctx.db.query("accountingEvents").collect()).filter((e) => e.eventType === "SUPPLIER_COST_RECOVERY_RECEIVED"));
    expect(events.map((e) => e.status)).toEqual(["POSTED"]);
  });

  test("opening claim correction engine posting of one minor unit above the corrected remaining is refused past the command", async () => {
    const w = await seedWorld("engine-over");
    await door(w, "apply");
    await expect(engineReceipt(w, CORRECTED + 1)).rejects.toThrow(/The opening settlement source cannot be verified\. Nothing was posted\./);
    const events = await w.t.run(async (ctx) => (await ctx.db.query("accountingEvents").collect()).filter((e) => e.eventType === "SUPPLIER_COST_RECOVERY_RECEIVED"));
    expect(events).toEqual([]);
  });

  test("opening claim correction engine posting above the corrected amount was possible before the apply", async () => {
    const w = await seedWorld("engine-before");
    const before = await dbSnapshot(w.t, tables);
    await expect(engineReceipt(w, CORRECTED + 1)).resolves.toBeUndefined();
    expect(await dbSnapshot(w.t, tables)).not.toEqual(before);
  });

  test("opening claim correction engine posting after an undo is bounded by the full allocation again", async () => {
    const w = await seedWorld("engine-undone");
    await door(w, "apply");
    await door(w, "undo");
    await expect(engineReceipt(w, CORRECTED + 1)).resolves.toBeUndefined();
  });
});

const view = async (w: ClaimWorld) => {
  const p = await w.owner.query(previewRecognition, { orgId: w.orgId });
  if (!p.available || p.windowStart === null || p.windowEnd === null) throw new Error(`preview unavailable: ${p.blockedReason}`);
  return p;
};
/** The window is read while no request is pending: a pending request makes the preview unavailable by design. */
const approveOf = async (w: ClaimWorld, recognitionId: string, figure: number): Promise<ApproveArgs> =>
  ({ orgId: w.orgId, recognitionId, expectedNetResultMinor: figure, expectedWindowStart: Date.UTC(2026, 10, 1), expectedWindowEnd: OPENING_DATE });
const exhausted = { available: false, blockedReason: "PRE_SYSTEM_CEILING", remainingCeilingMinor: 0 };
/** The preparer requests, the reviewer approves. */
async function recognise(w: ClaimWorld, figure: number): Promise<string> {
  const args = await approveOf(w, "", figure);
  const { recognitionId } = await w.preparer.mutation(requestRecognition, { orgId: w.orgId, netResultMinor: figure, reason: "Net result before the system started" });
  await w.reviewer.mutation(approveRecognition, { ...args, recognitionId });
  return recognitionId;
}
/** The reviewer requests the undo, the preparer approves it. */
async function undoRecognition(w: ClaimWorld, recognitionId: string, figure: number): Promise<void> {
  const args = await approveOf(w, recognitionId, figure);
  await w.reviewer.mutation(requestUndo, { orgId: w.orgId, recognitionId, reason: "Synthetic undo" });
  await w.preparer.mutation(approveUndo, args);
}
const request = (w: ClaimWorld, figure: number) => w.preparer.mutation(requestRecognition, { orgId: w.orgId, netResultMinor: figure, reason: "Net result before the system started" });

describe("the pre-system ceiling", () => {
  test("opening claim correction leaves the carried figure unchanged and lowers the recognisable ceiling by the retained part", async () => {
    const w = await seedWorld("ceiling");
    expect(await view(w)).toMatchObject({ openingNetRetainedMinor: OPENING_RETAINED, remainingCeilingMinor: OPENING_RETAINED });
    await door(w, "apply");
    expect(await view(w)).toMatchObject({ openingNetRetainedMinor: OPENING_RETAINED, remainingCeilingMinor: OPENING_RETAINED - RETAINED });
    await door(w, "undo");
    expect(await view(w)).toMatchObject({ openingNetRetainedMinor: OPENING_RETAINED, remainingCeilingMinor: OPENING_RETAINED });
  });

  test("opening claim correction refuses a request one minor unit above the corrected ceiling", async () => {
    const w = await seedWorld("request-over");
    await door(w, "apply");
    expect(await codeOf(request(w, OPENING_RETAINED - RETAINED + 1))).toBe("PRE_SYSTEM_CEILING");
    await expect(request(w, OPENING_RETAINED - RETAINED)).resolves.toMatchObject({ recognitionId: expect.any(String) });
  });

  test("opening claim correction refuses the approval of a pending request one minor unit above the corrected ceiling", async () => {
    const w = await seedWorld("approve-over");
    const args = await approveOf(w, "", OPENING_RETAINED - RETAINED + 1);
    const { recognitionId } = await request(w, 3_000_000);
    await door(w, "apply");
    await w.t.run((ctx) => ctx.db.patch(recognitionId as Id<"openingPreSystemRecognitions">, { netResultMinor: OPENING_RETAINED - RETAINED + 1 }));
    args.recognitionId = recognitionId;
    expect(await codeOf(w.reviewer.mutation(approveRecognition, args))).toBe("PRE_SYSTEM_CEILING");
  });

  test("opening claim correction refuses the apply when pending requests would exceed the corrected ceiling", async () => {
    const w = await seedWorld("apply-pending");
    await request(w, OPENING_RETAINED - RETAINED + 1);
    const before = await dbSnapshot(w.t, tables);
    await expect(door(w, "apply")).rejects.toThrow(/The claim correction could not be verified\./);
    expect(await dbSnapshot(w.t, tables)).toEqual(before);
  });

  test("opening claim correction then recognition of 3,707.700 ends with 3100 at zero", async () => {
    const w = await seedWorld("then-recognise");
    await door(w, "apply");
    await recognise(w, OPENING_RETAINED - RETAINED);
    expect((await net(w))[RETAINED_KEY]).toBe(0);
    expect(await w.owner.query(previewRecognition, { orgId: w.orgId })).toMatchObject(exhausted);
  });

  test("opening claim recognition of 3,707.700 then correction ends with 3100 at zero", async () => {
    const w = await seedWorld("recognise-then");
    await recognise(w, OPENING_RETAINED - RETAINED);
    await door(w, "apply");
    expect((await net(w))[RETAINED_KEY]).toBe(0);
    expect(await w.owner.query(previewRecognition, { orgId: w.orgId })).toMatchObject(exhausted);
    expect(await ledgerSoundProblems(w)).toEqual([]);
  });

  test("opening claim correction then recognition of 5,393.700 is refused in either order and 3100 stays credited", async () => {
    const w = await seedWorld("full-figure");
    await door(w, "apply");
    expect(await codeOf(request(w, OPENING_RETAINED))).toBe("PRE_SYSTEM_CEILING");
    expect((await net(w))[RETAINED_KEY]).toBe(-(OPENING_RETAINED - RETAINED));
    const v = await seedWorld("full-figure-first");
    await recognise(v, OPENING_RETAINED);
    const before = await dbSnapshot(v.t, tables);
    await expect(door(v, "apply")).rejects.toThrow(/The claim correction could not be verified\./);
    expect(await dbSnapshot(v.t, tables)).toEqual(before);
    expect((await net(v))[RETAINED_KEY]).toBe(0);
  });

  test("opening claim correction with a retained part one minor unit above the remaining ceiling is refused and writes nothing", async () => {
    const w = await seedWorld("retained-over");
    await recognise(w, OPENING_RETAINED - RETAINED + 1);
    const before = await dbSnapshot(w.t, tables);
    await expect(door(w, "apply")).rejects.toThrow(/The claim correction could not be verified\./);
    expect(await dbSnapshot(w.t, tables)).toEqual(before);
    expect((await claimRow(w))?.amountDueMinor).toBe(ALLOCATION);
    expect((await net(w))[RETAINED_KEY]).toBe(-(RETAINED - 1));
  });

  test("opening claim correction and a recognition of 1,000.000 post in either order and leave 3100 credited", async () => {
    const a = await seedWorld("thousand-a");
    await door(a, "apply");
    await recognise(a, 1_000_000);
    const b = await seedWorld("thousand-b");
    await recognise(b, 1_000_000);
    await door(b, "apply");
    expect((await net(a))[RETAINED_KEY]).toBe(-(OPENING_RETAINED - RETAINED - 1_000_000));
    expect((await net(b))[RETAINED_KEY]).toBe(-(OPENING_RETAINED - RETAINED - 1_000_000));
  });
});

describe("the four undo orders", () => {
  const restored = async (w: ClaimWorld): Promise<void> => {
    expect((await claimRow(w))?.amountDueMinor).toBe(ALLOCATION);
    expect((await net(w))[RETAINED_KEY]).toBe(-OPENING_RETAINED);
    expect(await rowsSum(w)).toBe(24_185_000);
    expect(await ledgerSoundProblems(w)).toEqual([]);
    expect(await view(w)).toMatchObject({ remainingCeilingMinor: OPENING_RETAINED });
  };

  test("opening claim correction first, recognition second, undo the correction first restores everything", async () => {
    const w = await seedWorld("order-1");
    await door(w, "apply");
    const id = await recognise(w, OPENING_RETAINED - RETAINED);
    await door(w, "undo");
    await undoRecognition(w, id, OPENING_RETAINED - RETAINED);
    await restored(w);
  });

  test("opening claim correction first, recognition second, undo the recognition first restores everything", async () => {
    const w = await seedWorld("order-2");
    await door(w, "apply");
    const id = await recognise(w, OPENING_RETAINED - RETAINED);
    await undoRecognition(w, id, OPENING_RETAINED - RETAINED);
    await door(w, "undo");
    await restored(w);
  });

  test("opening claim recognition first, correction second, undo the correction first restores everything", async () => {
    const w = await seedWorld("order-3");
    const id = await recognise(w, OPENING_RETAINED - RETAINED);
    await door(w, "apply");
    await door(w, "undo");
    await undoRecognition(w, id, OPENING_RETAINED - RETAINED);
    await restored(w);
  });

  test("opening claim recognition first, correction second, undo the recognition first restores everything", async () => {
    const w = await seedWorld("order-4");
    const id = await recognise(w, OPENING_RETAINED - RETAINED);
    await door(w, "apply");
    await undoRecognition(w, id, OPENING_RETAINED - RETAINED);
    await door(w, "undo");
    await restored(w);
  });

  test("opening claim correction undo after a receipt and a recognition still restores the ledger", async () => {
    const w = await seedWorld("order-receipt");
    await door(w, "apply");
    await receive(w, 500_000, "oc-order-r");
    const id = await recognise(w, OPENING_RETAINED - RETAINED);
    await door(w, "undo");
    await undoRecognition(w, id, OPENING_RETAINED - RETAINED);
    expect((await claimRow(w))).toMatchObject({ amountDueMinor: ALLOCATION, amountRecoveredMinor: 500_000, status: "PARTIALLY_RECOVERED" });
    expect(await ledgerSoundProblems(w)).toEqual([]);
  });
});
