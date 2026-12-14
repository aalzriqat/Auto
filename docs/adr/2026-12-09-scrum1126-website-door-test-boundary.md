# SCRUM-1126: what the website door tests must prove, and where that stops

Status: accepted (coordinator ruling 2026-12-09, under the owner ruling of 2026-11-10). This PR adds tests only. `convex/websites.ts` and every other production file are unchanged.

## Context

At main `d4d79d5a2`, mutants of `convex/websites.ts` survived the test suite. They included permission swaps on seven doors, tenancy lookups without their org term, Turnstile and rate-limit checks, and plan gates. The owner ruling of 2026-11-10 (PR 808, "do the right thing not the easiest") says a reproduced surviving mutant on a permission, ownership or tenancy check blocks the merge whatever its severity, and that the fix must close the whole class. A census is a tripwire; it is not proof of behaviour.

Four seat rounds kept finding new mutants. Without a written boundary the review has no end, so this record states the class the PR closes.

## Decision: the class this PR closes

Each of the three statements below is held by behaviour tests, and the census in `test-utils/websiteDoorFacts.ts` fails when code appears that the statement cannot be checked against.

**(a) Permission before data.** On every path through every gated door, the door checks permission (`requireTenantAuth`) and then the plan gate before any database read or write. A path that touches data before the check, such as a fast path or an auth call only in one branch, is a defect in this class.

**(b) Org-scoped data.** Every database access on a door is scoped to the caller's org. A behaviour test proves it against two rival dealerships, one created before all of the dealership's own rows and one created after them, so a read that drops its org term fails whether it takes the oldest or the newest row. Each rival has the same customer email, phone and WhatsApp, the same blocklist value, a primary domain, sections and routing, and values only a rival holds (name, phone, address, domain). After every allowed call, the rival's rows must be unchanged. Neither a rival id nor a rival value appears in what a door returns or in a published snapshot.

**(c) Fail closed, by an allowlist.** The census lists what a door may do and fails on everything else; it does not try to name the bad shapes. It reads every website module with the TypeScript checker and finds every use of the handler's context by symbol and type, not by text: the first parameter, any property taken from it, any value whose type is a Convex context, database reader or writer, storage, scheduler or auth object, and any function parameter that receives one. Each use must sit in one of three positions. (i) A direct call `ctx.db.get`, `query`, `insert`, `patch`, `replace`, `delete`, `normalizeId` or `system`, recorded as a fact with where its id comes from (an org id, an owned row, a compared row, or a row of the caller's own dealership). (ii) A direct call to `ctx.runQuery`, `runMutation`, `runAction`, `scheduler.runAfter`, `runAt` or `ctx.storage.*`, recorded as a fact naming its target. (iii) The context handed as an argument to a function the census knows: a listed auth or plan primitive, or a helper of the website family that it then reads in turn. Every other position is a census failure, whatever its spelling: bracket access, `?.`, `Reflect` or `Object` calls, `Promise.resolve(ctx)`, destructuring in a parameter, a copy or spread, an alias, a returned or stored context, a dispatch table, and a call to an unknown function. A line break, a cast or a comment does not change the result. Every organisation handed to a helper or primitive must trace to the door's own `args.orgId` after auth, the org the helper received, the `orgId` of a row read under org scope, or the row of the public host's domain; anything else (a parent org, a user's home org) is a failure. A door that is not in the door table, an `httpAction` or other registration in the website modules, a delegated function it cannot resolve, a namespace or default import, a class, and a branch or database read that no test covers by exact title also fail. Every optional argument is read from the door's validator through the checker, so a validator held in a constant counts, and a door that has one must have driver variants, including one with every optional argument filled. A statement that declares several names and runs code in a later one is labelled as such, so a read hidden after the auth call breaks the order rule.

The public doors (`submitPublicLead`, `resolveDomain`, and the internal `createPublicLead`) state their own first checks in the same form. Turnstile and the rate limits run before any write. The plan check runs before any data is returned.

## What blocks and what does not

A reproduced mutant inside (a), (b) or (c) blocks this PR. Any other surviving mutant becomes a follow-up ticket, with the mutant, the behaviour it breaks, and a test that fails first. These include input validation, blocklist expiry edges, idempotency of setup, and the Turnstile token length. Production code is unchanged here, so a mutant in an unrelated area is not a regression this PR introduces. The current follow-ups are filed in SCRUM-1127.

## Consequences

- The SCRUM-1125 split moves every handler body into `convex/utils/websites/`. The census follows delegated calls into that family, so (a) to (c) keep holding after the split. A copy of the split branch at `98330ea7c` passes all 1311 tests of the twelve website test files, with one test import moved (`TURNSTILE_ALWAYS_PASS_TEST_SECRET` now comes from `./utils/websites/publicSite`).
- A new door, permission, branch or database read in this family fails the census until it has a door-table row and a test with that exact title.
- The runtime door list reads Convex's `isQuery`, `isMutation`, `isAction`, `isPublic` and `isInternal` flags from `registration_impl.js` (convex 1.42.1). A fixture test turns red if a Convex upgrade drops them.
