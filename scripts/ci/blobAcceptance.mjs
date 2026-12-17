/**
 * SCRUM-1149: what the slice writer must refuse in a Vitest blob so that it
 * accepts a blob if and only if `vitest --merge-reports` would, for everything
 * `--merge-reports` reads from the blob except the coverage payload (that one is
 * checked in coverageMaps.mjs). Every rule names the Vitest 4.1.9 line it mirrors
 * and the exit status the real `--merge-reports` gave on a blob that broke it
 * (scripts/ci/coverageBlobAcceptance.test.ts holds the table; the ADR lists it).
 *
 * Files cited: IDX = node_modules/vitest/dist/chunks/index.UpGiHP7g.js,
 * CLI = node_modules/vitest/dist/chunks/cli-api.24X8XwN1.js.
 *
 * Deliberately NOT refused because Vitest accepts it: the execution time (any
 * value; read into `executionTimes` only), a test file's `projectName`, `pool`,
 * `result`, `mode`, `name`, a task's `id`, `meta`, `result`, `name`, a nested
 * suite's `id`, `meta`, a string for `logs`, extra properties anywhere.
 */

const isObject = (value) => value !== null && typeof value === "object";
const isPlainObject = (value) => isObject(value) && !Array.isArray(value);
const isText = (value) => typeof value === "string" && value !== "";

/**
 * The environment module graphs. IDX:2073 destructures the sixth report position
 * and IDX:2094 calls `Object.entries(blob.environmentModules)`: null throws.
 * Any other non-object (number, string, array) yields no project and is skipped
 * (IDX:2095-2096). For a project that exists, IDX:2097 needs `external` to be an
 * array of iterables (`forEach(([id, externalized]) => ...)`) and IDX:2100 needs
 * `environments` to be an object of graphs with `idTable` and `modules` arrays
 * (IDX:2148-2151). The writer cannot know which project names the aggregating
 * run has, so it holds every entry to that shape: stricter than Vitest only for
 * an entry named after no project, which no real blob has.
 */
export function assertEnvironmentAccepted(environment, fail) {
  if (environment === null || environment === undefined) fail("the environment modules are null");
  if (!isPlainObject(environment)) return;
  for (const [project, modules] of Object.entries(environment)) {
    if (!isPlainObject(modules) || !Array.isArray(modules.external) || !isPlainObject(modules.environments)) {
      fail(`the environment modules of project ${JSON.stringify(project)} are malformed`);
    }
    if (!modules.external.every((entry) => Array.isArray(entry) || typeof entry === "string")) {
      fail(`an externalized module of project ${JSON.stringify(project)} is not an entry`);
    }
    for (const graph of Object.values(modules.environments)) {
      if (!isPlainObject(graph) || !Array.isArray(graph.idTable) || !Array.isArray(graph.modules)) {
        fail(`an environment module graph of project ${JSON.stringify(project)} is malformed`);
      }
    }
  }
}

/**
 * `task.logs` (CLI:13381): `if (task.logs) logs.push(...task.logs)`. A falsy value
 * is skipped and a string spreads into characters; a truthy non-iterable throws;
 * an array entry that is null makes `_testRun.log` throw, which is recorded as an
 * unhandled error (CLI:13384-13386, then CLI:13354: exit status 1).
 */
function assertLogsAccepted(task, fail) {
  const { logs } = task;
  if (!logs || typeof logs === "string") return;
  if (!Array.isArray(logs) || logs.some((entry) => entry === null)) fail("a task has logs Vitest cannot replay");
}

/**
 * The test file records. Returns the sorted file paths.
 *  - an entry must be an object with a non-empty string `filepath` and `id`, a
 *    `file` back-reference and a non-null `meta`: CLI:13346 (`file.projectName`,
 *    `createSpecification(file.filepath, ...)`), `state.collectFiles` through
 *    CLI:12557-12563, and the report events of IDX:84-130. Each of those
 *    removed, or wrong-typed, gave exit status 1. A file whose own result is
 *    `fail` fails the run (CLI:12620).
 *  - the walk of `convertTasksToEvents` (IDX:84-130): `suite.tasks.forEach` needs
 *    an array (IDX:99); a child is a suite (recursed) or a test, anything else
 *    throws when the state collects it; a test outside a skipped or todo suite
 *    needs `annotations` and `artifacts` arrays (IDX:114, IDX:121) and, as a test
 *    of any suite, a `file` object.
 */
export function assertTestFilesAccepted(files, fail) {
  const paths = [];
  const visited = new Set();
  const walk = (suite) => {
    if (visited.has(suite)) return; // a suite shared by two parents is replayed once; the walk only has to terminate
    visited.add(suite);
    assertLogsAccepted(suite, fail);
    if (!Array.isArray(suite.tasks)) fail("a suite has no task list");
    for (const task of suite.tasks) {
      if (!isPlainObject(task)) fail("a task is not an object");
      if (task.type === "suite") {
        walk(task);
        continue;
      }
      if (task.type !== "test") fail(`a task has the unknown type ${JSON.stringify(task.type)}`);
      assertLogsAccepted(task, fail);
      if (!isObject(task.file)) fail("a test has no file");
      if (suite.mode !== "skip" && suite.mode !== "todo" && !(Array.isArray(task.annotations) && Array.isArray(task.artifacts))) {
        fail("a test has no annotations or artifacts list");
      }
    }
  };
  for (const file of files) {
    if (!isPlainObject(file)) fail("a test file record is not an object");
    if (!isText(file.filepath)) fail("a test file has no path");
    if (!isText(file.id)) fail("a test file has no id");
    if (!isObject(file.file)) fail("a test file has no file reference");
    if (file.meta === null || file.meta === undefined) fail("a test file has no meta");
    if (file.result?.state === "fail") fail("a test file failed"); // CLI:12620-12622 `hasFailed` and CLI:11558-11560 `ok()`: exit status 1 (a failed test inside a passed file is not)
    walk(file);
    paths.push(file.filepath);
  }
  return paths.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
