/**
 * What an ADD attempt's failure tells the operator. A REFUSED attempt is the
 * server's own answer (a `ConvexError`): it was thrown inside the mutation,
 * so nothing was committed. UNKNOWN is everything else — the response was
 * lost, and the cost may or may not have been recorded. The container
 * classifies; this section only ever repeats what it was told.
 */
export class HandoverCostAttemptError extends Error {
  readonly outcome: "REFUSED" | "UNKNOWN";
  constructor(message: string, outcome: "REFUSED" | "UNKNOWN") {
    super(message);
    this.name = "HandoverCostAttemptError";
    this.outcome = outcome;
  }
}
