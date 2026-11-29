/**
 * SCRUM-997 part C: the one module that decides what a request sends and what a stored row holds. Until the backend
 * accepts a net-only request (branch agent/scrum-997-net-result-only, not on main), a net-only request is never sent and
 * a net-only row is never approved with made-up sales or cost; sales-and-cost requests and approvals are unchanged.
 */
import { expect, test } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import {
  DEFAULT_ENTRY_MODE, NET_RESULT_REQUESTS_ACCEPTED, enteredAmountsValid, enteredProfitMinor, requestArgs, reviewedFigures, storedFigures,
} from "./preSystemEntry";
import type { PreSystemView } from "./preSystemShared";

const orgId = "dealer" as Id<"organizations">;
const row = (overrides: Record<string, unknown>) => ({
  recognitionId: "rec-1", status: "PENDING", salesMinor: 12_500_000, costMinor: 10_000_000, windowStart: 1, windowEnd: 2,
  reason: "r", requestedByMe: false, journalEntryId: null, undoRequestedByMe: false, undoReason: null, undoJournalEntryId: null,
  ...overrides,
}) as unknown as PreSystemView;

test("net result only is the default, and main does not accept it yet", () => {
  expect(DEFAULT_ENTRY_MODE).toBe("net");
  expect(NET_RESULT_REQUESTS_ACCEPTED).toBe(false);
});

test("a valid net result is previewed but not sent", () => {
  const figures = { mode: "net" as const, netMinor: 2_500_000 };
  expect(enteredAmountsValid(figures)).toBe(true);
  expect(enteredProfitMinor(figures)).toBe(2_500_000);
  expect(requestArgs(orgId, figures, "why")).toBeNull();
});

test.each([0, -1, 1.5, null])("a net result of %s is not valid", (netMinor) => {
  expect(enteredAmountsValid({ mode: "net", netMinor })).toBe(false);
  expect(enteredProfitMinor({ mode: "net", netMinor })).toBeNull();
});

test("sales and cost are sent as typed, with the backend's margin for the preview", () => {
  const figures = { mode: "gross" as const, salesMinor: 12_500_000, costMinor: 10_000_000 };
  expect(enteredProfitMinor(figures)).toBe(2_500_000);
  expect(requestArgs(orgId, figures, "why")).toEqual({ orgId, salesMinor: 12_500_000, costMinor: 10_000_000, reason: "why" });
  expect(requestArgs(orgId, { mode: "gross", salesMinor: null, costMinor: 1 }, "why")).toBeNull();
});

test("a sales-and-cost row is read as such and approved with its own figures", () => {
  expect(storedFigures(row({}))).toEqual({ kind: "gross", salesMinor: 12_500_000, costMinor: 10_000_000, marginMinor: 2_500_000 });
  expect(reviewedFigures(row({}))).toEqual({ expectedSalesMinor: 12_500_000, expectedCostMinor: 10_000_000 });
});

test("a row with a net result and no sales or cost is read as net and offers no approval yet", () => {
  const net = row({ salesMinor: undefined, costMinor: undefined, netResultMinor: 2_500_000 });
  expect(storedFigures(net)).toEqual({ kind: "net", netMinor: 2_500_000 });
  expect(reviewedFigures(net)).toBeNull();
});

test("a row with a pair and a net result is read as the pair", () => {
  expect(storedFigures(row({ netResultMinor: 1 })).kind).toBe("gross");
});

test("a row with no readable figures is unreadable and offers no approval", () => {
  const empty = row({ salesMinor: null, costMinor: 0 });
  expect(storedFigures(empty)).toEqual({ kind: "unreadable" });
  expect(reviewedFigures(empty)).toBeNull();
});
