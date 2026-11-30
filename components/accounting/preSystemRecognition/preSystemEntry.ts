import type { FunctionArgs } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { PRE_SYSTEM_NET_RESULT_CODE, preSystemMargin, preSystemResult } from "@/lib/preSystemRecognition";
import type { PreSystemPreview, PreSystemView } from "./preSystemShared";

/**
 * SCRUM-997 part C: the one place the screen meets the shape of a recognition's figures. The owner has only a net result
 * for the days before the system started (owner ruling 2026-11-30), so "net result only" is the default; "sales and cost"
 * stays for an organization that has both. Everything else on the screen asks this module what a row holds and what to
 * send. A row's shape is read with the backend's own rule (`preSystemResult`), so the screen never offers to approve a
 * row the backend would refuse as malformed.
 */
export type EntryMode = "net" | "gross";
export const DEFAULT_ENTRY_MODE: EntryMode = "net";

/** The chart code of "Net Result of Deals Before System Start", the account the net-only journal credits. */
export const NET_RESULT_ACCOUNT_CODE: string = PRE_SYSTEM_NET_RESULT_CODE;

type RequestArgs = FunctionArgs<typeof api.openingPreSystemRecognition.requestRecognition>;
/** The approval of a recognition and of its undo take the same reviewed figures and window. */
type ApproveArgs = FunctionArgs<typeof api.openingPreSystemRecognition.approveRecognition>;

/** What the person typed, already parsed to integer minor units (null when the text is not a valid amount). */
export type EnteredFigures =
  | { mode: "net"; netMinor: number | null }
  | { mode: "gross"; salesMinor: number | null; costMinor: number | null };

/** What a stored row holds. "unreadable" means it is not one valid shape; the screen shows dashes and offers no approval. */
export type StoredFigures =
  | { kind: "gross"; salesMinor: number; costMinor: number; marginMinor: number | null }
  | { kind: "net"; netMinor: number }
  | { kind: "unreadable" };

const isPositiveWhole = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;

/** Whether the typed amounts are whole positive minor units (the backend still decides sales above cost and the ceiling). */
export function enteredAmountsValid(figures: EnteredFigures): boolean {
  if (figures.mode === "net") return isPositiveWhole(figures.netMinor);
  return isPositiveWhole(figures.salesMinor) && isPositiveWhole(figures.costMinor);
}

/** The amount the journal debits to retained earnings: the net result, or the margin the backend's rule computes. */
export function enteredProfitMinor(figures: EnteredFigures): number | null {
  if (figures.mode === "net") return isPositiveWhole(figures.netMinor) ? figures.netMinor : null;
  return preSystemMargin(figures.salesMinor, figures.costMinor);
}

/**
 * Whether this shape is blocked because one of its account codes is taken by another account. Each shape has its own
 * flag: a foreign 4191 blocks only the net result, a foreign 4190 or 5190 only sales and cost. The preview's `available`
 * is true while either shape can go ahead, so it cannot answer this for the chosen shape.
 */
export function shapeCodeClash(mode: EntryMode, preview: PreSystemPreview | null | undefined): boolean {
  return mode === "net" ? preview?.netResultCodeClash === true : preview?.codeClash === true;
}

/** The request to send, or null when the amounts are not valid. Exactly one shape is sent, never both. */
export function requestArgs(orgId: Id<"organizations">, figures: EnteredFigures, reason: string): RequestArgs | null {
  if (!enteredAmountsValid(figures)) return null;
  if (figures.mode === "net") {
    if (figures.netMinor === null) return null;
    return { orgId, netResultMinor: figures.netMinor, reason };
  }
  if (figures.salesMinor === null || figures.costMinor === null) return null;
  return { orgId, salesMinor: figures.salesMinor, costMinor: figures.costMinor, reason };
}

/** Whichever figures the row holds, read with the backend's rule: a net result alone, or sales and cost with no net result. */
export function storedFigures(view: PreSystemView | null | undefined): StoredFigures {
  const salesMinor = view?.salesMinor ?? null;
  const costMinor = view?.costMinor ?? null;
  const netResultMinor = view?.netResultMinor ?? null;
  const result = preSystemResult({ salesMinor, costMinor, netResultMinor });
  if (result === null) return { kind: "unreadable" };
  if (result.mode === "NET_ONLY" && netResultMinor !== null) return { kind: "net", netMinor: netResultMinor };
  if (result.mode === "SALES_AND_COST" && salesMinor !== null && costMinor !== null) {
    return { kind: "gross", salesMinor, costMinor, marginMinor: result.marginMinor };
  }
  return { kind: "unreadable" };
}

/**
 * The approval (of the recognition or of its undo) for exactly the stored figures and window on screen, so the backend
 * refuses when any of them changed. Only the row's own shape is sent: the backend compares each expected figure with the
 * stored one, and a net-only row has no sales or cost. Null when the row is not one valid shape; approval is then not offered.
 */
export function approvalArgs(orgId: Id<"organizations">, view: PreSystemView): ApproveArgs | null {
  const figures = storedFigures(view);
  const target = { orgId, recognitionId: view.recognitionId, expectedWindowStart: view.windowStart, expectedWindowEnd: view.windowEnd };
  if (figures.kind === "net") {
    return { ...target, expectedNetResultMinor: figures.netMinor };
  }
  if (figures.kind === "gross") {
    return { ...target, expectedSalesMinor: figures.salesMinor, expectedCostMinor: figures.costMinor };
  }
  return null;
}
