# The financial reset's table list moves to its own module, unchanged

`convex/orgFinancialReset.ts` deletes an organization's financial data in an owner-requested reset. It was 1,128 formatted lines against the 600-line limit. 470 of those lines were static data, which this change moves:
- `RESET_TABLES`, which sets the delete order;
- `OPENING_RESULT_REFERENCE_TABLES` and `CHILD_TABLES`;
- `RESET_ORG_INDEX`;
- the two batch limits, both 500.

[SCRUM-1108](https://autoflowdealer.atlassian.net/browse/SCRUM-1108), part of the oversize-file program on SCRUM-963.

Decision. The data moves word for word to `convex/utils/orgFinancialReset/resetTables.ts`, a module with no imports. `orgFinancialReset.ts` imports it and keeps the reset loop, the Convex functions and the `*_FOR_TEST` exports. It is now 544 lines.

`scripts/receiptAuthorityStructuralRatchet.ts` invariant R5 checks that a receipt-authority table is listed in both destructive manifests. It now reads `RESET_TABLES` from the new module. The ratchet test replays frozen older revisions, such as 218-C, that predate the module. For those it falls back to the old path, and it does so only when the new module is absent.

Invariant. A reset deletes the same tables, in the same order, from the same indexes, in the same batch sizes, as before. Concretely:
- Every function keeps its name, kind, validators and returns.
- No read, write, `runQuery`, `runMutation` or scheduler call is added or reordered.
- Every moved line is identical once whitespace and the `export` keywords are ignored. The new module adds only a header comment.

Role policy. Unchanged. `resetOrgFinancialData` stays an `internalMutation`, so no client can call it. No function is added, removed or exposed.

Evidence.
- **Mutation run.** Each mutant ran against the 22 test files that read `orgFinancialReset` or `resetTables`:
  - two tables swapped in `RESET_TABLES`: caught (2 failed);
  - a `CHILD_TABLES` edge dropped: caught (1 failed);
  - a `journalLines` index changed: caught (119 failed);
  - `RESET_TOTAL_DELETE_BATCH` changed to 499: not caught. It is not caught at main either, so it is an older gap, filed as SCRUM-1110.
- **Ratchet.** With the test change but without the reader change, the ratchet test fails 13 of 73: "R5 must be decided at this head: expected 'VIOLATED' to be 'SATISFIED'". With both changes, all 73 pass.

Consequences. The ratchet's fallback to the old path matters only for revisions where the new module does not exist. At HEAD the module exists, so R5 always reads the real list.

Alternatives rejected.
- **Split the reset loop instead of the data.** The loop holds the transaction's delete order and its resume state. Moving it adds a module seam in the middle of a destructive operation, while moving the data adds none.
- **Keep the tables and re-export them from `orgFinancialReset.ts`.** That needs a re-export layer, and the guardrails and the ratchet would still read the wrong file.
