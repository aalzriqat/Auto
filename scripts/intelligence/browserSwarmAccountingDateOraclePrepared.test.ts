import { describe, expect, it } from "vitest";
import {
  evaluateManualJournalPrepared,
  type ManualJournalPreparedObservation,
  type DraftView,
} from "./browserSwarmAccountingDateOracle";

// SCRUM-1057 part 3: the create-door oracle moved out of browserSwarmAccountingDateOracle.test.ts, which would otherwise grow past its size ceiling.

describe("SCRUM-1057 evaluateManualJournalPrepared: the create door only; anything unobserved is a violation, never unjudged or clean", () => {
  const SENT = [
    { accountId: "a", debitMinor: 100, creditMinor: 0 },
    { accountId: "b", debitMinor: 0, creditMinor: 100 },
  ] as const;
  const DATE = 1581768000000;
  const accepted = { kind: "ACCEPTED", value: null } as const;
  const prepared = (over: Partial<DraftView> = {}): DraftView => ({
    id: "d-new", status: "PENDING_APPROVAL", memo: "m", accountingDate: DATE, createdBy: "owner", lines: [...SENT],
    reviewedBy: null, decidedAt: null, rejectionReason: null, journalEntryId: null, ...over,
  });
  const base = (over: Partial<ManualJournalPreparedObservation> = {}): ManualJournalPreparedObservation => ({
    memo: "m",
    declaredDate: DATE,
    sentLines: SENT,
    createAttempt: accepted,
    entriesBefore: [],
    entriesAfter: [],
    draftsBefore: [],
    draftsAfter: [prepared()],
    ...over,
  });

  it("passes only when the create was accepted, stored exactly the draft sent, and nothing posted", () => {
    expect(evaluateManualJournalPrepared(base())).toEqual({ violations: [], unjudged: [] });
  });

  it("claims no approve door: the observation has no approval field", () => {
    expect("approveAttempt" in base()).toBe(false);
  });

  it.each([
    ["a lapsed session", { kind: "LAPSED" } as const, /was not exercised/],
    ["a rate limit", { kind: "UNCLASSIFIED", message: "Rate limit exceeded" } as const, /was not exercised/],
    ["a refusal", { kind: "REFUSED", message: "Manual journal entries are turned off during the pilot." } as const, /was not exercised: it failed \(Manual journal entries are turned off/],
  ])("fails the create on %s", (_name, outcome, pattern) => {
    const verdict = evaluateManualJournalPrepared(base({ createAttempt: outcome, draftsAfter: [] }));
    expect(verdict.unjudged).toEqual([]);
    expect(verdict.violations).toEqual([expect.stringMatching(pattern)]);
  });

  it("fails an accepted create that left no draft, or two", () => {
    expect(evaluateManualJournalPrepared(base({ draftsAfter: [] })).violations).toEqual([expect.stringMatching(/left no pending draft/)]);
    expect(evaluateManualJournalPrepared(base({ draftsAfter: [prepared(), prepared({ id: "d-two" })] })).violations).toEqual([
      expect.stringMatching(/prepared 2 drafts/),
    ]);
  });

  it.each([
    ["a changed date", { accountingDate: DATE + 1 }, /not the declared/],
    ["changed lines", { lines: [{ accountId: "a", debitMinor: 101, creditMinor: 0 }, SENT[1]] }, /not the lines submitted/],
    ["a decision already recorded", { reviewedBy: "someone" }, /already records a decision/],
    ["a journal already posted from it", { journalEntryId: "je-1" }, /already points at journal je-1/],
    ["a status other than pending", { status: "POSTED" }, /not PENDING_APPROVAL/],
  ] as const)("fails a stored draft with %s", (_name, over, pattern) => {
    const verdict = evaluateManualJournalPrepared(base({ draftsAfter: [prepared(over)] }));
    expect(verdict.unjudged).toEqual([]);
    expect(verdict.violations).toEqual([expect.stringMatching(pattern)]);
  });

  it("fails a journal carrying the memo, which nobody approved", () => {
    const row = { id: "je-1", status: "POSTED", memo: "m", periodId: "p", accountingDate: DATE };
    expect(evaluateManualJournalPrepared(base({ entriesAfter: [row] })).violations).toEqual([
      expect.stringMatching(/though no second person approved it/),
    ]);
  });

  it("is unjudged, not a pass, for a journal or draft that another source wrote", () => {
    const row = { id: "je-9", status: "POSTED", memo: "someone else", periodId: "p", accountingDate: DATE };
    expect(evaluateManualJournalPrepared(base({ entriesAfter: [row] })).unjudged).toEqual([expect.stringMatching(/no link to another source/)]);
    expect(evaluateManualJournalPrepared(base({ draftsAfter: [prepared(), prepared({ id: "d-other", memo: "other" })] })).unjudged).toEqual([
      expect.stringMatching(/a new pending draft d-other appeared/),
    ]);
  });

  it("fails a pending draft that left the list or changed", () => {
    const existing = prepared({ id: "d-old", memo: "old" });
    expect(evaluateManualJournalPrepared(base({ draftsBefore: [existing], draftsAfter: [prepared()] })).violations).toEqual([
      expect.stringMatching(/left the pending list/),
    ]);
    const altered = { ...existing, lines: [{ accountId: "a", debitMinor: 5, creditMinor: 0 }] };
    expect(evaluateManualJournalPrepared(base({ draftsBefore: [existing], draftsAfter: [prepared(), altered] })).violations).toEqual([
      expect.stringMatching(/lines changed/),
    ]);
  });

  it.each([
    ["journals before", { entriesBefore: null }],
    ["journals after", { entriesAfter: null }],
    ["drafts before", { draftsBefore: null }],
    ["drafts after", { draftsAfter: null }],
  ] as const)("fails, not unjudged, when the %s read is missing", (_name, over) => {
    const verdict = evaluateManualJournalPrepared(base(over));
    expect(verdict.unjudged).toEqual([]);
    expect(verdict.violations).toEqual([expect.stringMatching(/could not be read/)]);
  });
});
