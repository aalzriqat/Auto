import { afterEach, describe, expect, test, vi } from "vitest";
import { dbSnapshot } from "../test-utils/dbSnapshot";
import { previewRecognition } from "../test-utils/preSystemRecognitionFixture";
import {
  ALLOCATION, claimEvents, claimRow, CORRECTED, DEBIT_SHAPE, door, ledgerSoundProblems, net, OPENING_DATE, OPENING_RETAINED, plan, RECEIVABLE,
  REDUCTION, RETAINED, RETAINED_KEY, rowsSum, seedClaimWorld, SUSPENSE, SUSPENSE_KEY, SUSPENSE_SIDE, type ClaimWorld,
} from "../test-utils/openingClaimFixture";
import { internal } from "./_generated/api";
import { ruleOpeningClaimCorrection } from "./accounting/openingSupplierClaimCorrection";
import { parseOpeningClaimCorrectionPayload } from "./utils/openingSupplierClaimCorrectionPayload";
import schema from "./schema";

/**
 * SCRUM-1019 opening supplier-claim correction (5 of 5): the Opening Balance Suspense part may be DEBITED or CREDITED. The
 * payload schema, the rule and the engine hook apply the same balance rule; a test-only item with the suspense part on the
 * DEBIT side keeps both sides covered end to end.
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
async function seedWorld(label: string, shape: Record<string, unknown> | null = null): Promise<ClaimWorld> {
  const w = await seedClaimWorld(MODULES, label);
  allow.org = w.orgId;
  allow.items = [shape === null ? w.item : { ...w.item, ...shape }];
  allow.owners = [w.ownerId, w.owner2Id];
  return w;
}
afterEach(() => {
  vi.useRealTimers();
  allow.org = undefined;
  allow.items = undefined;
  allow.owners = undefined;
});

const base = {
  itemId: "OC1", direction: "apply", recoveryId: "recovery-1", openingDraftId: "draft-1", openingRowKey: "oballoc-5",
  reductionMinor: REDUCTION, retainedEarningsMinor: RETAINED, suspenseMinor: SUSPENSE, suspenseSide: SUSPENSE_SIDE,
};
const debitPayload = { ...base, ...DEBIT_SHAPE };
const unverified = /The claim correction could not be verified\./;

describe("the payload schema", () => {
  test("opening claim correction payload accepts a balanced credit-side and a balanced debit-side split", () => {
    expect(parseOpeningClaimCorrectionPayload(base)).toMatchObject({ suspenseSide: "CREDIT", retainedEarningsMinor: RETAINED });
    expect(parseOpeningClaimCorrectionPayload(debitPayload)).toMatchObject({ suspenseSide: "DEBIT", suspenseMinor: DEBIT_SHAPE.suspenseMinor });
    expect(parseOpeningClaimCorrectionPayload({ ...base, suspenseMinor: 0, suspenseSide: "DEBIT", retainedEarningsMinor: REDUCTION })).not.toBeNull();
  });

  test("opening claim correction payload refuses a debit-side split that does not add up to the reduction", () => {
    expect(parseOpeningClaimCorrectionPayload({ ...debitPayload, suspenseMinor: DEBIT_SHAPE.suspenseMinor + 1 })).toBeNull();
    expect(parseOpeningClaimCorrectionPayload({ ...debitPayload, retainedEarningsMinor: DEBIT_SHAPE.retainedEarningsMinor - 1 })).toBeNull();
  });

  test("opening claim correction payload refuses a credit-side split whose retained part is not the reduction plus the suspense part", () => {
    expect(parseOpeningClaimCorrectionPayload({ ...base, retainedEarningsMinor: RETAINED + 1 })).toBeNull();
    expect(parseOpeningClaimCorrectionPayload({ ...base, suspenseMinor: SUSPENSE + 1 })).toBeNull();
    // The two sides are not interchangeable: the credit-side figures do not balance as a debit.
    expect(parseOpeningClaimCorrectionPayload({ ...base, suspenseSide: "DEBIT" })).toBeNull();
    expect(parseOpeningClaimCorrectionPayload({ ...debitPayload, suspenseSide: "CREDIT" })).toBeNull();
  });

  test("opening claim correction payload requires the debit side when the suspense part is zero", () => {
    expect(parseOpeningClaimCorrectionPayload({ ...base, suspenseMinor: 0, suspenseSide: "CREDIT", retainedEarningsMinor: REDUCTION })).toBeNull();
  });

  test("opening claim correction payload refuses a missing or unknown side, a zero reduction and a negative or fractional part", () => {
    const withoutSide: Record<string, unknown> = { ...base };
    delete withoutSide.suspenseSide;
    expect(parseOpeningClaimCorrectionPayload(withoutSide)).toBeNull();
    expect(parseOpeningClaimCorrectionPayload({ ...base, suspenseSide: "BOTH" })).toBeNull();
    expect(parseOpeningClaimCorrectionPayload({ ...base, reductionMinor: 0, retainedEarningsMinor: SUSPENSE, suspenseMinor: SUSPENSE })).toBeNull();
    expect(parseOpeningClaimCorrectionPayload({ ...debitPayload, retainedEarningsMinor: -1, suspenseMinor: REDUCTION + 1 })).toBeNull();
    expect(parseOpeningClaimCorrectionPayload({ ...base, suspenseMinor: SUSPENSE + 0.5, retainedEarningsMinor: RETAINED + 0.5 })).toBeNull();
  });
});

describe("the rule", () => {
  const shape = (value: unknown) => ruleOpeningClaimCorrection(value).lines.map((line) => ({
    account: "accountSystemKey" in line ? line.accountSystemKey : "CONTROL", debit: line.debitMinor, credit: line.creditMinor,
  }));

  test("opening claim correction rule posts debit retained, credit suspense and credit the control account for the credit-side split", () => {
    expect(shape(base)).toEqual([
      { account: RETAINED_KEY, debit: RETAINED, credit: 0 },
      { account: SUSPENSE_KEY, debit: 0, credit: SUSPENSE },
      { account: "CONTROL", debit: 0, credit: REDUCTION },
    ]);
  });

  test("opening claim correction rule undo is the exact mirror of the credit-side apply", () => {
    expect(shape({ ...base, direction: "undo" })).toEqual([
      { account: RETAINED_KEY, debit: 0, credit: RETAINED },
      { account: SUSPENSE_KEY, debit: SUSPENSE, credit: 0 },
      { account: "CONTROL", debit: REDUCTION, credit: 0 },
    ]);
  });

  test("opening claim correction rule posts and mirrors the debit-side split", () => {
    expect(shape(debitPayload)).toEqual([
      { account: RETAINED_KEY, debit: DEBIT_SHAPE.retainedEarningsMinor, credit: 0 },
      { account: SUSPENSE_KEY, debit: DEBIT_SHAPE.suspenseMinor, credit: 0 },
      { account: "CONTROL", debit: 0, credit: REDUCTION },
    ]);
    expect(shape({ ...debitPayload, direction: "undo" })).toEqual([
      { account: RETAINED_KEY, debit: 0, credit: DEBIT_SHAPE.retainedEarningsMinor },
      { account: SUSPENSE_KEY, debit: 0, credit: DEBIT_SHAPE.suspenseMinor },
      { account: "CONTROL", debit: REDUCTION, credit: 0 },
    ]);
  });

  test("opening claim correction rule leaves out a zero part and balances what is left", () => {
    expect(shape({ ...base, suspenseMinor: 0, suspenseSide: "DEBIT", retainedEarningsMinor: REDUCTION })).toEqual([
      { account: RETAINED_KEY, debit: REDUCTION, credit: 0 },
      { account: "CONTROL", debit: 0, credit: REDUCTION },
    ]);
  });

  test("opening claim correction rule refuses an unbalanced payload on either side", () => {
    expect(() => ruleOpeningClaimCorrection({ ...debitPayload, suspenseMinor: DEBIT_SHAPE.suspenseMinor + 1 })).toThrow(unverified);
    expect(() => ruleOpeningClaimCorrection({ ...base, retainedEarningsMinor: RETAINED + 1 })).toThrow(unverified);
    expect(() => ruleOpeningClaimCorrection({ ...base, suspenseMinor: 0, suspenseSide: "CREDIT", retainedEarningsMinor: REDUCTION })).toThrow(unverified);
  });
});

describe("the debit-side split end to end", () => {
  test("opening claim correction with the suspense part debited posts debit 3100 and 1900 and credit the control account", async () => {
    const w = await seedWorld("debit-apply", DEBIT_SHAPE);
    const before = await net(w);
    const result = await door(w, "apply");
    expect(result.row).toEqual({ amountDueMinor: CORRECTED, amountRecoveredMinor: 0, status: "OPEN" });
    const lines = await w.t.run(async (ctx) => {
      const rows = await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", result.journalEntryId as never)).collect();
      return await Promise.all(rows.map(async (line) => ({ key: (await ctx.db.get(line.accountId))?.systemKey, debit: line.debitMinor, credit: line.creditMinor, date: line.accountingDate })));
    });
    expect(lines).toHaveLength(3);
    expect(lines).toEqual(expect.arrayContaining([
      { key: RETAINED_KEY, debit: DEBIT_SHAPE.retainedEarningsMinor, credit: 0, date: OPENING_DATE },
      { key: SUSPENSE_KEY, debit: DEBIT_SHAPE.suspenseMinor, credit: 0, date: OPENING_DATE },
      { key: RECEIVABLE, debit: 0, credit: REDUCTION, date: OPENING_DATE },
    ]));
    const after = await net(w);
    expect(after[RECEIVABLE]).toBe(before[RECEIVABLE] - REDUCTION);
    expect(after[RETAINED_KEY]).toBe(before[RETAINED_KEY] + DEBIT_SHAPE.retainedEarningsMinor);
    expect(after[SUSPENSE_KEY]).toBe(DEBIT_SHAPE.suspenseMinor);
    expect(await rowsSum(w)).toBe(after[RECEIVABLE]);
    expect(await ledgerSoundProblems(w)).toEqual([]);
    const ceiling = await w.owner.query(previewRecognition, { orgId: w.orgId });
    expect(ceiling).toMatchObject({ available: true, remainingCeilingMinor: OPENING_RETAINED - DEBIT_SHAPE.retainedEarningsMinor });
  });

  test("opening claim correction with the suspense part debited undoes as the exact mirror and restores the ceiling", async () => {
    const w = await seedWorld("debit-undo", DEBIT_SHAPE);
    const original = await net(w);
    await door(w, "apply");
    const undone = await door(w, "undo");
    expect(undone.row).toEqual({ amountDueMinor: ALLOCATION, amountRecoveredMinor: 0, status: "OPEN" });
    expect(await net(w)).toEqual({ ...original, [SUSPENSE_KEY]: 0 });
    expect((await claimEvents(w)).map((e) => [e.eventVersion, e.status])).toEqual([[1, "POSTED"], [2, "POSTED"]]);
    expect(await ledgerSoundProblems(w)).toEqual([]);
    expect(await w.owner.query(previewRecognition, { orgId: w.orgId })).toMatchObject({ available: true, remainingCeilingMinor: OPENING_RETAINED });
  });
});

describe("the hook and the registry refuse what does not balance", () => {
  const command = (w: ClaimWorld, payloadOver: Record<string, unknown> = {}) => ({
    orgId: w.orgId, eventType: "OPENING_SUPPLIER_CLAIM_CORRECTED", sourceType: "openingSupplierClaimCorrections", sourceId: w.item.recoveryId, eventVersion: 1,
    accountingDate: OPENING_DATE, occurredAt: OPENING_DATE, currency: "JOD",
    idempotencyKey: `opening_supplier_claim_correction_${w.item.recoveryId}_apply`,
    payload: {
      itemId: "OC1", direction: "apply", recoveryId: w.item.recoveryId, openingDraftId: w.item.openingDraftId, openingRowKey: w.item.openingRowKey,
      reductionMinor: REDUCTION, retainedEarningsMinor: RETAINED, suspenseMinor: SUSPENSE, suspenseSide: SUSPENSE_SIDE, ...payloadOver,
    },
  });
  const toCorrected = (w: ClaimWorld) => w.t.run((ctx) => ctx.db.patch(w.recoveries["oballoc-5"], { amountDueMinor: CORRECTED }));
  const refusedPost = async (w: ClaimWorld, payloadOver: Record<string, unknown>) => {
    const before = await dbSnapshot(w.t, tables);
    await expect(w.owner.mutation(internal.accountingLedger.post, command(w, payloadOver))).rejects.toThrow(unverified);
    expect(await dbSnapshot(w.t, tables)).toEqual(before);
    expect(await claimEvents(w)).toHaveLength(0);
  };

  test("opening claim correction hook refuses an unbalanced credit-side payload even when the row already holds the corrected amount", async () => {
    const w = await seedWorld("hook-credit");
    await toCorrected(w);
    await refusedPost(w, { retainedEarningsMinor: RETAINED + 1 });
    await refusedPost(w, { suspenseMinor: SUSPENSE - 1 });
  });

  test("opening claim correction hook refuses an unbalanced debit-side payload even when the row already holds the corrected amount", async () => {
    const w = await seedWorld("hook-debit", DEBIT_SHAPE);
    await toCorrected(w);
    await refusedPost(w, { ...DEBIT_SHAPE, suspenseMinor: DEBIT_SHAPE.suspenseMinor + 1 });
    await refusedPost(w, { ...DEBIT_SHAPE, retainedEarningsMinor: DEBIT_SHAPE.retainedEarningsMinor - 1 });
  });

  test("opening claim correction hook refuses a balanced payload whose side differs from the registered item", async () => {
    const credit = await seedWorld("hook-side-credit-registry");
    await toCorrected(credit);
    await refusedPost(credit, { ...DEBIT_SHAPE });
    const debit = await seedWorld("hook-side-debit-registry", DEBIT_SHAPE);
    await toCorrected(debit);
    await refusedPost(debit, { retainedEarningsMinor: RETAINED, suspenseMinor: SUSPENSE, suspenseSide: "CREDIT" });
  });

  test("opening claim correction registry that does not balance is reported and refused on either side", async () => {
    for (const [label, shape] of [
      ["registry-credit-unbalanced", { suspenseMinor: SUSPENSE + 1 }],
      ["registry-debit-unbalanced", { ...DEBIT_SHAPE, suspenseMinor: DEBIT_SHAPE.suspenseMinor + 1 }],
      ["registry-credit-zero", { suspenseMinor: 0, retainedEarningsMinor: REDUCTION }],
      ["registry-no-side", { suspenseSide: undefined }],
    ] as const) {
      const w = await seedWorld(label, shape);
      expect((await plan(w)).registryProblems.length).toBeGreaterThan(0);
      const before = await dbSnapshot(w.t, tables);
      await expect(door(w, "apply")).rejects.toThrow(/registry contradicts itself/);
      expect(await dbSnapshot(w.t, tables)).toEqual(before);
      expect((await claimRow(w))?.amountDueMinor).toBe(ALLOCATION);
    }
  });
});
