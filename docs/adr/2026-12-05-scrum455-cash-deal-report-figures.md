# A completed cash deal shows the same profit as the same standalone cash sale

Since PR #971 a cash sale can close through a deal (a finance application with no finance company). Reports (`reportDealFigures`) and the deal page send every sale that carries an `applicationId` down the financed path. That path derives a stock deal's profit from the bank's approved purchase amount (`deriveStockManagementProfit`), which a cash deal never has, so a finalized cash deal reports `NoApprovedPurchaseAmount`: profit unavailable. The same car sold through the standalone cash completion reports a profit. [SCRUM-455](https://autoflowdealer.atlassian.net/browse/SCRUM-455)

Production on 2026-12-05 has no finalized cash deal: the two cash applications were cancelled. No historical row changes meaning. The fix must land before the first cash deal is finalized.

Decision. A sale whose application is a cash completion (`isCashCompletion`: not FINANCED, not LEASE, no financed sale plan) is reported on the cash basis, the way a standalone cash sale is. Its costs are the vehicle's cost basis, the dealer's preparation expenses, the deal's dealer-borne cost lines (handover costs recorded on the deal), and commissions. Each cost is counted exactly once. Financed and lease deals are unchanged.

Invariant. For one completed single-car cash sale of a showroom-owned car, the report row, the deal page and the journal agree. Reports and the deal page show the same sale price, cost, profit before commissions and profit, whether the sale closed standalone or through a cash deal. The profit equals the posted revenue minus cost of sale, minus the dealer-borne costs the deal posted, minus commission. A cost that cannot be read (mixed currency, unreadable amount, a cost still awaiting its actual) withholds the profit with its reason. It never yields a partial figure. A cancelled cash deal or sale shows no profit.

Role policy. No change. Who may read a deal's cost and profit is decided by the existing permission checks on reports and the deal page.

Consequences.
- A cash deal's profit is final once its costs are recorded. There is no settlement stage, because no bank pays the dealer.
- A consigned car sold through a cash deal keeps the existing consigned rules (the agent margin).

Alternatives rejected.
- Treat the sale price as the approved purchase amount: that fabricates a bank figure that does not exist, and it would leak into any screen that reads that field.
- Leave the profit unavailable for cash deals: reports would understate December's profit for every cash car sold through a deal.
