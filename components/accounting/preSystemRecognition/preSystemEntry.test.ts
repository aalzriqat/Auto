/**
 * SCRUM-997 part C: the one module that decides what a request sends and what a stored row holds. A net-only request
 * sends the net result alone; a sales-and-cost request sends the pair alone. A row is read with the backend's own shape
 * rule, and its approval sends back only the figures that row holds (owner ruling 2026-11-30: net result is the default).
 */
import { expect, test } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import {
  DEFAULT_ENTRY_MODE, NET_RESULT_ACCOUNT_CODE, approvalArgs, enteredAmountsValid, enteredProfitMinor, requestArgs, shapeCodeClash, storedFigures,
} from "./preSystemEntry";
import type { PreSystemPreview, PreSystemView } from "./preSystemShared";

const orgId = "dealer" as Id<"organizations">;
const row = (overrides: Record<string, unknown>) => ({
  recognitionId: "rec-1", status: "PENDING", salesMinor: 12_500_000, costMinor: 10_000_000, netResultMinor: null, windowStart: 1, windowEnd: 2,
  reason: "r", requestedByMe: false, journalEntryId: null, undoRequestedByMe: false, undoReason: null, undoJournalEntryId: null,
  ...overrides,
}) as unknown as PreSystemView;
const netRow = () => row({ salesMinor: null, costMinor: null, netResultMinor: 4_393_700 });

test("net result only is the default, and its journal credits 4191", () => {
  expect(DEFAULT_ENTRY_MODE).toBe("net");
  expect(NET_RESULT_ACCOUNT_CODE).toBe("4191");
});

test("a valid net result is sent alone, with no sales or cost", () => {
  const figures = { mode: "net" as const, netMinor: 4_393_700 };
  expect(enteredAmountsValid(figures)).toBe(true);
  expect(enteredProfitMinor(figures)).toBe(4_393_700);
  expect(requestArgs(orgId, figures, "why")).toEqual({ orgId, netResultMinor: 4_393_700, reason: "why" });
});

test.each([0, -1, 1.5, null])("a net result of %s is not valid and is not sent", (netMinor) => {
  expect(enteredAmountsValid({ mode: "net", netMinor })).toBe(false);
  expect(enteredProfitMinor({ mode: "net", netMinor })).toBeNull();
  expect(requestArgs(orgId, { mode: "net", netMinor }, "why")).toBeNull();
});

test("sales and cost are sent as typed, with the backend's margin for the preview", () => {
  const figures = { mode: "gross" as const, salesMinor: 12_500_000, costMinor: 10_000_000 };
  expect(enteredProfitMinor(figures)).toBe(2_500_000);
  expect(requestArgs(orgId, figures, "why")).toEqual({ orgId, salesMinor: 12_500_000, costMinor: 10_000_000, reason: "why" });
  expect(requestArgs(orgId, { mode: "gross", salesMinor: null, costMinor: 1 }, "why")).toBeNull();
});

test("a sales-and-cost row is read as such and approved with its own pair only", () => {
  expect(storedFigures(row({}))).toEqual({ kind: "gross", salesMinor: 12_500_000, costMinor: 10_000_000, marginMinor: 2_500_000 });
  expect(approvalArgs(orgId, row({}))).toEqual({
    orgId, recognitionId: "rec-1", expectedSalesMinor: 12_500_000, expectedCostMinor: 10_000_000, expectedWindowStart: 1, expectedWindowEnd: 2,
  });
});

test("a net-only row (sales and cost null) is read as net and approved with its net result only", () => {
  expect(storedFigures(netRow())).toEqual({ kind: "net", netMinor: 4_393_700 });
  const args = approvalArgs(orgId, netRow());
  expect(args).toEqual({ orgId, recognitionId: "rec-1", expectedNetResultMinor: 4_393_700, expectedWindowStart: 1, expectedWindowEnd: 2 });
  expect(args).not.toHaveProperty("expectedSalesMinor");
  expect(args).not.toHaveProperty("expectedCostMinor");
});

test.each([
  ["a pair and a net result", { netResultMinor: 1 }],
  ["no figures", { salesMinor: null, costMinor: null }],
  ["cost of zero", { costMinor: 0 }],
  ["cost above sales", { salesMinor: 1, costMinor: 2 }],
  ["a net result of zero", { salesMinor: null, costMinor: null, netResultMinor: 0 }],
])("a row with %s is unreadable and offers no approval, as the backend would refuse it", (_label, overrides) => {
  expect(storedFigures(row(overrides))).toEqual({ kind: "unreadable" });
  expect(approvalArgs(orgId, row(overrides))).toBeNull();
});

test("each shape is gated on its own code clash, not on the other one's", () => {
  const preview = (codeClash: boolean, netResultCodeClash: boolean) => ({ codeClash, netResultCodeClash }) as PreSystemPreview;
  expect(shapeCodeClash("net", preview(true, false))).toBe(false);
  expect(shapeCodeClash("gross", preview(true, false))).toBe(true);
  expect(shapeCodeClash("net", preview(false, true))).toBe(true);
  expect(shapeCodeClash("gross", preview(false, true))).toBe(false);
  expect(shapeCodeClash("net", undefined)).toBe(false);
});
