/**
 * SCRUM-1126 round 6. The TypeScript program and checker the door census reads symbols and types with.
 * Source files the census parses come from this program, so a name resolves to its declaration through the
 * checker (an alias, a shadowing local, an import) instead of by its spelling. The program is built from the
 * nearest tsconfig.json when there is one (the real convex/ folder), and from small defaults for a fixture.
 */
import path from "node:path";
import ts from "typescript";

export type DoorProgram = { program: ts.Program; checker: ts.TypeChecker };

const PROGRAMS = new WeakMap<object, DoorProgram>();

export const registerProgram = (cache: object, program: DoorProgram): void => void PROGRAMS.set(cache, program);
export const programOf = (cache: object): DoorProgram | undefined => PROGRAMS.get(cache);

/**
 * Type-checking the whole convex/ program is the census's dominant cost (seconds, and several times that under
 * coverage instrumentation), and files on disk do not change inside one test process. A program built from disk only
 * is therefore kept per entry and reused by any later request whose roots it already contains; a request with
 * in-memory `sources` (a fixture) always builds its own.
 */
const DISK_PROGRAMS = new Map<string, DoorProgram>();

export function createDoorProgram(entryFile: string, sources?: Map<string, string>, extraRoots: string[] = []): DoorProgram {
  const entry = path.resolve(entryFile);
  if (sources === undefined || sources.size === 0) {
    const kept = DISK_PROGRAMS.get(entry);
    if (kept && extraRoots.every((file) => kept.program.getSourceFile(path.resolve(file)) !== undefined)) return kept;
    const built = buildDoorProgram(entry, undefined, extraRoots);
    DISK_PROGRAMS.set(entry, built);
    return built;
  }
  return buildDoorProgram(entry, sources, extraRoots);
}

function buildDoorProgram(entry: string, sources: Map<string, string> | undefined, extraRoots: string[]): DoorProgram {
  const override = new Map<string, string>();
  for (const [file, text] of sources ?? []) override.set(path.resolve(file).toLowerCase(), text);
  const overridden = (file: string): string | undefined => override.get(path.resolve(file).toLowerCase());

  const configPath = ts.findConfigFile(path.dirname(entry), ts.sys.fileExists, "tsconfig.json");
  let options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    noLib: true,
    types: [],
    strict: false,
    skipLibCheck: true,
  };
  if (configPath) {
    const config = ts.readConfigFile(configPath, ts.sys.readFile);
    options = ts.parseJsonConfigFileContent(config.config, ts.sys, path.dirname(configPath)).options;
  }
  options = { ...options, noEmit: true, skipLibCheck: true, incremental: false, composite: false, tsBuildInfoFile: undefined, declaration: false };

  const host = ts.createCompilerHost(options, true);
  const originalFileExists = host.fileExists.bind(host);
  const originalReadFile = host.readFile.bind(host);
  const originalGetSourceFile = host.getSourceFile.bind(host);
  host.fileExists = (file) => overridden(file) !== undefined || originalFileExists(file);
  host.readFile = (file) => overridden(file) ?? originalReadFile(file);
  host.getSourceFile = (file, languageVersion, onError, shouldCreate) => {
    const text = overridden(file);
    return text !== undefined ? ts.createSourceFile(file, text, languageVersion, true) : originalGetSourceFile(file, languageVersion, onError, shouldCreate);
  };
  const roots = [entry, ...extraRoots, ...[...(sources?.keys() ?? [])].map((file) => path.resolve(file))];
  const program = ts.createProgram(roots.filter((file, index) => roots.indexOf(file) === index), options, host);
  return { program, checker: program.getTypeChecker() };
}
