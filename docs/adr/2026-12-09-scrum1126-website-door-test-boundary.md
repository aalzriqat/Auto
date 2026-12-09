# SCRUM-1126: what the website door tests must prove, and where that stops

Status: accepted (coordinator ruling 2026-12-09, under the owner ruling of 2026-11-10). This PR adds tests only. `convex/websites.ts` and every other production file are unchanged.

## Context

At main `d4d79d5a2`, mutants of `convex/websites.ts` survived the test suite. They included permission swaps on seven doors, tenancy lookups without their org term, Turnstile and rate-limit checks, and plan gates. The owner ruling of 2026-11-10 (PR 808, "do the right thing not the easiest") says a reproduced surviving mutant on a permission, ownership or tenancy check blocks the merge whatever its severity, and that the fix must close the whole class. A census is a tripwire; it is not proof of behaviour.

Four seat rounds kept finding new mutants. Without a written boundary the review has no end, so this record states the class the PR closes.

## Decision: the class this PR closes

Each of the three statements below is held by behaviour tests, and the census in `test-utils/websiteDoorFacts.ts` fails when code appears that the statement cannot be checked against.

**(a) Permission before data.** On every path through every gated door, the door checks permission (`requireTenantAuth`) and then the plan gate before any database read or write. A path that touches data before the check, such as a fast path or an auth call only in one branch, is a defect in this class.

**(b) Org-scoped data.** Every database access on a door is scoped to the caller's org. A behaviour test proves it against rival-org twin rows that exist before any setup. Those rows have the same customer email, phone and WhatsApp, the same blocklist value, a primary domain, sections and routing. After every allowed call, the rival's rows must be unchanged, and its rows never appear in what the door returns.

**(c) Fail closed.** The census fails on any access shape it cannot classify. That includes a door that is not in the door table, a delegated function it cannot resolve, a namespace or default import, an alias, a handler object, a conditional callee, a class, and a branch or database read that no test covers by exact title.

The public doors (`submitPublicLead`, `resolveDomain`, and the internal `createPublicLead`) state their own first checks in the same form. Turnstile and the rate limits run before any write. The plan check runs before any data is returned.

## What blocks and what does not

A reproduced mutant inside (a), (b) or (c) blocks this PR. Any other surviving mutant becomes a follow-up ticket, with the mutant, the behaviour it breaks, and a test that fails first. These include input validation, blocklist expiry edges, idempotency of setup, and the Turnstile token length. Production code is unchanged here, so a mutant in an unrelated area is not a regression this PR introduces. The current follow-ups are filed in SCRUM-1127.

## Consequences

- The SCRUM-1125 split moves every handler body into `convex/utils/websites/`. The census follows delegated calls into that family, so (a) to (c) keep holding after the split. A copy of the split branch at `98330ea7c` passes with one test import moved.
- A new door, permission, branch or database read in this family fails the census until it has a door-table row and a test with that exact title.
- The runtime door list reads Convex's `isQuery`, `isMutation`, `isAction`, `isPublic` and `isInternal` flags from `registration_impl.js` (convex 1.42.1). A fixture test turns red if a Convex upgrade drops them.
