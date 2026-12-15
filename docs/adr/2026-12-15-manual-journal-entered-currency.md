# Manual journal form: the amounts keep the currency they were entered in (SCRUM-1146)

Status: accepted for review. Surface: `components/accounting/ManualJournalCreateDialog.tsx`. Backend: SCRUM-1142.

## Invariant

The currency recorded for the amounts a user types is exactly the currency the form showed beside them. The label
("Journal currency"), the totals and the drift guard read one pure function, `displayedJournalCurrency(resolution)`; nothing
else decides what is shown.

## Why

The form scales typed text into integer minor units with the journal currency's scale (JOD 3 digits, USD 2). The journal
currency can change under an open form: the user picks another account or bank, another finance user changes an account's
currency restriction, or the organization currency changes. Re-reading the same text in the new scale changes the amount
(12.50 is 12500 in JOD and 1250 in USD) and the server accepts it, because the server resolves the same new currency. Three
review rounds found paths where the recorded currency and the displayed one came from different conditions.

## Decision

1. `displayedJournalCurrency` returns the resolved currency, or `null` when resolution fails (a mix, an unsupported currency,
   an unknown organization currency). The label then shows "—" with the existing error. The form never shows a currency the
   journal will not be saved in (it used to show the organization currency beside a mixed-currency error).
2. The drift hook records the displayed currency the moment amounts exist and it is not `null`, and forgets it when every
   amount is cleared or the dialog closes.
3. Any later change of the displayed currency, including a return from `null` to a different one, blocks Submit and shows a
   notice naming both currencies. The user confirms the amounts in the new currency (which re-records it) or clears them.
   While nothing is displayed Submit is blocked by the failed resolution.
4. Accepted case: amounts typed while nothing was displayed record the first currency shown afterwards. The user never saw a
   different currency beside those amounts, and the currency that is then shown and sent is the same one.

5. Drift is a closed state. Amounts can only be edited while the displayed currency equals the recorded one (or none is
   recorded). While the notice is open every amount input and the add/remove line buttons are locked; the account and bank
   pickers stay usable. The ways out are: confirm (records the displayed currency), the notice's "Clear the amounts" action,
   or the displayed currency returning to the recorded one (safe: no amount could change in between). Without this, amounts
   typed during the drift could be sent in the old currency after switching back (review round 4). "Different" includes no
   displayed currency at all (a mix, an unsupported currency): with a currency recorded, the inputs stay locked and the
   notice says the currency cannot be determined right now, offering only "Clear the amounts" (nothing to confirm). Leaving
   that state: the display returns to the recorded currency (unlocks, amounts untouched), becomes a different currency (the
   normal notice with Confirm and Clear), or the amounts are cleared (review round 5).

## Not covered

The server stays the authority (`expectedCurrency`, SCRUM-1142). This is a client guard against silent re-denomination, not a
financial certification. The English-only mixed-currency refusal and the reused scenario id are tracked in SCRUM-1146.
