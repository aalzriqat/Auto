// SCRUM-1149: which coverage work unit runs on which slice, as a pure function of the units, so the runner and
// its tests share one implementation.

// Limit V8 worker contention during compiler traversal and dependency fixture I/O: a unit that holds one of
// these files runs alone on its runner (see runBatchPool in runVitestCoverageShards.mjs).
// clientPaths.test.ts was split by describe block; the three parts that build a program over the real project
// graph keep the original exclusivity.
// supplierMasterGuards.test.ts runs a whole-tree scan in a child process under a fixed 60 s timeout; beside
// another heavy suite on a coverage run it exceeded that (Tests run 49976730086, slice 7/24, Sonar batch 22).
export const EXCLUSIVE_FILES = new Set([
  "scripts/contractSkew/clientPaths.nativeOpening.test.ts",
  "scripts/contractSkew/clientPaths.requestMap.test.ts",
  "scripts/contractSkew/clientPaths.requestMapEval.test.ts",
  "scripts/supplierMasterGuards.test.ts",
  // These two write fixtures into the REAL repo tree while they run (pilotConfigParity plants hooks/reviewBarrel.ts,
  // lib/reviewBarrel.ts, lib/reviewLocal.ts and rewrites lib/pilotCapabilities.ts; supplierSettlementCensus plants
  // hooks/useSupplierReversal.ts). Any whole-tree scanner beside them in the pool can see the plant (merge queue run
  // 50004939170, slice 3/24: pilotCapabilityManifest saw hooks/reviewBarrel.ts), so they run alone.
  "test-utils/pilotConfigParity.test.ts",
  "scripts/supplierSettlementCensus.test.ts",
  "scripts/security/verifyPicomatchBackport.test.ts",
]);

export const isExclusiveUnit = (unit) => unit.files.some((file) => EXCLUSIVE_FILES.has(file));

/**
 * Slice assignment covers BOTH modes at once, because a slice runs its unit share and then its Sonar share:
 * balancing each mode separately can still stack two heavy halves on one runner.
 *
 * Exclusive units are placed first. An exclusive unit runs serially, so two of them in one mode on one slice
 * cost their sum however the pool is sized, and the cost model cannot see that. Each goes (largest first) to
 * the slice that holds the fewest exclusive units of its mode, then the lowest load, then the lowest slice; with
 * more exclusive units than slices that is the minimal stacking. Everything else then goes largest first onto the
 * least-loaded slice, ties to the lower slice and then the earlier unit, so every slice computes the identical
 * plan. Both authority controls stay on slice 1, which also runs the plain authority suite.
 */
export function assignSlices(units, sliceCount) {
  const load = Array.from({ length: sliceCount }, () => 0);
  const exclusiveCount = new Map();
  const owner = new Map();
  const place = (unit, slice) => {
    owner.set(unit, slice + 1);
    load[slice] += unit.cost;
  };
  for (const unit of units.filter((u) => u.authority)) place(unit, 0);
  const byCost = (a, b) => b.unit.cost - a.unit.cost || a.index - b.index;
  const ordered = units.map((unit, index) => ({ unit, index })).filter(({ unit }) => !unit.authority);
  const countKey = (mode, slice) => `${mode}:${slice}`;
  for (const { unit } of ordered.filter(({ unit }) => isExclusiveUnit(unit)).sort(byCost)) {
    let target = 0;
    const count = (slice) => exclusiveCount.get(countKey(unit.mode, slice)) ?? 0;
    for (let slice = 1; slice < sliceCount; slice += 1) {
      if (count(slice) < count(target) || (count(slice) === count(target) && load[slice] < load[target])) target = slice;
    }
    exclusiveCount.set(countKey(unit.mode, target), count(target) + 1);
    place(unit, target);
  }
  for (const { unit } of ordered.filter(({ unit }) => !isExclusiveUnit(unit)).sort(byCost)) {
    let target = 0;
    for (let slice = 1; slice < sliceCount; slice += 1) if (load[slice] < load[target]) target = slice;
    place(unit, target);
  }
  return { owner, load };
}

// Expensive suites (cost >= isolateAtSeconds) each get their own process; the
// rest keep the original sorted, fixed-size batching. Composition depends only
// on the census and the committed workload file, never on the slice.
export function batchesOf(files, batchSize, heavy) {
  // One predicate and its negation, so every file lands in exactly one list.
  const isolated = files.filter(heavy);
  const rest = files.filter((file) => !heavy(file));
  const batches = isolated.map((file) => [file]);
  for (let offset = 0; offset < rest.length; offset += batchSize) {
    batches.push(rest.slice(offset, offset + batchSize));
  }
  // The batches are the census, each file once: anything else is a planner bug
  // that the merge's blob-set gate could not see.
  const planned = batches.flat();
  const census = new Set(files);
  if (planned.length !== files.length || new Set(planned).size !== census.size || !planned.every((file) => census.has(file))) {
    throw new Error("Coverage batches do not cover the census exactly once.");
  }
  return batches;
}

/** One mode's work units: the authority control, then the batches of `files` (already the mode's census). */
export function unitsFor({ mode, files, batchSize, workload, authorityTest, authorityBlob }) {
  const fileSeconds = (file) => workload.files[file] ?? workload.defaultFileSeconds;
  const cost = (list) => workload.processSeconds[mode] + list.reduce((sum, file) => sum + fileSeconds(file), 0);
  const units = [{ mode, blob: authorityBlob, files: [authorityTest], cost: cost([authorityTest]), authority: true }];
  const prefix = mode === "unit" ? "unit-batch" : "sonar";
  batchesOf(files, batchSize, (file) => fileSeconds(file) >= workload.isolateAtSeconds).forEach((list, index) => {
    units.push({ mode, blob: `${prefix}-${index + 1}.json`, files: list, cost: cost(list) });
  });
  return units;
}
