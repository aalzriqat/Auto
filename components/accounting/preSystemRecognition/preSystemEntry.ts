import type { FunctionArgs } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { preSystemMargin } from "@/lib/preSystemRecognition";
import type { PreSystemView } from "./preSystemShared";

/**
 * SCRUM-997 part C: the one place the screen meets the shape of a recognition's figures. The owner has only a net result
 * for the days before the system started, so "net result only" is the default; "sales and cost" stays for an
 * organization that has both. Everything else on the screen asks this module what a row holds and what to send.
 *
 * The typed API on main accepts and stores sales and cost only. Net-only requests are being added to the backend on
 * branch agent/scrum-997-net-result-only (not merged); nothing here invents a field in the generated types. Until it
 * lands, a net-only request is not sent and a net-only row is shown but cannot be approved from this screen.
 *
 * TO WIRE when the backend lands (all in this file):
 *   1. NET_RESULT_REQUESTS_ACCEPTED = true.
 *   2. requestArgs: return the backend's net-only argument for mode "net" (likely `{ orgId, netResultMinor, reason }`).
 *   3. storedNetMinor: read the backend's typed field instead of the defensive lookup.
 *   4. reviewedFigures: return the backend's expected-net argument for a net row.
 *   5. NET_RESULT_ACCOUNT_CODE: the chart code of "Net Result of Deals Before System Start".
 */
export type EntryMode = "net" | "gross";
export const DEFAULT_ENTRY_MODE: EntryMode = "net";

/** False until the backend accepts a net-only request. */
export const NET_RESULT_REQUESTS_ACCEPTED = false;

/** The chart code of the net-result account, unknown until the backend defines it; the line then shows its name only. */
export const NET_RESULT_ACCOUNT_CODE: string | null = null;

/** The field name the backend is expected to use for a stored net result. Read defensively; not in the generated types. */
const NET_RESULT_FIELD = "netResultMinor";

type RequestArgs = FunctionArgs<typeof api.openingPreSystemRecognition.requestRecognition>;
/** Plain numbers (not derived from FunctionArgs) so the contract-skew checker can read the value type at the call. */
type ReviewedFigures = { expectedSalesMinor: number; expectedCostMinor: number };

/** What the person typed, already parsed to integer minor units (null when the text is not a valid amount). */
export type EnteredFigures =
  | { mode: "net"; netMinor: number | null }
  | { mode: "gross"; salesMinor: number | null; costMinor: number | null };

/** What a stored row holds. "unreadable" means neither shape could be read; the screen shows dashes and offers no approval. */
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

/** The request to send, or null when the amounts are not valid or the backend does not accept this mode yet. */
export function requestArgs(orgId: Id<"organizations">, figures: EnteredFigures, reason: string): RequestArgs | null {
  if (!enteredAmountsValid(figures)) return null;
  if (figures.mode === "net") {
    // TO WIRE (2): the backend's net-only argument. Main has none, so nothing is sent.
    return null;
  }
  if (figures.salesMinor === null || figures.costMinor === null) return null;
  return { orgId, salesMinor: figures.salesMinor, costMinor: figures.costMinor, reason };
}

function storedNetMinor(view: PreSystemView): unknown {
  // TO WIRE (3): replace with the typed field once the generated types carry it.
  return (view as Readonly<Record<string, unknown>>)[NET_RESULT_FIELD];
}

/** Whichever figures the row holds. A row with both a sales/cost pair and a net result is read as the pair. */
export function storedFigures(view: PreSystemView): StoredFigures {
  const sales: unknown = view?.salesMinor;
  const cost: unknown = view?.costMinor;
  if (isPositiveWhole(sales) && isPositiveWhole(cost)) {
    return { kind: "gross", salesMinor: sales, costMinor: cost, marginMinor: preSystemMargin(sales, cost) };
  }
  const net = storedNetMinor(view);
  if (isPositiveWhole(net)) return { kind: "net", netMinor: net };
  return { kind: "unreadable" };
}

/**
 * The stored figures an approval (of the recognition or of its undo) must send back, so the backend can refuse when they
 * changed. Null when this screen cannot state them in the backend's terms; the approve button is then not offered.
 */
export function reviewedFigures(view: PreSystemView): ReviewedFigures | null {
  const figures = storedFigures(view);
  if (figures.kind === "gross") return { expectedSalesMinor: figures.salesMinor, expectedCostMinor: figures.costMinor };
  // TO WIRE (4): a net row's expected-net argument. Main's approval takes sales and cost only.
  return null;
}
