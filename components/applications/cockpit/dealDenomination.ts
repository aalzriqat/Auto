/**
 * Whether the deal's amounts have NO honest spelling on this screen: the payload carries the server's denomination
 * projection, it is null, and economics are (or may be) on the record. The money presentation withholds every
 * figure then, and the screen draws nothing that would need one (the set-off strip among them, SCRUM-1122).
 *
 * Only a payload that CARRIES the projection can be judged by it. The cash variant comes from `sales.dealCockpit`,
 * which projects no denomination at all: reading its absence as "unusable" would hide the figures on every live
 * cash sale, a far worse fault than the one this guards.
 *
 * "Economics on the record" is NOT `Boolean(deal.money)`. That object is permission-shaped: `dealCockpit` builds it
 * for any caller holding `view:finance` and returns zeroed party rows for a deal where nothing has ever been
 * recorded. Using it put the red restatement panel on every freshly created financed deal for the OWNER. The stage
 * rail is the real signal, and the server derives `economicsRecorded` from the unredacted row, so it is equally
 * true for a caller whose money is withheld. An older backend can send the denomination without that flag: treat
 * it as possibly recorded, so an unrecognized currency stays withheld.
 */
export function isDenominationUnusable(deal: object | null | undefined): boolean {
  if (deal == null || !("denomination" in deal)) return false;
  const economicsRecorded = !("economicsRecorded" in deal) || deal.economicsRecorded === true;
  return deal.denomination === null && economicsRecorded;
}
