# SCRUM-1068: settle the finance-company forward by set-off, not cash

Status: accepted (orchestrator, under the owner's standing grant), 2026-12-08. Revised the same day after the design attack (4 blockers B1–B4, 13 follow-ups), before any code.
Jira: SCRUM-1068 (owner rulings c26417 "Only some", c26420 "i cancelled it"; design c26428; fact refresh 2026-12-08 at main d5a9cec66)

## Context

Some finance companies pay the dealership only the approved financing amount, and the customer's first payment stays with the dealership (owner, 2026-11-30). Sale plan v3 assumes the gross model:
- the company owes the full purchase amount G (Dr 1210);
- the dealership owes the company the forward F (Cr 2220);
- F is settled by a cash payment through the forward door.

D-000024 was closed under plan v3 with G = 11,900.000 and F = 1,200.000 (first payment 2,100 less the 900 approval excess). The owner recorded the cash forward and then voided it, because no cash was ever sent. Production state on 2026-12-08 (read-only):
- the deal is CLOSED and handed over, with no disbursement;
- the finance receivable is OPEN at 11,900.000 with no allocation;
- the forward is DUE at 1,200.000;
- the registered expected payment is a BANK_TRANSFER, with no finance-company cheque.

The company will send 10,700.000. Today the receipt refuses 10,700 (it demands 11,900), and refuses any receipt while the forward is due. No door can express what happened.

## Invariant

On a financed deal, what the dealership owes the finance company onward (2220) and what the company owes the dealership (1210) may be settled against each other, without cash. The amount is exactly the forward due. Only one set-off can be live at a time. It is recorded, two-person and reversible. At every commit, four figures agree with each other and with the cash that really arrives:
- the ledger;
- the forward state;
- the finance receivable's outstanding amount;
- the receipt amount that the system projects and accepts.

The frozen sale snapshot (fingerprint, `financedSaleNetReceivableMinor`, the forward-due fields) is never rewritten.

## Decision

### D1. A set-off is a forward version with method `SET_OFF`

- **The version row.** A set-off is a version of the existing `financeCompanyForwards` row, with the new method literal `SET_OFF`. It does not add a separate kind field, because `method` is already required and every reader switches on it. Typecheck then forces each switch over the method to decide what `SET_OFF` means.
- **`paidAt`** is the approval instant.
- **Derived forward state.** The version is treated like a cash version: ON_BOOKS, SETTLED when the amount equals the due, and live for the cancel and finalize gates.
- **What it carries.** It carries no deposit slices and no cash or bank account.
- **Cockpit.** The cockpit projection carries the method, so the screen never offers "report returned" on a set-off.

### D2. Two people, request then approve

The precedent is `openingPrepaidReclassification.ts` and the manual journal doors.

- **Request.** `requestFinanceCompanyForwardSetOff` writes a PENDING row in a new table `financeCompanyForwardSetOffRequests`. The row holds the amount, a required reference to the company's settlement advice, and a reason.
- **One pending request per deal.** A second request while one is PENDING is refused.
- **Approve.** `approveFinanceCompanyForwardSetOff` posts. It is refused when the approver is the requester, and in an impersonation session. The approver re-sends the reviewed amount, and the server re-derives and compares it. A retry of an approved request replays its result.
- **Cancel.** `cancelFinanceCompanyForwardSetOffRequest` moves a PENDING request to CANCELLED. The requester or any holder of the door's permissions may cancel.
- **Permissions.** Request, approve and cancel all need CONFIRM_FINANCE_DISBURSEMENT + VIEW_FINANCE. These are the permissions for recording a forward.
- **No owner exemption.** No two-person door in the codebase has one, and the manual journal door's check is unbypassable.
- **VOID is one person, through the existing door.** This is recorded as a decision. VOID returns the deal to its pre-set-off state, where the company again owes G. That is the conservative state, and the same rule already applies to a cash forward. A VOID leaves an audit row naming the actor.

### D3. One transaction, proven posted

Approval writes three things in the same mutation, and refuses if any of them is not possible:
- the forward version row, as in D1;
- the event `FINANCE_COMPANY_FORWARD_SET_OFF`, Dr 2220 F / Cr 1210 F, with no cash line:
  - its key is `forwardPostKey(app, version)`;
  - its `occurredAt` is the approval instant, the same instant as the allocation's `createdAt`, so the as-of reconciliation never splits the two across periods;
  - both lines carry `financePayerDims` plus `customerId`, matching the sale and receipt lines (`postingRules.ts` ~2351);
- a non-cash canonical payment:
  - new method `FINANCE_SET_OFF`, status SETTLED;
  - its key is versioned: `finance_set_off_${applicationId}_v${version}`, so a later re-approval after a VOID creates a fresh payment instead of finding the VOIDED one (B3);
  - it is allocated F to the finance receivable.

**Proof of posting.** After posting, the mutation reads back that the event is POSTED, not queued, using the `isFinanceCashReceivedUndone` read-back pattern. If it is not posted, the approval throws and nothing commits. `postDomainEvent` queues silently when the chart is not initialized or an account is unmapped, so a call returning is not proof.

As a result, the receivable sub-ledger reconciliation (`accountingReports.ts` computeSubledgerReconciliation, 1210 GL against allocations) stays balanced at every commit.

### D4. Preconditions

Approval refuses with a named error unless all of these hold:
- the deal is CLOSED;
- the frozen plan is v3 and not the direct route;
- 0 < F < G. If F ≥ G, the receipt would be 0 and no disbursement could ever be recorded;
- no forward version is on the books or pending;
- no disbursement is recorded;
- the finance receivable is OPEN with no allocation;
- the accounting period is open at the approval instant;
- if the registered expected payment is a CHEQUE, its live cheque face equals G − F;
  - otherwise the later receipt would be refused for a face mismatch, and the expected payment could not be corrected while the set-off allocation is active;
  - the error tells the operator to correct the expected payment first;
- the request is not stale: its amount still equals the frozen forward due, and it is still PENDING.

### D5. The forward proof checks the event type by method

- A `SET_OFF` version's journal must be `FINANCE_COMPANY_FORWARD_SET_OFF`.
- Every other version's journal must be `FINANCE_COMPANY_FORWARD_PAID`.
- Anything else is NEEDS_REPAIR.
- `versionState` and the reversal hook both derive the event type from one helper, so they cannot disagree.

### D6. Receipt: the server projects what is due

**The projection (B4).** The server projects the receipt due:
- `financeReceiptDueMinor` = G − (the live set-off allocation, if any);
- the cockpit projection carries it;
- the confirm-disbursement dialog shows it and sends it, in place of `financedSaleNetReceivableMinor`.

The screen change ships in the screen PR, after the backend is deployed.

**`proveFinanceReceiptAuthority` / `confirmDisbursement`.**
- **With no set-off.** The receivable must be OPEN with no allocation, and the amount must equal G. This is unchanged.
- **With a set-off.** The receivable may be PARTIALLY_PAID only in the exact set-off shape:
  - every active allocation belongs to one payment, whose key is the live version's key (`finance_set_off_${applicationId}_v${liveVersion}`);
  - that payment is method FINANCE_SET_OFF and SETTLED;
  - its allocated amount equals the version amount, which equals the forward due.
- **What it accepts and posts.** It accepts, posts and allocates exactly G − F (10,700 for D-000024).
- **Afterwards.** The receivable's `originalAmountMinor` stays G, and its outstanding is 0.
- **Returned cheque.** A returned finance-company cheque reverses only the receipt payment's allocations (existing behaviour), so the set-off survives and the receivable is PARTIALLY_PAID in the set-off shape again. The replacement cheque cannot be registered directly: `correctExpectedPayment` refuses while any allocation is active, the set-off's included. The path through the real doors is:
  1. VOID the set-off;
  2. correct the expected payment;
  3. register the replacement at G − F;
  4. request and approve the set-off again, under a new version and a new payment;
  5. confirm the receipt of G − F.

  This is recorded as a decision (seat round 1, B2). It is rare, because it needs a cheque deal with a set-off, and every step is recoverable. Letting `correctExpectedPayment` accept the exact set-off shape is left as a follow-up. No money state is wrong on the detour.

### D7. Reversal lives inside `reverseForward`

`reverseForward` is the single helper for VOID, RETURNED and the unwind's forward step (B1).

- **Version's own event type.** It reverses using the version's event type (D5), through a kind-aware reversal hook. It never uses the hardcoded `FINANCE_COMPANY_FORWARD_PAID`.
- **RETURNED.** RETURNED on a `SET_OFF` version is refused inside `reverseForward` (`FORWARD_SET_OFF_NOT_RETURNABLE`), so no caller can bypass the refusal.
- **VOID on a set-off version**, in the same mutation:
  - refused while a receipt is confirmed, under the existing rule;
  - refused unless the journal reversal POSTS now, in the same mutation, proven by reading it back. A DEFERRED or queued reversal (no open period) is refused with `FORWARD_SET_OFF_REVERSAL_UNPROVEN`, and nothing changes. The precedent is `financeReturn.ts:224-235` (B2);
  - reverses the set-off allocation and marks the canonical payment VOIDED;
  - stamps `reversedAt` only after both reversals are proven.
- **Cancelling the closed deal** stays blocked while the set-off is live (existing FORWARD_BLOCKS_CANCEL), so the operator voids it first.
- **Version cap.** Each VOID and re-approval uses a version, and the existing cap applies (`MAX_FORWARD_VERSIONS = 10`). A test pins what happens at the cap.

### D8. The unwind refuses a set-off deal, in this change

- **The refusal.** `assertStartable` (`dealUnwind.ts` ~217) refuses a deal that has a live `SET_OFF` version, with `DEAL_UNWIND_SET_OFF_UNSUPPORTED`. `unwindStatus.canStart` uses the same function, so the screen agrees, and no ACTIVE unwind is ever created for such a deal.
- **Known dead end.** A set-off deal whose receipt was confirmed by bank transfer currently has no cancel or unwind path:
  - VOID is refused because the receipt is confirmed;
  - RETURNED is refused for a set-off;
  - cancellation routes to the unwind, which refuses.

  Refusing is recoverable; a wrong reversal is not. SCRUM-1118 teaches the unwind to VOID the set-off.

### D9. Purge, reset and registries

- **Test-record purge.** The purge (`utils/purgePaymentOwnership.ts`) claims a set-off payment by its key prefix `finance_set_off_${applicationId}_v`, the same way it claims the receipt payment by its external reference. Without that, a set-off payment would refuse the purge with no cleanup path.
- **New request table.** The table is registered everywhere a finance-application child table is:
  - `resetTables.ts`;
  - `orgResetNewTables.ts`;
  - `purgeImpactMap.ts`;
  - `orgResetReferences.ts`;
  - the deletion manifest in `adminOrgs.ts`.

### D10. Pilot, certification and the regression library

- **The three new doors** go into `docs/pilot/blocked-server-side-doors.inventory.json` with a certification test. They are enabled because the owner needs them for D-000024.
- **Existing doors whose behaviour changes.** Their inventory rows, certification rows and SCRUM-761 scenarios change in the same PR:
  - `applications.confirmDisbursement`;
  - `applications.correctExpectedPayment`;
  - `dealUnwind.startDealUnwind`;
  - `financeCompanyForward.reverseFinanceCompanyForward`;
  - `financeCompanyForward.reportFinanceCompanyForwardReturned`.
- **Scenario records.** New money scenario records are added for:
  - approve;
  - two-person refusal;
  - receipt G − F;
  - VOID then re-approve (versioned key);
  - VOID refused without an open period;
  - RETURNED refused;
  - unwind refused.

  Each is bound to a SCRUM-486 matrix row.

### D11. Wording (screen PR)

- `CANCEL_REFUSAL_ON_BOOKS` tells the operator to void a set-off, not to "report the payment as returned".
- The cockpit's "paid to the finance company" figure and the deal summary's `financierReceived` state the set-off truthfully, in EN and AR.

### D12. Out of scope

- The per-company rule `fundsNetOfFirstPayment` and a plan version that opens future deals net. That is SCRUM-1119. Until it lands, this door is how a net-funding company's deal is settled.
- The unwind of a set-off deal (D8 follow-up).

### D13. Pending request read

- **The field.** `applications.dealCockpit` carries `pendingForwardSetOff`: `null`, or `{ requestId, amountMinor, currency, adviceReference, reason, requestedByName, requestedAt, viewerIsRequester, viewerMayApprove }`.
- **How it is read.** One indexed read on `by_org_application_status` (status `PENDING`, `.first()`; the request door allows one PENDING row per deal), plus one `get` for the requester's name (a `users` row is not org-scoped; only the name is read). Nothing is scanned.
- **Permission.** Returned only to a viewer the doors would let in: the system owner role, which is exempt whatever permissions it stores (as in `requireTenantAuth`), or a role holding both CONFIRM_FINANCE_DISBURSEMENT and VIEW_FINANCE. One constant, `NEEDS_SET_OFF_PERMS`, serves the doors and the read. Everyone else gets `null`, which says nothing about whether a request exists. The doors stay the real block: they re-check permissions, the second person and the amount.
- **`viewerIsRequester`** is computed on the server by comparing the request's `requestedBy` with the viewer's user id, the way the approve door identifies the actor, so the screen never decides who "I" am. It is a display hint: the approve door still refuses the requester and any support session.
- **`viewerMayApprove`** is true only when the viewer may act, is not the requester, and is not in a support (impersonation) session, using the approve door's own check (`membership.impersonationGrantId`). The object is not hidden in a support session; only this flag changes, so the screen can offer "approve" exactly when the door would accept it. It is a display hint; the door stays the real block.
- **Why on the cockpit.** The screen already holds one live subscription to the cockpit. Putting the request there means the dialog and the pending banner update together when it is approved or cancelled, and no new public function has to be authorized, rate-limited, registered and census-pinned.
- **Forward due F** needs no change: `money.forward.dueMinor` already carries it (VIEW_FINANCE tier), and `forward.financeReceiptDueMinor` is G while no set-off is on the books.

## Delivery

1. **Backend PR**, D1–D10:
   - the screen keeps working, because the old dialog sends G and nothing is set off until the new doors are used;
   - the new doors have no screen yet;
   - released through the normal backend release.
2. **Screen PR**, after the backend is deployed:
   - the request, approve and cancel dialog;
   - the receipt-due figure in the confirm dialog;
   - the wording of D11;
   - a screen replay in EN/AR, phone and desktop.

## Ledger for D-000024 after the fix

| | 1210 AR finance company | 2220 AP finance company |
|---|---|---|
| Sale (existing) | Dr 11,900 | Cr 1,200 |
| Set-off (new) | Cr 1,200 | Dr 1,200 |
| Receipt of 10,700 | Cr 10,700 | |
| Balance | 0 | 0 |

Revenue, cost, cash, the deposit and commissions are unchanged.

## Considered and rejected

- **Reopen the receivable at G − F.** This rewrites the frozen snapshot and cannot express the history.
- **A clearing account.** It adds an extra balance for no gain.
- **A data patch on production.** It is forbidden.
- **The owner exemption from design c26428.** No precedent exists, and it weakens the two-person control.
- **Recording a fake cash forward.** That is what produced the current state.
- **A separate `settlementKind` field.** A new method literal gets the same meaning, and typecheck forces every method switch to handle it. A second field could disagree with the method.
- **An unversioned payment key** (the trade-in precedent's form). After one VOID, re-approval would find the VOIDED payment and fail every time (B3).

## Evidence boundary

- **Facts.** The facts come from the fact refresh on 2026-12-08 at d5a9cec66, plus a read-only design attack at the same commit (B1–B4 and follow-ups 1–13). Code was read, and production was read read-only through `convex data`, which gave D-000024's application and its expected payment.
- **Not read:**
  - bank-reconciliation matching;
  - `dealStageFacts`, the stage rail and `closingReadiness` in depth;
  - the rest of the period-close checklist;
  - `chequeLineageAudit`;
  - `accountingMigration`;
  - whether a census test forces new tables into the purge and reset registries.

  The implementer reads these before the first push.
