import { describe, expect, test } from "vitest";
import { SCRUM1076_CONFIRM, SCRUM1076_POLICY, SCRUM1076_REASON, SCRUM1076_TARGETS } from "./utils/scrum1076Targets";
import { SCRUM987_D21_TARGETS, SCRUM987_TARGETS } from "./utils/scrum987Targets";
/**
 * SCRUM-1076 — the production pins, checked against the facts read from the 2026-12-01 export and against each other.
 * A wrong constant here would pass every fixture test, so these are asserted literally.
 */
describe("production pins", () => {
  test("policy: 30 Nov inside the pinned November period, original on 19 Nov, owner pinned", () => {
    expect(SCRUM1076_POLICY.confirm).toBe(SCRUM1076_CONFIRM);
    expect(SCRUM1076_POLICY.accountingDateMs).toBe(1_795_996_800_000);
    expect(SCRUM1076_POLICY.originalAccountingDateMs).toBe(Date.UTC(2026, 10, 19));
    expect(SCRUM1076_POLICY.period).toEqual({ fiscalYear: 2026, periodNumber: 11, startMs: 1_793_491_200_000, endMs: 1_796_083_199_999 });
    expect(SCRUM1076_POLICY.period.startMs).toBe(Date.UTC(2026, 10, 1));
    expect(SCRUM1076_POLICY.period.endMs).toBe(Date.UTC(2026, 11, 1) - 1);
    expect(SCRUM1076_POLICY.accountingDateMs).toBeGreaterThanOrEqual(SCRUM1076_POLICY.period.startMs);
    expect(SCRUM1076_POLICY.accountingDateMs).toBeLessThanOrEqual(SCRUM1076_POLICY.period.endMs);
    expect(SCRUM1076_POLICY.accountingDateMs).toBeGreaterThan(SCRUM1076_POLICY.originalAccountingDateMs);
    expect(SCRUM1076_POLICY.allowedUtcMonths).toEqual(["2026-11", "2026-12"]);
    expect(SCRUM1076_POLICY.ownerUserId).toBe("kd7v4m3cethfff28gkt49rccq58g98nt");
    expect(SCRUM1076_POLICY.ownerUserId).not.toBe("kd7zsfs5s9ccysz0dscnp2kyfh8g8zce"); // the custodian
    expect(SCRUM1076_POLICY.currency).toBe("JOD");
    expect(SCRUM1076_REASON).toContain("SCRUM-1076");
  });
  test("one target: deal 6, 468.500, the ids read from the export", () => {
    expect(SCRUM1076_TARGETS).toHaveLength(1);
    const [t] = SCRUM1076_TARGETS;
    expect(t).toMatchObject({
      applicationId: "qs7f92tjcf14vgvn4ed7yz97c58j6f6h", feeId: "rh720jw6vdfr9628ype6cadm118jvyst", custodyId: "r97cajd533772vtgna8m6nhj2x8jtx5k",
      entryId: "rd7ffpajp2tjj54q41stff7q618jt1y3", amountMinor: 468_500, finalized: false,
    });
    expect(t.pins).toEqual({
      dealNumber: 6, feeVersion: 1, feeEventId: "jd74j4gg0e64x5n3p37fepsb7h8jt5wc", issueEventId: "jd71ybm4bp2nh06547a5asggsn8jtf2e",
      feeJournalNumber: "JE-P8KD8JVC9C", issueJournalNumber: "JE-DPVS8JTXXP",
    });
    for (const id of [t.applicationId, t.feeId, t.custodyId, t.entryId]) expect(id).toMatch(/^[a-z0-9]{32}$/);
  });
  test("it shares no row with the SCRUM-987 batches", () => {
    const used = new Set([...SCRUM987_TARGETS, ...SCRUM987_D21_TARGETS].flatMap((x) => [x.applicationId, x.feeId, x.custodyId, x.entryId]));
    for (const t of SCRUM1076_TARGETS) for (const id of [t.applicationId, t.feeId, t.custodyId, t.entryId]) expect(used.has(id)).toBe(false);
  });
});
