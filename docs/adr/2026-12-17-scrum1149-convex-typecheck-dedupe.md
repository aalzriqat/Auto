# Convex typecheck runs once in `convex-backend`, not twice

Status: accepted (SCRUM-1149, CI in about 5 minutes). Change: the `Convex tsconfig type check` step (`pnpm typecheck:convex`) is removed from the required `convex-backend` job in `.github/workflows/test.yml`. The job name and every other step are unchanged.

## Problem

CI run 49904584733: `convex-backend` took 6.8 min. `convex dev --once --typecheck enable` took about 197 s and the following `pnpm typecheck:convex` about 172 s. The claim to verify: both type-check the same TypeScript project, so the second is a pure duplicate.

## Invariant

A type error anywhere in the `convex/` TypeScript project (which includes `test-utils/`) fails the required `convex-backend` check. Removing a step must not change which errors fail it.

## Evidence that the two steps are equivalent

Convex 1.48.0 (`package.json`), TypeScript 6.0.3, no `convex.json` (so the CLI's `typescriptCompiler` defaults to `tsc`), no `node_modules/@typescript/native`.

1. What the CLI runs. `bin/main.js` imports `dist/cli.bundle.cjs`; the same code is readable in `dist/esm/cli/lib/typecheck.js`. In `node_modules/convex/dist/cli.bundle.cjs`:
   - 118900-118905: `runTsc(ctx, typescriptCompiler, ["--project", functionsDir2], ...)`, with `functionsDir2` the `convex/` directory;
   - 118947-118953: the compiler is `node_modules/typescript/bin/tsc` (a `@typescript/native` alias is tried first, absent here);
   - 118960-118963: it spawns `node <tsc> --project convex --listFiles`;
   - `dist/esm/cli/lib/typecheck.js:169-170`: exit status 0 is success; lines 175-193 and 40-58: any other status is `typecheckFailed`, which ends in `ctx.crash({ exitCode: 1 })`, so `convex dev --once --typecheck enable` exits 1.
   - `dist/esm/cli/lib/components.js:430-437`: the push calls `typeCheckFunctionsInMode(ctx, options.typecheck, rootComponent.path)`. `--typecheck-components` (lines 438-447) defaults to false (`dist/esm/cli/dev.js:27-29`), so component sources are checked by neither step.
2. What the script runs. `package.json:15`: `"typecheck:convex": "tsc -p convex/tsconfig.json --noEmit"`.
3. Same project, same flags. `--project convex` resolves to `convex/tsconfig.json`. `convex/tsconfig.json` already sets `"noEmit": true`, `strict`, `skipLibCheck`, `allowJs`, `isolatedModules`, `include: ["./**/*", "../test-utils/**/*"]`, `exclude: ["./_generated"]`. `tsc --showConfig` output for `-p convex/tsconfig.json --noEmit` and for `--project convex` is byte-identical (identical SHA-256). The only argument difference is `--listFiles`, which only prints.
4. Same file set. `tsc ... --listFiles` for both forms, run on this tree: both exit 0, outputs byte-identical (identical SHA-256, 2844 files, including 692 test files, 147 under `test-utils/`, 8 under `_generated`, and the `convex/*.ts` sources).
5. Same ordering. The deduplicated check still runs after codegen has regenerated `convex/_generated` (the removed step ran after it as well, and the `git diff --exit-code convex/_generated` step is unaffected).
6. Same verdict on an injected error. Throwaway edit appended to `convex/convex.config.ts` (`export const __scrum1149Injected: number = 'not a number';`), reverted afterwards with `git checkout -- convex/convex.config.ts`:
   - `tsc -p convex/tsconfig.json --noEmit` (the script): exit 2, `convex/convex.config.ts(44,14): error TS2322: Type 'string' is not assignable to type 'number'.`
   - `tsc --project convex --listFiles` (the CLI's exact argument vector): exit 2, same single error.
   The CLI treats any non-zero exit as failure (point 1), so `convex dev --once --typecheck enable` would fail on it.

## Limit of the evidence

The Convex CLI itself was not executed: `convex dev --once` needs a deployment (CI uses `CONVEX_AGENT_MODE=anonymous`, a throwaway local backend), and the unbundled `dist/esm` files cannot be imported outside the bundle (`fetch-retry` is a dev-only dependency). The CLI's behaviour is therefore established by reading the shipped `cli.bundle.cjs` and by running the exact `tsc` argument vector it builds. The first `convex dev --once --typecheck disable || true` bootstrap run does not type-check, and is unchanged. The real check is the `convex-backend` job on the PR: it must still go green, and its duration should drop by about 172 s.

## Decision

Delete the redundant step; keep `--typecheck enable`, which is the Convex-documented gate (`convex dev --typecheck <mode>`: "Check TypeScript files with `tsc --noEmit`") and keeps type errors reported next to the push validation. Alternative rejected: switching the push to `--typecheck disable` and keeping the script. That leaves the same single `tsc` run, but loses the CLI's own check and moves the verdict away from the validation step. A new parallel job was not needed because nothing is lost.

## Consequences

- `pnpm typecheck:convex` stays as a local script (`scripts/preflight/preflight.mjs` runs it before push). Its comment "CI runs them unconditionally" is now satisfied for Convex by `convex dev --once --typecheck enable`.
- No test or pin asserted the removed step (`git grep -n "typecheck:convex" -- .github scripts quality test-utils` finds only the preflight script and its tests).
- Rollback: restore the three lines.
