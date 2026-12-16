/**
 * SCRUM-753: the repository is renamed by the transfer to the GitHub organization, so identity checks accept exactly
 * the current and the future canonical names. GitHub treats owner and repository names case-insensitively, so the
 * comparison is too. A fork or any third repository is refused.
 */
export const CANONICAL_REPOSITORIES = Object.freeze(["aalzriqat/Auto", "AutoflowDealer/Auto"]);

export function sameRepository(a, b) {
  return typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();
}

/**
 * The repository this run belongs to: the explicit option, else GITHUB_REPOSITORY (set by GitHub Actions; documented in
 * the default environment variables). It must be one of the canonical names; with neither set it throws.
 */
export function resolveExpectedRepo(explicitRepo, env = process.env) {
  const candidate = explicitRepo ?? env.GITHUB_REPOSITORY;
  if (typeof candidate !== "string" || candidate.trim() === "") {
    throw new Error("Refusing coverage validation: no expected repository (GITHUB_REPOSITORY is not set and no expectedRepo was given).");
  }
  if (!CANONICAL_REPOSITORIES.some((name) => sameRepository(name, candidate))) {
    throw new Error(`Refusing coverage validation: repository '${candidate}' is not a canonical AutoFlow repository.`);
  }
  return candidate;
}

/** The producer verifier's repository argument must be the running (canonical) repository; an unset GITHUB_REPOSITORY refuses. */
export function assertRunningRepository(repo, env = process.env) {
  const running = resolveExpectedRepo(undefined, env);
  if (!sameRepository(running, repo)) {
    throw new Error(`Refusing producer run: repository argument '${repo}' does not match the running repository '${running}'.`);
  }
}

/** The producer run's head repository must be the expected one (case-insensitively). */
export function assertRunRepository(actual, expected) {
  if (!sameRepository(actual, expected)) {
    throw new Error(`Refusing producer run: repository '${actual}' does not match expected '${expected}'.`)
  }
}
