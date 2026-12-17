import path from "node:path";
import ts from "typescript";

/** Compiler inputs only: never materialize them inside source/coverage discovery.
 * Delegate real imports and default-library files to the installed native host.
 * https://github.com/microsoft/TypeScript/wiki/Using-the-Compiler-API */
export function virtualProgram(sources: ReadonlyMap<string, string>, overrides?: ts.CompilerOptions,
  rootNames: readonly string[] = [...sources.keys()]): ts.Program {
  const config = ts.readConfigFile("tsconfig.json", ts.sys.readFile);
  if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, "\n"));
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, process.cwd());
  if (parsed.errors.length) throw new Error(ts.formatDiagnosticsWithColorAndContext(parsed.errors, {
    getCanonicalFileName: (file) => file, getCurrentDirectory: () => process.cwd(), getNewLine: () => "\n",
  }));
  const options = { ...(overrides ?? parsed.options), noEmit: true };
  const key = (file: string) => {
    const absolute = path.resolve(file);
    return ts.sys.useCaseSensitiveFileNames ? absolute : absolute.toLowerCase();
  };
  const virtual = new Map([...sources].map(([file, text]) => [key(file), text]));
  const directories = new Set<string>();
  for (const file of sources.keys()) {
    let directory = path.dirname(path.resolve(file));
    while (!directories.has(key(directory))) {
      directories.add(key(directory));
      const parent = path.dirname(directory);
      if (parent === directory) break;
      directory = parent;
    }
  }
  const host = ts.createCompilerHost(options);
  const { readFile, fileExists, directoryExists, getSourceFile } = host;
  host.readFile = (file) => virtual.get(key(file)) ?? readFile(file);
  host.fileExists = (file) => virtual.has(key(file)) || fileExists(file);
  host.directoryExists = (directory) => directories.has(key(directory)) || Boolean(directoryExists?.(directory));
  host.getSourceFile = (file, languageVersion, onError, shouldCreateNewSourceFile) => {
    const text = virtual.get(key(file));
    return text === undefined ? getSourceFile(file, languageVersion, onError, shouldCreateNewSourceFile)
      : ts.createSourceFile(file, text, languageVersion, true);
  };
  host.writeFile = () => { throw new Error("Virtual compiler controls must never emit files"); };
  return ts.createProgram({ rootNames, options, host });
}

export const isolatedCompilerOptions: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
  lib: ["lib.es2022.d.ts"], types: [], strict: true,
};
