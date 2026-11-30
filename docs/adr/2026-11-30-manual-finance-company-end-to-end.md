# A financed deal with the finance company "Other" works end to end

The dealer finances customers through a company that is not configured ("Other", quote mode `MANUAL_FINANCE_COMPANY`, no `companyId`, no rule snapshot) almost daily. Until now such a deal stopped at the approval letter: the letter writer `financingEconomics.recordManualFinanceApproval` was contained as RT11 door 5, the quotation threw, the stage rail never left the appraisal stage and nothing offered the handover. [SCRUM-1067](https://autoflowdealer.atlassian.net/browse/SCRUM-1067). Risk: HIGH (money and permissions).

## Owner ruling and rules

Owner, 2026-11-30 (SCRUM-1067 comment 26402): the manual company must work "fully ... as if we are selecting any other financing company". The same day (comments 26404, 26405, 26410, 26411, 26412) the owner confirmed these rules:

1. The financier's figures come from the approval letter: the approved amount G, the financier's name, and what the dealer sends S (what the customer and the dealership pay the financier's side, the deposit held plus the contribution).
2. The letter is entered before the vehicle is handed over.
3. A gap between the sale price and what the financier funds is paid by the customer or the dealership, never by the financier (OR-12).
4. The name is typed at the letter step and offered from the names already used in the organisation.
5. The amount received from the financier must equal the frozen receivable.
6. Existing manual deals (D-000025 in production) stay on the manual model. No migration, no production write.
7. Only RT11 door 5 opens. The other RT11 doors stay contained.
8. A financier's approved amount above the sale price happens. The dealership keeps the difference (owner 2026-11-30, comment 26412).

This reopens door 5 under the owner ruling of 2026-11-30 (comments 26402 and 26405), replacing SCRUM-760#c23862 for this door only.

## Invariant

For a manual-finance deal the approval letter is the single source of every financier figure. Nothing is fabricated or defaulted to 0. The receivable, the sale posting and the receipt name the same payer and the same amount. Every gate a configured deal passes has a manual equivalent or a stated absence. The letter is entered by an authorised session user who is not the deal's salesperson. A manual deal never has a submitted quotation.

## Decisions

### 1. The quotation is not applicable to a manual deal (finding F2)

Option 1(a), allowing a quotation on a manual deal, was rejected: a quotation defines `submittedQuotationMinor` while the recompute never sets the funded portion of a manual deal, so handover and finalize would refuse forever, and at least seven other readers (settlement routing among them) would disagree with the letter. Option 1(b) is taken. `recordSubmittedQuotation` and `createFromQuote` with a confirmed calculated quotation refuse a manual application with the coded error `MANUAL_FINANCE_QUOTATION_NOT_APPLICABLE` (EN/AR) before any read of rules. `recordSubmittedQuotation` writes nothing; in `createFromQuote` the refusal rolls back the application the same transaction had inserted. `suggestQuotationForApplication` answers `{ available: false, reason: "MANUAL_FINANCE_NO_QUOTATION" }` with a stable reason; before this change it already answered unavailable, with the rules error's reason. A test walks the whole life of a manual deal and asserts `submittedQuotationMinor` is never set.

### 2. The manual stage rail (finding F1)

For a manual deal the appraisal stage is complete once the letter unit is intact (the letter present, G equal to the letter's amount, basis `MANUAL`, and a derived gap; the check does not read the gap method). Before the letter the approved-purchase stage shows the blocker `NoApprovalLetter` ("The finance company's approval letter is not entered yet") and the handover is not shown ready. A deal that has already been handed over or finalized without a letter (a legacy deal) keeps the old rail. Configured deals are unchanged and a control test pins that, including a configured company's `MANUAL`-basis approval without a funded portion. A new appraisal on a manual deal keeps today's behaviour: it clears the letter and every gap field, and the rail returns to waiting for the letter.

### 3. Who may enter the letter and who may read names

Entering the letter needs the permission `APPROVE_FINANCE_APPLICATION` and the user must not be the deal's salesperson. The actor always comes from the session. Consequence: when the only user holding the permission is the salesperson who opened the deal, the letter cannot be entered and the deal waits; another approver must act. This is deliberate separation of duties (finding F9) and is stated here, not worked around.

The name-suggestion query `manualFinancierNames.suggestManualFinancierNames` (its own module, since `financingEconomics.ts` may only shrink) needs the same permission, is scoped to the organisation by the session and is bounded (300 rows scanned through an index, de-duplicated by name key).

### 4. The letter is accepted only when the application is APPROVED (finding F9)

The writer refuses any other status with the coded error `MANUAL_FINANCE_LETTER_NOT_APPROVED`. CLOSED and CANCELLED keep their existing "closed" refusal. Accepting a letter at PENDING_DOCS or REJECTED would put a financier amount on a deal the financier has not approved.

### 5. The financier name key (finding F3)

The name is the payer identity on the receivable, so two spellings of one financier would split its receivable. The writer stores `financierNameKey` beside the display name. The key is NFKC, lower-cased (`String.prototype.toLowerCase`, not Unicode case folding: "Straße" and "STRASSE" stay different), with Arabic alef and hamza variants, teh marbuta and alef maksura unified, harakat and tatweel removed, and punctuation and whitespace collapsed. A name whose key is empty (only symbols, such as "--" or an emoji) is refused with the blank-name message, because every such name would otherwise be one payer. On entry the display name snaps to an existing display name of the organisation with the same key (the first row that is not this application). A key equal to a configured finance company's name key is refused with `MANUAL_FINANCIER_IS_CONFIGURED_COMPANY`, which tells the user to pick that company. That check applies to a name the letter does not already hold: a company configured after the letter was entered does not block an S correction or an identical retry on that letter. Posted rows are never rewritten. The schema field is optional so existing rows are valid; letters entered before the key existed carry none and are not offered as suggestions until their letter is next re-entered with a changed figure or name before handover. The index is `by_org_manual_financier_key`.

A separate financiers table, with its own identity and a collision policy against the finance companies table, is a follow-up. It is deferred, not decided.

### 6. Changing S after handover (finding F4)

After handover only S may be corrected (G and the name stay frozen). Before this change that path skipped the forward-live guard the configured writers call. It now calls `refuseWhileForwardLive` (through `assertLetterChangeAllowed` in `convex/utils/manualFinanceLetter.ts`), so S cannot change while the payment to the finance company is on the books; it can once the payment is taken back. The same guard runs before a changed letter replaces an earlier one. After finalize nothing changes. Correcting a mistyped name or G after handover is possible only by cancelling the deal and starting again.

### 7. An approved amount above the sale price (finding F8)

The first design refused G above the sale price. The owner ruled the opposite: the dealership keeps the difference. Before keeping that rule it was pinned by tests on a full manual lifecycle (sale price 12,500,000 minor, G 13,000,000, plan v3). The existing posting plan is coherent for it, so no refusal and no new posting rule:

- The gap is 0 and never negative. The gap resolution is NOT_REQUIRED.
- SALE_COMPLETED: ACCOUNTS_RECEIVABLE_FINANCE_COMPANIES +13,000,000 (the receivable equals the frozen G), SALES_REVENUE -13,000,000, COST_OF_VEHICLES_SOLD +9,000,000, VEHICLE_INVENTORY -9,000,000. Nothing is posted to customer receivables. The journal balances. Nothing is owed back to the customer or the financier.
- The excess of 500,000 is therefore recognised as sale revenue of that deal.
- With S above 0 the journal also balances and the receipt equals G.
- The commission base (`approvedMinor`) and the financed net revenue consideration are both 13,000,000.
- Known inconsistency, reported and not changed here: the stored `salePrice` on the application stays the quote's price (12,500 in major units) while the revenue recognised is 13,000. A reader that shows the stored sale price will differ from the revenue by the excess. A screen or report that must show both needs a follow-up decision.

The approval-excess leg for configured deals (`APPROVAL_EXCESS_NOT_POSTABLE`) is a different mechanism and is untouched.

### 8. RT11 door 5 opens, and the paperwork says so

`MANUAL_FINANCE_APPROVAL_PILOT_DISABLED` is removed from the containment list (nine doors remain), the door assertion is removed from the writer, and every place that named it is updated in the same change: the pilot capability manifest and its test, the door inventory (JSON and markdown, counts now EXCLUDED_GUARDED 31, ENABLED_CERTIFIED 63, ENABLED_UNCERTIFIED 1, UNCLASSIFIED 178, NON_FINANCIAL 175), the inventory test, the error table and its EN/AR text, the containment test, the oracle row and the scenario records (the refusal record is retired with this ruling and replaced by behaviour records).

The economic-command classification and the tenant-write guard counts already covered `recordManualFinanceApproval` (SCRUM-27) and needed no change.

The inventory gains a class, ENABLED_UNCERTIFIED, for a door opened by an owner ruling with behaviour tests but not certified. The door is in that class, not ENABLED_CERTIFIED.

## Where the code lives

The new rules sit in modules of their own because the files they touch may not grow: `convex/utils/manualFinanceLetter.ts` (quotation refusal, APPROVED-only check, payer name resolution, name list), `convex/utils/manualFinanceRefusals.ts` (the three coded refusals), `convex/utils/financierNameKey.ts`, `convex/manualFinancierNames.ts` (the suggestion query) and `convex/utils/dealStageFacts.ts` (the stage facts type moved out of `financingEconomics`). The tests are `convex/manualFinanceLetter.test.ts` (SCRUM-1067) and `convex/manualFinanceSettlement.test.ts` (SCRUM-27), sharing `test-utils/manualFinanceHarness.ts`. The change also renews the protected source pin of `convex/domains/deal/cockpitWorkflow.ts` and the `AppErrorCode` authorization-module pin.

## Not proven

- No real backend ran. Every figure above comes from convex-test.
- The oracle row 'Owned or sourced, named manual finance company' is not executed in the trusted rehearsal. The door is therefore not certified. The oracle says so.
- No production data was read. D-000025's stored row was not inspected, so "D-000025 continues" rests on the code keeping the manual model and legacy deals keeping the old rail, not on its data.
- Reports grouped by finance company were not reviewed against manual names.
- Appraisal on a manual deal clearing the letter is kept, not redesigned.

## Left for the screen PR

- The letter form in the cockpit, with the suggested names.
- The disbursement action and its currency check driven by the server's financier-leg answer, not by `companyId`.
- Showing "not stated" instead of a fabricated zero rate or commission on a manual deal.
- The stored sale price versus recognised revenue display when G is above the price.

To roll back, revert this change. Rows written meanwhile keep their optional `financierNameKey`, which older code ignores.
