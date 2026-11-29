import type { CorrectionLine } from "./postCutoverCorrectionPayload";

/**
 * SCRUM-1019 (ONE-TIME, removable): the fourteen approved corrections of the Bloom Cars ledger, fixed in reviewed code.
 * Nothing here is read from a caller. Production ids and figures were read from the automatic backup
 * `autoflow-2026-11-29_0830Z.zip`, never from the live backend; `planScrum1019` re-proves every one of them against the
 * database before anything is posted. Amounts are JOD minor units (scale 3: 9,250 JOD = 9_250_000).
 *
 * Design record: docs/adr/2026-11-29-scrum1019-post-cutover-correction.md (the item tables there are the source).
 * The follow-up that removes this module also removes `scrum1019Inspection.ts` and `scrum1019PostCutoverCorrection.ts`
 * and makes the engine hook refuse every correction; the event type, its labels and the reversal guard stay.
 */
export const SCRUM1019_ORG_ID = "pd7pw6zrrz9q9ke4sdv6xtw6tn8g8v5n";
export const SCRUM1019_APPROVAL = "SCRUM-1019 owner approval";
export const SCRUM1019_CURRENCY = "JOD";
/** OB-9A318J0VSS, 10 November 2026: an offset is dated on or after it and in the period of its original. */
export const SCRUM1019_OPENING_DATE_MS = 1_794_268_800_000;
export const SCRUM1019_OPENING_JOURNAL_NUMBER = "OB-9A318J0VSS";
/** The two active owners of the pinned organisation; the operator passes one as `actorId`. */
export const SCRUM1019_OWNER_IDS: readonly string[] = ["kd7rn190vv3nkaxps66w4fx8g98eec38", "kd7v4m3cethfff28gkt49rccq58g98nt"];

/** A journal that already exists in production and that an item stands on. */
export interface PinnedJournal {
  journalNumber: string;
  journalEntryId: string;
  accountingEventId: string;
  eventType: string;
  sourceType: string;
  sourceId: string;
  idempotencyKey: string;
  accountingDateMs: number;
  periodId: string;
  cashLineId: string;
  cashSide: "DEBIT" | "CREDIT";
  cashAmountMinor: number;
}

export interface Scrum1019Item {
  id: string;
  group: "A" | "B" | "C";
  /** Who or what the item is about; named in the journal's line descriptions. */
  party: string;
  accountingDateMs: number;
  lines: [CorrectionLine, CorrectionLine];
  /** B2 needs B1 applied. */
  requires?: string;
  /** A: the journal this item offsets (a stated part of its cash line). */
  original?: PinnedJournal;
  /** C: the already-posted forward journal the item stands on. */
  forward?: PinnedJournal;
  /** C: the customer, the deal and the finance company named by the item. */
  customerId?: string;
  applicationId?: string;
  financeCompanyId?: string;
}

const NOV_PERIOD = "jh72q6y9b56kqmydperaqkrde98hke1g";

function original(
  journalNumber: string, journalEntryId: string, accountingEventId: string, eventType: string, sourceType: string,
  sourceId: string, idempotencyKey: string, accountingDateMs: number, cashLineId: string,
  cashSide: "DEBIT" | "CREDIT", cashAmountMinor: number,
): PinnedJournal {
  return {
    journalNumber, journalEntryId, accountingEventId, eventType, sourceType, sourceId, idempotencyKey, accountingDateMs,
    periodId: NOV_PERIOD, cashLineId, cashSide, cashAmountMinor,
  };
}

/** An offset: cash and Opening Balance Suspense, equal and opposite to the original's cash line (or a stated part). */
function offset(id: string, party: string, what: string, source: PinnedJournal, offsetMinor: number): Scrum1019Item {
  const description = `Offset of ${source.journalNumber}, already counted in the 10 Nov opening: ${what} ${party}`;
  // The original's cash line was a credit (cash went out): the offset puts it back, and the other way round.
  const cashSide = source.cashSide === "CREDIT" ? "DEBIT" : "CREDIT";
  const counterSide = cashSide === "DEBIT" ? "CREDIT" : "DEBIT";
  return {
    id, group: "A", party, accountingDateMs: source.accountingDateMs, original: source,
    lines: [
      { account: "CASH_ON_HAND", side: cashSide, amountMinor: offsetMinor, description },
      { account: "OPENING_SUSPENSE", side: counterSide, amountMinor: offsetMinor, description },
    ],
  };
}

const A1 = original("JE-2ZQN8J6R5D", "sh769vf0yrv8pmfwah4k9c2zqn8j6r5d", "jd794qp3pj91xj7fgzcryysrw98j79w0", "VEHICLE_ACQUIRED", "vehicles", "mx7md5swvev7hwtf0nwpcx1qph8j64be", "vehicle_acquired_mx7md5swvev7hwtf0nwpcx1qph8j64be", 1_794_664_853_424, "sn78chs4h19t4z0k6datw86hbn8j640x", "CREDIT", 9_250_000);
const A2 = original("JE-R6098JJV4H", "sh75amns85k2xjnjcztfkjr6098jjv4h", "jd79rz7wsp22b66j6nt2pz6n058jjx9p", "DEPOSIT_RECEIVED", "deposits", "p177fz6fcsmcadd105p04s3mfh8jksjz", "deposit_received_p177fz6fcsmcadd105p04s3mfh8jksjz", 1_795_194_313_522, "sn73f8dsb36j116dvnnadjx5js8jkbsg", "DEBIT", 10_500_000);
const A3 = original("JE-FS7X8JY2H4", "sh7c4zhfpy2vp2zmc9crz2fs7x8jy2h4", "jd75ehfe6s5evjryc4baw09az58jz2m3", "SUPPLIER_PAYMENT_SETTLED", "vehicleSupplierPayables", "mh7qhsfc11j261jq9rwmpsar498jjmy9", "supplier_payment_settled_mh7qhsfc11j261jq9rwmpsar498jjmy9_1", 1_795_686_546_041, "sn75kms6zy9qjtm7chmnf2a7xh8jzjfd", "CREDIT", 9_350_000);
const A4 = original("JE-RSK18J8TJ7", "sh73q9wbwbevkh2gs4xbexrsk18j8tj7", "jd7bw9bf0r8zkat3y9612e532h8j9s17", "EMPLOYEE_ADVANCE_PAID", "employeeAdvances", "ps72cx2meek8j8s5z1a5634ct98j8pmh", "employee_advance_paid_ps72cx2meek8j8s5z1a5634ct98j8pmh", 1_794_739_864_678, "sn786zx07cbqm5sjggg2fr1jjn8j9ec9", "CREDIT", 170_000);
const A5 = original("JE-Q1FX8J8TY3", "sh75a6dm7qcgxzabjnsjhfq1fx8j8ty3", "jd76pqn1jbe9bhtq398tws9ma98j9s8t", "EMPLOYEE_ADVANCE_PAID", "employeeAdvances", "ps7a3xfrmbsm9jy9chy7za301s8j9tdm", "employee_advance_paid_ps7a3xfrmbsm9jy9chy7za301s8j9tdm", 1_794_741_209_117, "sn7886qrf67cqj9ydvr2hhesnd8j9kkg", "CREDIT", 120_000);
const A6 = original("JE-SAX18JZNWQ", "sh7bm500qxss89erd1z62msax18jznwq", "jd7e9rjs9vamscdfy70qjhbst18jy22a", "DEPOSIT_RECEIVED", "deposits", "p172as2gcfqayf9z5357hm6ced8jyk37", "deposit_received_p172as2gcfqayf9z5357hm6ced8jyk37", 1_795_694_955_326, "sn722c5gq034d707z82tqcgcw98jz397", "DEBIT", 2_100_000);
const A7 = original("JE-TWM58JZTXB", "sh7f6qby2ttcnxg2rnavaatwm58jztxb", "jd7f9k8rtah49d4e1w9ng6f5s18jyx4j", "CUSTODY_CASH_ISSUED", "financeDealCustodyEntries", "rd788d15gd3ghfbswc7b02kcxs8jyyt3", "custody_entry_rd788d15gd3ghfbswc7b02kcxs8jyyt3", 1_795_689_801_288, "sn7ctd77ws69p8kyp2rr4nqx6h8jyphh", "CREDIT", 870_000);
const A8 = original("JE-47HH8JCZ6K", "sh75w1r484457q4kngvxv947hh8jcz6k", "jd76z4r1hqpk6w1ep49aq3fcqx8jck0h", "DEPOSIT_RECEIVED", "deposits", "p172vdx9md29nmmsa7ca2vjqvd8jcp0g", "deposit_received_p172vdx9md29nmmsa7ca2vjqvd8jcp0g", 1_794_928_658_018, "sn7b5605et7m5y0bax09k48tss8jdn7y", "DEBIT", 50_000);

/**
 * B items are dated by the owner (SCRUM-1019 comments 26376-26379), not by the day of the backup. Each is UTC midnight of
 * its own day, pinned in this reviewed file; the caller never supplies a date.
 */
const B1_DATE_MS = 1_794_614_400_000; // 2026-11-14
const B2_DATE_MS = 1_794_700_800_000; // 2026-11-15
const B4_DATE_MS = 1_795_046_400_000; // 2026-11-19
const B3_DATE_MS = 1_795_305_600_000; // 2026-11-22

const MOUSA_FORWARD = original("JE-N8CS8JYFAW", "sh7d39stxm88eqkp31927zn8cs8jyfaw", "jd7erkesxjh7xepax7srpkv9258jycv3", "FINANCE_COMPANY_FORWARD_PAID", "financeCompanyForwards", "q17kn8mm23y1nme144hwk4gb6n8jz3hz", "finance_company_forward_qs772sq1zm8z7tv06sjbvp25yh8jzy2s_v1", 1_795_651_200_000, "sn745dm0wnyraz6z6g6zrxsq6h8jyx64", "CREDIT", 310_000);
const MOUSA = {
  customerId: "nh741b2sevj4v1xz3v0g25mvqn8j7vj5",
  applicationId: "qs772sq1zm8z7tv06sjbvp25yh8jzy2s",
  financeCompanyId: "r174ep5k9jw7mfbwxem7dc9h2s8hj0kj",
};

interface PlainEntry { debit: CorrectionLine["account"]; credit: CorrectionLine["account"]; amountMinor: number; text: string }

function plain(id: string, group: "B" | "C", party: string, entry: PlainEntry, extra: Pick<Scrum1019Item, "accountingDateMs"> & Partial<Scrum1019Item>, dims: Partial<CorrectionLine> = {}): Scrum1019Item {
  const { debit, credit, amountMinor, text } = entry;
  return {
    id, group, party, ...extra,
    lines: [
      { account: debit, side: "DEBIT", amountMinor, description: text, ...(debit === "SALES_CONSIDERATION_REDUCTIONS" ? dims : {}) },
      { account: credit, side: "CREDIT", amountMinor, description: text, ...(credit === "SALES_CONSIDERATION_REDUCTIONS" ? dims : {}) },
    ],
  };
}

const mousaCommon = { ...MOUSA, forward: MOUSA_FORWARD, accountingDateMs: MOUSA_FORWARD.accountingDateMs };
const mousaDims = { financeCompanyId: MOUSA.financeCompanyId };

export const SCRUM1019_ITEMS: ReadonlyArray<Scrum1019Item> = [
  offset("A1", "اي ستار فل", "vehicle purchase", A1, 9_250_000),
  offset("A2", "سيف", "deposit received from", A2, 10_500_000),
  offset("A3", "رامي", "supplier payment to", A3, 9_350_000),
  offset("A4", "employee advance", "advance paid:", A4, 170_000),
  offset("A5", "employee advance", "advance paid:", A5, 120_000),
  offset("A6", "الاء", "deposit received from", A6, 2_100_000),
  offset("A7", "الاء", "custody cash issued to (part, 170 of 870):", A7, 170_000),
  offset("A8", "فرح", "deposit received from", A8, 50_000),
  plain("B1", "B", "رامي", { debit: "CASH_ON_HAND", credit: "THIRD_PARTY_FUNDS_HELD", amountMinor: 9_100_000, text: "Cash handed over by رامي to buy the car اي ستار ميد on his behalf (held for a third party)" }, { accountingDateMs: B1_DATE_MS }),
  plain("B2", "B", "رامي", { debit: "THIRD_PARTY_FUNDS_HELD", credit: "CASH_ON_HAND", amountMinor: 9_053_000, text: "Paid on behalf of رامي for the car اي ستار ميد (released from funds held for a third party)" }, { accountingDateMs: B2_DATE_MS, requires: "B1" }),
  plain("B3", "B", "مؤمن", { debit: "CASH_ON_HAND", credit: "LOANS_FROM_INDIVIDUALS", amountMinor: 1_900_000, text: "Cash borrowed from مؤمن" }, { accountingDateMs: B3_DATE_MS }),
  plain("B4", "B", "مؤمن", { debit: "CASH_ON_HAND", credit: "LOANS_FROM_INDIVIDUALS", amountMinor: 250_000, text: "Borrowed from مؤمن (cash book transfer, posted to cash)" }, { accountingDateMs: B4_DATE_MS }),
  plain("C1", "C", "موسى ابو ديه", { debit: "CASH_ON_HAND", credit: "SALES_CONSIDERATION_REDUCTIONS", amountMinor: 100_000, text: "100 received from the customer موسى ابو ديه, kept by the showroom (finance deal, forward JE-N8CS8JYFAW)" }, mousaCommon, mousaDims),
  plain("C2", "C", "موسى ابو ديه", { debit: "SALES_CONSIDERATION_REDUCTIONS", credit: "CASH_ON_HAND", amountMinor: 200_000, text: "A further 200 paid to the finance company on موسى ابو ديه's deal (forward JE-N8CS8JYFAW)" }, mousaCommon, mousaDims),
];
