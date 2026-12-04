import { SCRUM1083_PAID_AT } from "./scrum1083Targets";

/**
 * SCRUM-1083 (ONE-TIME, removable): the pinned production facts the November 2026 close door checks and writes. Every id and
 * amount is copied exactly from the read of production recorded for the ticket (docs/adr/2026-12-02-scrum1083-november-2026-close.md);
 * nothing here is derived at run time. Money is in minor units (JOD, scale 3). The tests replace the whole object with a fixture's
 * (vi.mock of `SCRUM1083_DOOR`, ids remapped), exactly as the SCRUM-1019 tests re-point their registry; the constants are never edited.
 */
export interface PinnedAccount { id: string; code: string; systemKey?: string }
export interface PinnedSale { saleId: string; minor: number }
export interface PinnedLine { lineId: string; minor: number }
export interface PinnedRecovery { advanceId: string; minor: number }
export interface PinnedPayslip {
  userId: string;
  salaryMinor: number;
  /** Sale-level commission rows the payslip settles, and the extra deal commission lines it settles. */
  sales: ReadonlyArray<PinnedSale>;
  lines: ReadonlyArray<PinnedLine>;
  commissionMinor: number;
  /** Existing advances recovered on the payslip, by id (never oldest-first). The new advance of E2 is added for its owner. */
  recoveries: ReadonlyArray<PinnedRecovery>;
  recoveredMinor: number;
  netMinor: number;
  /** The user is disabled in production (Mohammad Khleif): the engine's sweep would skip him, the door includes him explicitly. */
  disabled: boolean;
}
export interface PinnedAdvance { advanceId: string; userId: string; amountMinor: number; method?: "CASH" | "BANK_TRANSFER" }
export interface PinnedBalance { code: string; minor: number }

export interface DoorTargets {
  /** The one actor: an OWNER who is himself paid on the run, so only an owner may pay it (payRun R1). */
  ownerId: string;
  periods: { novId: string; decId: string; priorId: string };
  accounts: ReadonlyArray<PinnedAccount>;
  bankIds: ReadonlyArray<string>;
  payroll: {
    periodYear: number;
    periodMonth: number;
    cancelledRunIds: ReadonlyArray<string>;
    payslips: ReadonlyArray<PinnedPayslip>;
    grossMinor: number;
    netMinor: number;
    advanceRecoveredMinor: number;
  };
  /** E1: the deal-20 sale whose 1.000 commission the owner waived (no cash). It is stamped paid at PAID_AT. */
  waivedSale: { saleId: string; salespersonId: string; minor: number };
  /** E2: the advance Barbari was given in November and never entered. */
  newAdvance: { userId: string; amountMinor: number };
  /** E7: the DIRECT repayment recorded outside payroll. */
  directRecovery: { advanceId: string; userId: string; minor: number };
  /** Advances the door must not touch (the 470 prepaid-reclassified amer row, Khleif's 20, Abdulkareem's bank 50). */
  untouchedAdvances: ReadonlyArray<PinnedAdvance>;
  /** Every advance of the organisation: exactly this set exists before the door runs. */
  allAdvanceIds: ReadonlyArray<string>;
  /** `closingMinor` is the opening base plus the registered movements (E8 distributions, E10 draws): the exact balance after the door. */
  partners: ReadonlyArray<{ partnerId: string; openingMinor: number; closingMinor: number }>;
  /** System keys the door posts to by key (E11/E13 General Expense, E12 Miscellaneous Income) and the chart code each must carry here. */
  systemKeyCodes: ReadonlyArray<{ systemKey: string; code: string }>;
  payable: { payableId: string; amountDue: number; amountPaid: number };
  expenses: { duplicateId: string; duplicateReversedAt: number; reversalJournalNumber: string };
  /** Balances at 30/11 before the door (debit minus credit), for the accounts the production read gives to the fil. */
  baseline: { balances: ReadonlyArray<PinnedBalance>; novemberPnlMinor: number };
  /** Balances after the door at 30/11 and 1/12 (debit minus credit), the owner-approved figures. */
  closing: {
    at30: ReadonlyArray<PinnedBalance>;
    at01: ReadonlyArray<PinnedBalance>;
    profitMinor: number;
    cashAndBanksMinor: number;
  };
  /** End of 1/12 (period 3): the second balance-sheet date. */
  firstOfDecemberEnd: number;
}

const U = {
  baker: "kd7gf0t6f9ndyhyha12w6myvfh8g9v0e",
  amer: "kd7t0hfk6pnc3e3mcn0asbkwb18hskny",
  majali: "kd7zsfs5s9ccysz0dscnp2kyfh8g8zce",
  barbari: "kd7vd246fppqdyaxngmv04dyw18gabma",
  khleif: "kd7ne7a3wkvwvjyf3g583h43ks8g9h5a",
  abdulkareem: "kd7v4m3cethfff28gkt49rccq58g98nt",
  thaer: "kd7q8bkdn8xt4hf95ntf7j87b18gbg2a",
  alaa: "kd7v7mjyvvegxvxbz8ahtw72198g83f9",
} as const;

const payslip = (p: Omit<PinnedPayslip, "commissionMinor" | "recoveredMinor" | "netMinor">): PinnedPayslip => {
  const commissionMinor = p.sales.reduce((s, r) => s + r.minor, 0) + p.lines.reduce((s, r) => s + r.minor, 0);
  const recoveredMinor = p.recoveries.reduce((s, r) => s + r.minor, 0);
  return { ...p, commissionMinor, recoveredMinor, netMinor: p.salaryMinor + commissionMinor - recoveredMinor };
};

/** Barbari's recovery includes the new 150.000 advance of E2 (added by the door, it has no id yet): 36 + 14 + 150 = 200. */
export const NEW_ADVANCE_MINOR = 150_000;

const PAYSLIPS: ReadonlyArray<PinnedPayslip> = [
  payslip({
    userId: U.baker, salaryMinor: 250_000, disabled: false,
    sales: [
      { saleId: "h57s4tt6cwjrj8fj2q8pks83nx8jzafr", minor: 85_000 },
      { saleId: "h57r45w6mgby7zm8q0ymxengh98jdjcj", minor: 85_000 },
      { saleId: "h57ykeydaxtc73t8hq4a5mp0h98jyg9b", minor: 85_000 },
    ],
    lines: [
      { lineId: "s57s3w2by0t6vvetg6y404jby98jk0n9", minor: 85_000 },
      { lineId: "s57qd4wnyxmq3rte1v598zxkjn8k6vxv", minor: 75_000 },
    ],
    recoveries: [],
  }),
  payslip({
    userId: U.amer, salaryMinor: 300_000, disabled: false, sales: [], lines: [],
    recoveries: [
      { advanceId: "ps74k3dvmwatz23tbm4kf9tngd8j74qk", minor: 20_000 },
      { advanceId: "ps7a3xfrmbsm9jy9chy7za301s8j9tdm", minor: 120_000 },
      { advanceId: "ps73fpj3xchqsz89sjebkjzvq98jg0p9", minor: 20_000 },
      { advanceId: "ps74mkczsp4e1a790mbrfsravn8jzwfz", minor: 10_000 },
      { advanceId: "ps74hen40fzpgm8a04dvsxzqs18k70br", minor: 15_000 },
      { advanceId: "ps7c6550340c6sgw5n5hef03m18k7jx0", minor: 40_000 },
    ],
  }),
  payslip({
    userId: U.majali, salaryMinor: 200_000, disabled: false, sales: [],
    lines: [
      { lineId: "s57nqjsz1qpxkvjje0szhb72ys8jc9qh", minor: 25_000 },
      { lineId: "s57zm55bxd95fs406df0zmvjm18jkj49", minor: 25_000 },
      { lineId: "s57wkr7jbbhem6e9d0gwntbs358jt1zy", minor: 25_000 },
      { lineId: "s57mwev5wderp6tv7wbt6w3a458jzeyg", minor: 25_000 },
      { lineId: "s57rhq915r6ynfnkdwwyzjrwbh8jz3j6", minor: 25_000 },
    ],
    recoveries: [],
  }),
  payslip({
    userId: U.barbari, salaryMinor: 200_000, disabled: false,
    sales: [
      { saleId: "h57yedk2y595st1wd90m7at0e98jvrsh", minor: 75_000 },
      { saleId: "h57hxf2gk7vqgx64yrytetpk2d8jzv5z", minor: 150_000 },
    ],
    lines: [],
    recoveries: [
      { advanceId: "ps74pbzrbdqbamkdr32vt0hb8h8jvs5m", minor: 36_000 },
      { advanceId: "ps71dwq054g9tqcaazpwqfc4mh8jyb8b", minor: 14_000 },
      // The new 150.000 advance of E2 is the third recovery; its id is created by the door.
    ],
  }),
  payslip({
    userId: U.khleif, salaryMinor: 200_000, disabled: true,
    sales: [{ saleId: "h57kp1jsjxwg6cqdpgt12ca1198k77f8", minor: 100_000 }], lines: [],
    recoveries: [{ advanceId: "ps76tbj7sa7z0zv2c2pvf1j9ax8j8vwy", minor: 50_000 }],
  }),
  payslip({ userId: U.abdulkareem, salaryMinor: 300_000, disabled: false, sales: [], lines: [], recoveries: [] }),
  payslip({ userId: U.thaer, salaryMinor: 300_000, disabled: false, sales: [], lines: [], recoveries: [] }),
];

const barbariIndex = PAYSLIPS.findIndex((p) => p.userId === U.barbari);
// Barbari's recovered and net figures include the new advance (200.000 recovered, 225.000 net).
const PAYSLIPS_WITH_NEW_ADVANCE: ReadonlyArray<PinnedPayslip> = PAYSLIPS.map((p, i) => i === barbariIndex
  ? { ...p, recoveredMinor: p.recoveredMinor + NEW_ADVANCE_MINOR, netMinor: p.netMinor - NEW_ADVANCE_MINOR }
  : p);

export const SCRUM1083_DOOR_PRODUCTION: DoorTargets = {
  ownerId: U.abdulkareem,
  periods: { novId: "jh72q6y9b56kqmydperaqkrde98hke1g", decId: "jh74hftg8fte7sdsw5rqv2vj2s8k8p2p", priorId: "jh7d6bk2pc0epbbkt49rnydb5x8ga6pq" },
  accounts: [
    { id: "m17bms71h60c3hg6wf9mpsv08x8hszrz", code: "1100", systemKey: "CASH_ON_HAND" },
    { id: "m17963ctf3dw8jt20bqt46jtf98hsejg", code: "1110", systemKey: "BANK_ACCOUNT" },
    { id: "m17b6bgp73te9ka7zkk26rancx8hs621", code: "1230", systemKey: "EMPLOYEE_ADVANCES" },
    { id: "m17a90q4str427be82ecpy1cy98hsv77", code: "1900", systemKey: "OPENING_SUSPENSE" },
    { id: "m17fwda5q6hkr5jp2bfarh3kp58hspt9", code: "2300", systemKey: "COMMISSION_PAYABLE" },
    { id: "m17egh926kar1vtc5b1rz47hds8hspcj", code: "2310", systemKey: "SALARIES_PAYABLE" },
    { id: "m17f7qxg3f6am9r55s95aac5058ht7we", code: "2500" },
    { id: "m176nwzn8gcv528kggx0vcg5jn8hrvrb", code: "3100", systemKey: "RETAINED_EARNINGS" },
    { id: "m17b7k38f6pnbchzj4gew80fcn8hsr8t", code: "3200", systemKey: "PARTNER_CAPITAL" },
    { id: "m17akanyedctjwc9qkkqj48jrs8hsr4d", code: "3300", systemKey: "PARTNER_DRAWINGS" },
    { id: "m177btzwekjkrqj0rhkqvkvjm58hrx5y", code: "6100", systemKey: "COMMISSION_EXPENSE" },
    { id: "m17bxw3ew7rr0stk1vyx5a2q7d8hs6q6", code: "6820", systemKey: "SALARIES_EXPENSE" },
  ],
  bankIds: ["k174g9dt3d8ewmtc3j7kfgp6js8j8ykn", "k170pn3n8jh3kq6p461pbpp9918j1w3r", "k179v2zfgw3rzk4btwzcmn7c598j0aye"],
  payroll: {
    periodYear: 2026,
    periodMonth: 11,
    cancelledRunIds: ["z571g7tjrk1cw81nqdrr1ngvpn8jjhfk", "z571vtp9xw5ajfa6jw3n316rvx8k7tgz", "z5766zcceq4yv4ss7g18jvzeh98k7q50"],
    payslips: PAYSLIPS_WITH_NEW_ADVANCE,
    grossMinor: 2_615_000,
    netMinor: 2_140_000,
    advanceRecoveredMinor: 475_000,
  },
  waivedSale: { saleId: "h57pg9h0y7hc2mfewfkvdjp0y98jkkt3", salespersonId: U.abdulkareem, minor: 1_000 },
  newAdvance: { userId: U.barbari, amountMinor: NEW_ADVANCE_MINOR },
  directRecovery: { advanceId: "ps7d6r134xz95hpgaw3w294dcx8jzqj6", userId: U.alaa, minor: 100_000 },
  untouchedAdvances: [
    { advanceId: "ps7697kxsz9z2ttkxbe31zxeas8k0kh8", userId: U.amer, amountMinor: 470_000 },
    { advanceId: "ps754433ej9353pe9k6pvz2wmx8k6spf", userId: U.khleif, amountMinor: 20_000, method: "CASH" },
    { advanceId: "ps755jfz9e96e53wmgq2tn10tn8k5ffj", userId: U.abdulkareem, amountMinor: 50_000, method: "BANK_TRANSFER" },
  ],
  allAdvanceIds: [
    "ps74k3dvmwatz23tbm4kf9tngd8j74qk", "ps72cx2meek8j8s5z1a5634ct98j8pmh", "ps7a3xfrmbsm9jy9chy7za301s8j9tdm", "ps76tbj7sa7z0zv2c2pvf1j9ax8j8vwy",
    "ps73fpj3xchqsz89sjebkjzvq98jg0p9", "ps74pbzrbdqbamkdr32vt0hb8h8jvs5m", "ps79ffypatqavyh5qbaas9cgrs8jzdcn", "ps71dwq054g9tqcaazpwqfc4mh8jyb8b",
    "ps74mkczsp4e1a790mbrfsravn8jzwfz", "ps7d6r134xz95hpgaw3w294dcx8jzqj6", "ps7adk85tx33n96hkxbk6m8sz58jyn2n", "ps7697kxsz9z2ttkxbe31zxeas8k0kh8",
    "ps76z5tqv3f2rfc479g8m7r18x8k0461", "ps755jfz9e96e53wmgq2tn10tn8k5ffj", "ps74hen40fzpgm8a04dvsxzqs18k70br", "ps7c6550340c6sgw5n5hef03m18k7jx0",
    "ps754433ej9353pe9k6pvz2wmx8k6spf",
  ],
  partners: [
    // Haymon: + 87.334 distribution (his other 1,500.000 goes to his dues, E9). Thaer and Alaa: + 1,587.333 distribution - 1,500.000 draw.
    { partnerId: "yd7bpxakcq7t0tg7ggpxb3asvh8hsfj1", openingMinor: 27_220_900, closingMinor: 27_308_234 },
    { partnerId: "yd7cbbpy5jpa684r4603egc02d8hsqpx", openingMinor: 27_220_900, closingMinor: 27_308_233 },
    { partnerId: "yd76w47b1m1d8hm0v770y66rb58hsfvc", openingMinor: 27_220_900, closingMinor: 27_308_233 },
  ],
  systemKeyCodes: [{ systemKey: "GENERAL_EXPENSE", code: "6300" }, { systemKey: "MISCELLANEOUS_INCOME", code: "4400" }],
  payable: { payableId: "mh7mznxq8p5apj72n9q2d9pm6x8j1n4h", amountDue: 18986.35, amountPaid: 0 },
  expenses: { duplicateId: "q57f7c6tj5ccq8n8c0b44cpqzn8jvfjg", duplicateReversedAt: 1796166043640, reversalJournalNumber: "JE-41GN8K8933" },
  baseline: {
    balances: [
      { code: "1100", minor: 955_600 }, { code: "1110", minor: 14_686_400 }, { code: "1230", minor: 965_000 },
      { code: "1900", minor: -6_852_400 }, { code: "2300", minor: -866_000 }, { code: "2310", minor: 0 },
      { code: "2500", minor: -18_986_350 }, { code: "3100", minor: 0 }, { code: "3200", minor: -81_662_700 },
      { code: "3300", minor: 0 }, { code: "4400", minor: 0 }, { code: "6100", minor: 866_000 }, { code: "6300", minor: 3_202_081 }, { code: "6820", minor: 0 },
    ],
    novemberPnlMinor: -4_410_303,
  },
  closing: {
    at30: [
      { code: "1100", minor: -4_322_926 }, { code: "1110", minor: 14_686_400 }, { code: "1230", minor: 540_000 },
      { code: "1900", minor: -6_852_400 }, { code: "1910", minor: 1_649_223 }, { code: "2300", minor: 0 }, { code: "2310", minor: 0 },
      { code: "2500", minor: -20_486_350 }, { code: "3100", minor: 5_302_000 }, { code: "3200", minor: -84_924_700 },
      // 4400: E12 credit 2,035.697 (nothing before). 6100: 866.000 less the waived 1.000 (E1). 6300: 3,202.081 (production journal lines to 30/11, re-read 2026-12-04) less the duplicate 65.000 (E11).
      { code: "3300", minor: 3_000_000 }, { code: "4400", minor: -2_035_697 }, { code: "6100", minor: 865_000 }, { code: "6300", minor: 3_137_081 },
      { code: "6820", minor: 1_750_000 },
    ],
    at01: [{ code: "1100", minor: 10_018_074 }, { code: "1110", minor: 345_400 }],
    profitMinor: 4_762_000,
    cashAndBanksMinor: 10_363_474,
  },
  firstOfDecemberEnd: 1796169599999,
};

/** What the door reads. The tests replace this export through a live getter; the production value is the one above. */
export const SCRUM1083_DOOR: DoorTargets = SCRUM1083_DOOR_PRODUCTION;

/** The date every row and entry of the door carries. */
export const DOOR_PAID_AT = SCRUM1083_PAID_AT;
