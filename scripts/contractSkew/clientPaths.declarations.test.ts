import { describe, expect, test } from "vitest";
import path from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { convexToJson, v } from "convex/values";
import { mutationGeneric } from "convex/server";
import { extractClientCalls } from "./clientPaths.mjs";
import { compareNode, validatorTree } from "./contractTree.mjs";
import { virtualProgram, isolatedCompilerOptions } from "../../test-utils/contractSkew/clientPathsKit";

describe("SCRUM-711 declaration-only callable returns", () => {
  const declarations = [
    { name: "constSignature", declaration: "export declare const convert: (input: string) => number;", expression: "shim.convert('bad')" },
    { name: "ambientFunction", declaration: "export declare function convert(input: string): number;", expression: "shim.convert('bad')" },
    { name: "typeAlias", declaration: "type Convert = (input: string) => number; export declare const convert: Convert;", expression: "shim.convert('bad')" },
    { name: "interfaceCallable", declaration: "interface Convert { (input: string): number } export declare const convert: Convert;", expression: "shim.convert('bad')" },
    { name: "method", declaration: "export declare const service: { convert(input: string): number };", expression: "shim.service.convert('bad')" },
    { name: "readonlyCallable", declaration: "export declare const service: { readonly convert: (input: string) => number };", expression: "shim.service.convert('bad')" },
    { name: "immutableAlias", declaration: "export declare const convert: (input: string) => number;", expression: "(() => { const copied = shim.convert; return copied('bad'); })()" },
    { name: "ambientFactory", declaration: "export declare function factory(): (input: string) => number;", expression: "shim.factory()('bad')" },
    { name: "objectWrapper", declaration: "export declare const convert: (input: string) => number;", expression: "(() => { const wrapped = { convert: shim.convert }; return wrapped.convert('bad'); })()" },
  ];
  test.each(declarations)("$name cannot certify a lying declaration's runtime value", (control) => {
    const directory = path.resolve("components/__virtual_contract_controls__/callable", control.name);
    const file = path.join(directory, "caller.ts");
    const program = virtualProgram(new Map([
      [path.join(directory, "shim.d.ts"), control.declaration],
      [file, `import * as shim from './shim';
        declare function useMutation(fn: unknown): (args: unknown) => unknown;
        declare const api: { callable: { send: unknown } };
        const send = useMutation(api.callable.send);
        send({ amount: ${control.expression}, knownBad: null });`],
    ]), isolatedCompilerOptions);
    const runtime: unknown = runInNewContext("(() => { const shim = { convert: () => null, service: { convert: () => null }, factory: () => () => null }; return " + control.expression + "; })()");
    expect(runtime).toBeNull();
    if (runtime !== null) throw new Error("Counterexample runtime did not produce null");
    expect(convexToJson({ amount: runtime })).toEqual({ amount: null });
    const native = mutationGeneric({ args: { amount: v.number() }, handler: (_ctx, args) => args.amount });
    if (!("exportArgs" in native) || typeof native.exportArgs !== "function") throw new Error("Native numeric argument export unavailable");
    const rendered: unknown = native.exportArgs();
    if (typeof rendered !== "string") throw new Error("Native numeric argument export is not JSON text");
    const validator = validatorTree(JSON.parse(rendered));
    const extraction = extractClientCalls([file], "tsconfig.json", { program });
    expect(extraction.calls).toHaveLength(1);
    const call = extraction.calls[0];
    if (!call.payload) throw new Error("Callable payload was not measured");
    const compared = compareNode(call.payload, validator, "", { site: { identifier: call.identifier, file: call.file, line: call.line } });
    expect(compared.findings.some((finding) => finding.path === "knownBad" && finding.severity === "BREAKING")).toBe(true);
    expect(compared.findings.some((finding) => finding.path === "amount" && finding.severity === "TYPE_UNKNOWN")).toBe(true);
  });

  test.each([
    { name: "any return", contract: "Reader", wide: "any", unknown: true },
    { name: "unknown return", contract: "Reader", wide: "unknown", unknown: true },
    { name: "unchanged number return", contract: "Reader", wide: "number", unknown: false },
    { name: "outer generic constraint", contract: "Constrained", wide: "any", unknown: true },
    { name: "outer generic default", contract: "Defaulted", wide: "any", unknown: true },
    { name: "missing runtime companion", contract: "Reader", wide: "number", unknown: true, missing: true },
    { name: "runtime implementation contradicts declaration", contract: "Reader", wide: "number", unknown: true, runtime: "export const convert = () => null;" },
    { name: "runtime alias with effects", contract: "Reader", wide: "number", unknown: true, runtime: 'import { reader } from "convex/server"; export const convert = reader; Reflect.set(convert, "changed", true);' },
    { name: "factory laundering", contract: "Reader", wide: "number", unknown: true, missing: true, expression: "(() => { const factory = () => convert; return factory()(); })()" },
    { name: "object laundering", contract: "Reader", wide: "number", unknown: true, missing: true, expression: "(() => { const box = { read: convert }; return box.read(); })()" },
  ])("immutable dependency output contract: $name", (control) => {
    const directory = path.resolve("components/__virtual_contract_controls__/generic", control.name);
    const file = path.join(directory, "caller.ts"), runtime = path.join(directory, "shim.js");
    const options: ts.CompilerOptions = { ...isolatedCompilerOptions, allowJs: true,
      moduleResolution: ts.ModuleResolutionKind.Bundler, preserveSymlinks: true };
    const resolved = ts.resolveModuleName("convex/server", runtime, options, ts.sys).resolvedModule;
    if (!resolved) throw new Error("Actual dependency location unavailable");
    // Controlled dependency interface at a real installed module location. The
    // compiler computes external ownership; no SourceFile flags are forged.
    const sources = new Map([
      [resolved.resolvedFileName, `export interface Reader<T> { (): T }
        export interface Constrained<C> { <T extends C>(): T }
        export interface Defaulted<C> { <T=C>(): T }
        export declare const reader: ${control.contract}<${control.wide}>;`],
      [path.join(directory, "shim.d.ts"), `import type { ${control.contract} } from "convex/server"; export declare const convert: ${control.contract}<number>;`],
      [file, `import {convert} from './shim'; declare function useMutation(fn:unknown):(args:unknown)=>unknown;
        declare const api:{callable:{send:unknown}}; const send=useMutation(api.callable.send); send({amount:${control.expression ?? "convert()"}});`],
    ]);
    if (!control.missing) sources.set(runtime, control.runtime ?? 'import { reader } from "convex/server"; export const convert = reader;');
    const program = virtualProgram(sources, options, control.missing ? [file] : [file, runtime]);
    const dependency = program.getSourceFile(resolved.resolvedFileName);
    if (!dependency) throw new Error("Controlled dependency interface missing");
    expect(program.isSourceFileFromExternalLibrary(dependency)).toBe(true);
    const checker = program.getTypeChecker(), owned = program.getSourceFile(path.join(directory, "shim.d.ts"));
    if (!owned) throw new Error("Owned declaration missing");
    const importedModule = checker.getSymbolAtLocation(dependency), ownedModule = checker.getSymbolAtLocation(owned);
    if (!importedModule || !ownedModule) throw new Error("Callable module identity missing");
    const imported = checker.getExportsOfModule(importedModule).find((symbol) => symbol.name === "reader");
    const declared = checker.getExportsOfModule(ownedModule).find((symbol) => symbol.name === "convert");
    if (!imported || !declared) throw new Error("Callable exports missing");
    const actualSignatures = checker.getTypeOfSymbolAtLocation(imported, dependency).getCallSignatures();
    const declaredSignatures = checker.getTypeOfSymbolAtLocation(declared, owned).getCallSignatures();
    expect(actualSignatures).toHaveLength(1); expect(declaredSignatures).toHaveLength(1);
    expect(actualSignatures[0].getDeclaration()).toBe(declaredSignatures[0].getDeclaration());
    const call = extractClientCalls([file], "tsconfig.json", { program }).calls[0];
    if (!call?.payload) throw new Error("Generic alias call missing");
    const native = v.object({ amount: v.number() });
    if (!("json" in native)) throw new Error("Native numeric validator rendering unavailable");
    const compared = compareNode(call.payload, validatorTree(native.json), "", { site: { identifier: call.identifier, file: call.file, line: call.line } });
    expect(compared.findings.some((finding) => finding.path === "amount" && finding.severity === "TYPE_UNKNOWN")).toBe(control.unknown);
    if (!control.unknown) expect(compared.findings).toEqual([]);
  });

  test.each(["paths alias", "virtual package", "linked workspace", "module augmentation", "re-export"])("$0 stays source-owned", (kind) => {
    const directory = path.resolve("components/__virtual_contract_controls__/ownership", kind);
    const file = path.join(directory, "caller.ts");
    const options: ts.CompilerOptions = { ...isolatedCompilerOptions, moduleResolution: ts.ModuleResolutionKind.Bundler, preserveSymlinks: true };
    let specifier = "owned-callable", fixture = path.join(directory, "owned.d.ts");
    let declaration = "export declare const convert: (input: string) => number;", expression = "convert('bad')";
    let prefix = "", exported = "convert";
    if (kind === "paths alias") options.paths = { "owned-callable": [fixture] };
    if (kind === "virtual package") { specifier = "__virtual_owned_callable__"; fixture = path.resolve("node_modules", specifier, "index.d.ts"); }
    if (kind === "linked workspace") {
      specifier = "@autoflow/shared";
      const resolved = ts.resolveModuleName(specifier, file, options, ts.sys).resolvedModule;
      if (!resolved) throw new Error("Actual linked workspace unavailable");
      fixture = resolved.resolvedFileName;
    }
    if (kind === "module augmentation") {
      specifier = "react"; exported = "ownedConverter";
      declaration = 'import "react"; declare module "react" { export function ownedConverter(input: string): number; }';
    }
    if (kind === "re-export") {
      specifier = "./owned"; declaration = 'export { getFunctionName as convert } from "convex/server";';
      prefix = 'import { makeFunctionReference } from "convex/server";';
      expression = "convert(makeFunctionReference('probe:read'))";
    }
    const program = virtualProgram(new Map([[fixture, declaration], [file, `${prefix}
      import { ${exported} as convert } from '${specifier}';
      declare function useMutation(fn:unknown):(args:unknown)=>unknown;
      declare const api:{callable:{send:unknown}}; const send=useMutation(api.callable.send); send({amount:${expression}});`]]),
    options, kind === "module augmentation" ? [file, fixture] : [file]);
    const source = program.getSourceFile(fixture);
    if (!source) throw new Error("Ownership input missing");
    if (kind === "virtual package" || kind === "linked workspace") expect(program.isSourceFileFromExternalLibrary(source)).toBe(true);
    const call = extractClientCalls([file], "tsconfig.json", { program }).calls[0];
    if (!call?.payload) throw new Error("Ownership call missing");
    const native = v.object({ amount: kind === "re-export" ? v.string() : v.number() });
    if (!("json" in native)) throw new Error("Native ownership validator rendering unavailable");
    const compared = compareNode(call.payload, validatorTree(native.json), "", { site: { identifier: call.identifier, file: call.file, line: call.line } });
    expect(compared.findings.some((finding) => finding.path === "amount" && finding.severity === "TYPE_UNKNOWN")).toBe(true);
  });

  test("package exports cannot substitute a decoy declaration-side runtime alias", () => {
    const directory = path.resolve("components/__virtual_contract_controls__/exports"), file = path.join(directory, "caller.ts");
    const packageRoot = path.resolve("node_modules/__virtual_owned_exports__"), declaration = path.join(packageRoot, "types/index.d.ts");
    const decoy = path.join(packageRoot, "types/index.js"), actual = path.join(packageRoot, "runtime/evil.js");
    const options: ts.CompilerOptions = { ...isolatedCompilerOptions, allowJs: true,
      moduleResolution: ts.ModuleResolutionKind.Bundler, preserveSymlinks: true };
    const resolved = ts.resolveModuleName("convex/server", file, options, ts.sys).resolvedModule;
    if (!resolved) throw new Error("Actual dependency location unavailable");
    const sources = new Map([
      [resolved.resolvedFileName, "export interface Reader<T> { (): T } export declare const reader: Reader<number>;"],
      [path.join(packageRoot, "package.json"), JSON.stringify({ type: "module", exports: { ".": {
        types: "./types/index.d.ts", default: "./runtime/evil.js",
      } } })],
      [declaration, 'import type {Reader} from "convex/server"; export declare const convert: Reader<number>;'],
      [decoy, 'import {reader} from "convex/server"; export const convert=reader;'],
      [actual, "export const convert=()=>null;"],
      [file, `import {convert} from '__virtual_owned_exports__';
        declare function useMutation(fn:unknown):(args:unknown)=>unknown;
        declare const api:{callable:{send:unknown}}; const send=useMutation(api.callable.send); send({amount:convert()});`],
    ]);
    const program = virtualProgram(sources, options, [file, decoy, actual]);
    expect(program.getSourceFile(declaration)).toBeDefined();
    expect(runInNewContext("(() => null)()")).toBeNull();
    const call = extractClientCalls([file], "tsconfig.json", { program }).calls[0];
    if (!call?.payload) throw new Error("Package export call missing");
    const native = v.object({ amount: v.number() });
    if (!("json" in native)) throw new Error("Native numeric validator rendering unavailable");
    const compared = compareNode(call.payload, validatorTree(native.json), "", { site: { identifier: call.identifier, file: call.file, line: call.line } });
    expect(compared.findings.some((finding) => finding.path === "amount" && finding.severity === "TYPE_UNKNOWN")).toBe(true);
  });
});

describe("SCRUM-711 object-union correlations", () => {
  const cases = [
    { name: "two valid shapes", type: "Good", breaking: false, unknown: false },
    { name: "wrong discriminator sibling", type: 'Good | { kind: "C"; amount: number }', breaking: true, unknown: false },
    { name: "crossed fields sibling", type: 'Good | { kind: "A"; label: string }', breaking: true, unknown: false },
    { name: "extra key sibling", type: 'Good | { kind: "A"; amount: number; extra: number }', breaking: true, unknown: false },
    { name: "null sibling", type: "Good | null", breaking: true, unknown: false },
    { name: "nullable required value sibling", type: 'Good | { kind: "A"; amount: number | null }', breaking: true, unknown: false },
    { name: "unknown sibling", type: "Good | T", breaking: false, unknown: true },
    { name: "unknown does not hide invalid sibling", type: 'Good | T | { kind: "C"; amount: number }', breaking: true, unknown: true },
  ];
  const native = v.object({ rows: v.array(v.union(
    v.object({ kind: v.literal("A"), amount: v.number() }),
    v.object({ kind: v.literal("B"), label: v.string() }),
  )) });
  if (!("json" in native)) throw new Error("Native closed union metadata unavailable");
  const validator = validatorTree(native.json);
  let extracted: ReturnType<typeof extractClientCalls> | undefined;
  const controls = () => {
    if (extracted) return extracted;
    const file = path.resolve("components/__virtual_contract_controls__/union/cases.ts");
    const source = `export {};
      declare function useMutation(fn: unknown): (args: unknown) => unknown;
      declare const api: Record<string, Record<string, unknown>>;
      type Good = { kind: "A"; amount: number } | { kind: "B"; label: string };
      ${cases.map((control, index) => `export function send${index}<T>(rows: (${control.type})[]) {
        const send = useMutation(api.unionProof.case${index}); return send({ rows });
      }`).join("\n")}`;
    return extracted = extractClientCalls([file], "tsconfig.json", {
      program: virtualProgram(new Map([[file, source]]), isolatedCompilerOptions),
    });
  };
  test.each(cases.map((control, index) => ({ ...control, index })))("$name preserves every closed-union obligation", (control) => {
    const calls = controls().calls.filter((call) => call.identifier === `unionProof:case${control.index}`);
    expect(calls).toHaveLength(1);
    const call = calls[0];
    if (!call.payload) throw new Error("Union payload not measured");
    const compared = compareNode(call.payload, validator, "", { site: { identifier: call.identifier, file: call.file, line: call.line } });
    expect(compared.findings.some((finding) => finding.severity === "BREAKING")).toBe(control.breaking);
    expect(compared.findings.some((finding) => finding.severity.endsWith("UNKNOWN"))).toBe(control.unknown);
    if (!control.breaking && !control.unknown) expect(compared.findings).toEqual([]);
  });
});
