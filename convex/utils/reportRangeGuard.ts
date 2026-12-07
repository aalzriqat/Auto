import { ConvexError } from "convex/values";
import { reportRangeProblem } from "../../lib/reportRange";

/**
 * Interactive reports collect their whole result set, so an unbounded or
 * inverted range is both a correctness bug (silently empty results) and a cost
 * one. Reject rather than clamp: a caller asking for ten years should be told,
 * not quietly handed one.
 */
export function assertReportRange(startDate: number, endDate: number): void {
  const problem = reportRangeProblem(startDate, endDate);
  if (problem === "NOT_VALID") throw new ConvexError("Report start and end dates must be valid timestamps.");
  if (problem === "REVERSED") throw new ConvexError("Report start date must not be after the end date.");
  if (problem === "TOO_LONG") throw new ConvexError("Interactive reports are limited to 366 days. Narrow the range.");
}
