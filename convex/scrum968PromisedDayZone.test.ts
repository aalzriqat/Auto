// NON-PILOT-CERTIFYING: turns the balance switch off through test-utils/pilotSwitchMock.ts to exercise the dark path; every other switch keeps its shipped value.
/**
 * SCRUM-968 flip blocker 2 (c26604): the END of the promised day is the end of that calendar day in the ORGANISATION's time
 * zone, not in UTC. The comparison of the promised date was already by organisation day (`sameOrgDay`); the expiry was by UTC day,
 * so for an Amman dealer (UTC+3) a promise made for 10 December still counted as kept at 02:00 on 11 December.
 *
 * Asia/Amman is UTC+3 all year (no daylight saving since 2022). 2026-12-10 ends at 2026-12-10T20:59:59.999Z there.
 * Evidence boundary: pure rules plus convex-test (serialized; proves rules, not OCC).
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { seedCashApplicationDeal } from "../test-utils/cashApplicationDealFixture";
import { refusalDataOf } from "../test-utils/financedDealFixture";
import { api } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { approvalVerdict, endOfPromisedDayMs } from "./utils/cashBalanceApproval";
import { cashBalanceRequestVerdict } from "./utils/cashBalanceRequestEligibility";
import type { CashCompletionTerms } from "./utils/cashCompletionTerms";

const pilot = vi.hoisted(() => ({ balanceDisabled: false }));
vi.mock("./utils/saleDebtContainment", async (importOriginal) =>
  (await import("../test-utils/pilotSwitchMock")).saleDebtSwitchModule(await importOriginal(), pilot));
vi.mock("./rateLimit", () => ({
  rateLimiter: { limit: vi.fn().mockResolvedValue({ ok: true }), check: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }) },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

const MODULES = import.meta.glob("./**/*.*s");
const AMMAN = "Asia/Amman";
/** The promised date a screen sends: the calendar key (UTC midnight) of 10 December 2026. */
const PROMISED_KEY = Date.UTC(2026, 11, 10);
const LOCAL_2330_ON_THE_10TH = Date.UTC(2026, 11, 10, 20, 30); // 23:30 Amman
const LOCAL_2359_ON_THE_10TH = Date.UTC(2026, 11, 10, 20, 59, 59, 999);
const LOCAL_0000_ON_THE_11TH = Date.UTC(2026, 11, 10, 21, 0, 0, 0);
const LOCAL_0200_ON_THE_11TH = Date.UTC(2026, 11, 10, 23, 0); // 02:00 Amman: still the 10th in UTC
let counter = 0;
const key = () => `k968z-${++counter}`;

describe("endOfPromisedDayMs: the last millisecond of the promised calendar day in the organisation's zone", () => {
  test("Amman: a promised UTC-midnight key ends at 23:59:59.999 local, which is 20:59:59.999Z", () => {
    expect(endOfPromisedDayMs(PROMISED_KEY, AMMAN)).toBe(LOCAL_2359_ON_THE_10TH);
  });

  test("a promised instant is read in the zone: 22:30Z on the 10th is already the 11th in Amman", () => {
    expect(endOfPromisedDayMs(Date.UTC(2026, 11, 10, 22, 30), AMMAN)).toBe(Date.UTC(2026, 11, 11, 20, 59, 59, 999));
  });

  test("a zone west of UTC ends its day later than the UTC day does", () => {
    expect(endOfPromisedDayMs(Date.UTC(2026, 11, 10, 12), "America/New_York")).toBe(Date.UTC(2026, 11, 11, 4, 59, 59, 999));
  });
});

describe("the promised day ends at local midnight for every judge of the promise", () => {
  const app = (extra: Partial<Doc<"financeApplications">> = {}) =>
    ({ status: "APPROVED", expectedPaymentDate: PROMISED_KEY, ...extra }) as Doc<"financeApplications">;
  const terms = {
    kind: "CASH", currency: "JOD", invoiceMinor: 20_000_000, quoteDepositMinor: 5_000_000, openingDepositMinor: 0,
    appliedMinor: 5_000_000, balanceMinor: 15_000_000, treatment: "APPLY_TO_DEALER_AMOUNT", fingerprint: "fp",
  } as unknown as CashCompletionTerms;
  const approval = { status: "APPROVED", termsFingerprint: "fp", balanceMinor: 15_000_000, promisedDate: PROMISED_KEY } as Doc<"cashSaleBalanceApprovals">;

  test("request: accepted at 23:30 local on the promised day, refused from 00:00 local, refused at 02:00 local (UTC still says the 10th)", () => {
    const verdict = (now: number) => cashBalanceRequestVerdict({ app: app(), terms, now, liveApprovalCount: 0, timeZone: AMMAN });
    expect(verdict(LOCAL_2330_ON_THE_10TH).ok).toBe(true);
    expect(verdict(LOCAL_2359_ON_THE_10TH).ok).toBe(true);
    expect(verdict(LOCAL_0000_ON_THE_11TH)).toEqual({ ok: false, code: "CASH_BALANCE_APPROVAL_INVALID_DATE" });
    expect(verdict(LOCAL_0200_ON_THE_11TH)).toEqual({ ok: false, code: "CASH_BALANCE_APPROVAL_INVALID_DATE" });
  });

  test("before handover the approval is valid at 23:30 local and expired at 02:00 local the next day", () => {
    const judge = (now: number) => approvalVerdict(approval, app(), terms, now, AMMAN);
    expect(judge(LOCAL_2330_ON_THE_10TH)).toEqual({ valid: true });
    expect(judge(LOCAL_0200_ON_THE_11TH)).toEqual({ valid: false, reason: "PROMISE_EXPIRED" });
  });

  test("after handover a passed promised day never voids the approval", () => {
    expect(approvalVerdict(approval, app({ vehicleHandoverAt: LOCAL_2330_ON_THE_10TH }), terms, LOCAL_0200_ON_THE_11TH, AMMAN)).toEqual({ valid: true });
  });
});

describe("requestBalanceApproval at the organisation's clock (Amman, UTC+3)", () => {
  beforeEach(() => { pilot.balanceDisabled = false; vi.useFakeTimers({ toFake: ["Date"] }); });
  afterEach(() => { vi.useRealTimers(); });

  async function requestAt(now: number) {
    vi.setSystemTime(Date.UTC(2026, 11, 2, 9));
    const s = await seedCashApplicationDeal(`zone_${now}`, MODULES);
    await s.t.run((ctx) => ctx.db.patch(s.applicationId, { expectedPaymentDate: PROMISED_KEY }));
    vi.setSystemTime(now);
    return await refusalDataOf(s.salesperson.as.mutation(api.cashSaleBalanceApprovals.requestBalanceApproval, {
      orgId: s.orgId, applicationId: s.applicationId, reason: "Customer pays the balance on delivery", idempotencyKey: key(),
    }));
  }

  test("23:30 local on the promised day: the request is accepted", async () => {
    expect(await requestAt(LOCAL_2330_ON_THE_10TH)).toBeNull();
  });

  test("02:00 local on the next day: the request is refused as a passed date, although UTC still says the 10th", async () => {
    expect((await requestAt(LOCAL_0200_ON_THE_11TH))?.code).toBe("CASH_BALANCE_APPROVAL_INVALID_DATE");
  });
});
