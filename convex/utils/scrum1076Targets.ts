// SCRUM-1076 — the dated batch for cancelled deal 6: its pinned facts and the policy that dates the correction. No logic here.
import type { CorrectionTarget } from "./scrum987Targets";

/** The facts a dated target pins on top of the SCRUM-987 ones (M7). */
export interface DatedPins {
  dealNumber: number;
  /** `custodyPosted.version` of the fee. */
  feeVersion: number;
  feeEventId: string;
  issueEventId: string;
  feeJournalNumber: string;
  issueJournalNumber: string;
}

/** How a dated batch is posted: the pinned accounting date, period, actor, and the months the run may happen in (M5, M6). */
export interface DatedPolicy {
  confirm: string;
  accountingDateMs: number;
  /** The date both originals were posted at; a reversal dated before it is refused. */
  originalAccountingDateMs: number;
  period: { fiscalYear: number; periodNumber: number; startMs: number; endMs: number };
  /** UTC months ("2026-12") the run may happen in; any other month fails closed. */
  allowedUtcMonths: ReadonlyArray<string>;
  /** The only user who may be the actor of this batch. */
  ownerUserId: string;
  currency: string;
}

export const SCRUM1076_CONFIRM = "SCRUM-1076";
export const SCRUM1076_REASON = "SCRUM-1076 owner ruling 2026-12-01 (accounting date 2026-11-30)";

export const SCRUM1076_POLICY: DatedPolicy = {
  confirm: SCRUM1076_CONFIRM,
  accountingDateMs: Date.UTC(2026, 10, 30),
  originalAccountingDateMs: 1_795_046_400_000, // 2026-11-19 00:00 UTC
  period: { fiscalYear: 2026, periodNumber: 11, startMs: 1_793_491_200_000, endMs: 1_796_083_199_999 },
  allowedUtcMonths: ["2026-11", "2026-12"],
  ownerUserId: "kd7v4m3cethfff28gkt49rccq58g98nt",
  currency: "JOD",
};

/** Production ids and amounts read from the 2026-12-01 export (read-only). */
export const SCRUM1076_TARGETS: ReadonlyArray<CorrectionTarget> = [
  {
    label: "D-000006",
    applicationId: "qs7f92tjcf14vgvn4ed7yz97c58j6f6h",
    feeId: "rh720jw6vdfr9628ype6cadm118jvyst",
    custodyId: "r97cajd533772vtgna8m6nhj2x8jtx5k",
    entryId: "rd7ffpajp2tjj54q41stff7q618jt1y3",
    amountMinor: 468_500,
    finalized: false,
    pins: {
      dealNumber: 6,
      feeVersion: 1,
      feeEventId: "jd74j4gg0e64x5n3p37fepsb7h8jt5wc",
      issueEventId: "jd71ybm4bp2nh06547a5asggsn8jtf2e",
      feeJournalNumber: "JE-P8KD8JVC9C",
      issueJournalNumber: "JE-DPVS8JTXXP",
    },
  },
];
