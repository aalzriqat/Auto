/**
 * Pilot switches: single code constants that turn a risky path OFF for the
 * narrowed pilot.
 *
 * LEAF MODULE: no imports at all. The Convex backend AND the web client import
 * this file, so one constant is the single source of truth for both (SCRUM-795
 * D6). Flipping a switch is a reviewed code change plus a deploy, never an env
 * var, org setting or database flag.
 */

/**
 * The manual-journal switch (SCRUM-760 c22474 / SCRUM-795 c22479) was removed by SCRUM-1057 part 3 under owner ruling
 * SCRUM-1057 c26401: manual journal is available as soon as it is released, with two different people.
 */
/** SCRUM-956 c25206: opening refunds use cash; bank reservations, payouts and returns stay closed. */
export const OPENING_REFUND_BANK_PILOT_DISABLED = true as const;
