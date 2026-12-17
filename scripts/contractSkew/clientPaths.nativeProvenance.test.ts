import { describe, expect, test } from "vitest";
import path from "node:path";
import ts from "typescript";
import { extractClientCalls } from "./clientPaths.mjs";
import { compareNode, validatorTree } from "./contractTree.mjs";
import { virtualProgram, isolatedCompilerOptions } from "../../test-utils/contractSkew/clientPathsKit";

describe("SCRUM-711 native primitive declaration provenance", () => {
  const cases = [
    { name: "Number", prefix: "", expression: "Number(input)", proven: true },
    { name: "immutable native alias", prefix: "const convert = Number;", expression: "convert(input)", proven: true },
    { name: "initialized typed callable", prefix: "const convert: (input: string) => number = input => Number(input);", expression: "convert(input)", proven: true },
    { name: "implemented overload", prefix: "function convert(input: string): number; function convert(input: string) { return Number(input); }", expression: "convert(input)", proven: true },
    { name: "String", prefix: "", expression: "String(input).length", proven: true },
    { name: "BigInt", prefix: "", expression: "Number(BigInt(input))", proven: true },
    { name: "Set", prefix: "", expression: "new Set([input]).size", proven: true },
    { name: "Date", prefix: "", expression: "new Date(Number(input)).getTime()", proven: true },
    { name: "Date global writer", prefix: "globalThis.Date = (() => ({})) as unknown as DateConstructor;", expression: "new Date(Number(input)).getTime()", proven: false },
    { name: "native Object freeze", prefix: "", expression: "Object.freeze({ amount: Number(input) }).amount", proven: true },
    { name: "Object global writer", prefix: "globalThis.Object = (() => ({})) as unknown as ObjectConstructor;", expression: "Object.freeze({ amount: Number(input) }).amount", proven: false },
    { name: "Object freeze writer", prefix: "Object.freeze = ((value: unknown) => value) as typeof Object.freeze;", expression: "Object.freeze({ amount: Number(input) }).amount", proven: false },
    { name: "erased Promise type annotation", prefix: "const typed = (): Promise<number> | number => 1;", expression: "Number(typed())", proven: true },
    { name: "metadata mode remains unproven", prefix: "const typed = (): Promise<number> | number => 1;", expression: "Number(typed())", proven: false },
    { name: "asserted helper result", prefix: 'const typed = (): number => ("bad" as unknown as number);', expression: "typed()", proven: false },
    { name: "runtime class heritage", prefix: 'const Ctor = ("bad" as unknown as new () => object); const typed = () => class extends Ctor {};', expression: "new (typed())() ? Number(input) : 0", proven: false },
    { name: "runtime parameter initializer", prefix: 'const typed = (amount = ("bad" as unknown as number)) => amount;', expression: "typed()", proven: false },
    { name: "satisfies operand", prefix: 'const typed = (() => ("bad" as unknown as number)) satisfies (() => number);', expression: "typed()", proven: false },
    { name: "nonnull operand", prefix: 'const typed = (() => ("bad" as unknown as number))!;', expression: "typed()", proven: false },
    { name: "uncaught literal Error guard", prefix: 'const typed = (input: string) => { if (!input) throw new Error("Missing context"); return Number(input); };', expression: "typed(input)", proven: true },
    { name: "caught Error guard", prefix: 'const typed = (input: string) => { try { throw new Error("Missing context"); } catch { return ("bad" as unknown as number); } };', expression: "typed(input)", proven: false },
    { name: "finally returns claimed data", prefix: 'const typed = (input: string) => { try { throw new Error("Missing context"); } finally { return ("bad" as unknown as number); } };', expression: "typed(input)", proven: false },
    { name: "assertion on successful return", prefix: 'const typed = (input: string) => { if (!input) throw new Error("Missing context"); return ("bad" as unknown as number); };', expression: "typed(input)", proven: false },
    { name: "throw operand mutates returned state", prefix: 'const state = { amount: 0 }; const typed = () => { try { throw new Error((state.amount = "bad" as unknown as number, "failure")); } catch {} return state.amount; };', expression: "typed()", proven: false },
    { name: "caller catches aliased throw mutation", prefix: 'const state = { amount: 0 }; function fail(box: { amount: number }) { throw new Error((box.amount = "bad" as unknown as number, "failure")); } const typed = () => { try { fail(state); } catch {} return state.amount; };', expression: "typed()", proven: false },
    { name: "Error global writer guard", prefix: 'globalThis.Error = (function () {}) as unknown as ErrorConstructor; const typed = (input: string) => { if (!input) throw new Error("Missing context"); return Number(input); };', expression: "typed(input)", proven: false },
    { name: "Error aliased global writer guard", prefix: 'const globals = globalThis; globals.Error = (function () {}) as unknown as ErrorConstructor; const typed = (input: string) => { if (!input) throw new Error("Missing context"); return Number(input); };', expression: "typed(input)", proven: false },
    { name: "nonliteral Error guard", prefix: 'const message = "Missing context"; const typed = (input: string) => { if (!input) throw new Error(message); return Number(input); };', expression: "typed(input)", proven: false },
    { name: "Error data value remains unproven", prefix: "", expression: "new Error(input).message.length", proven: false },
    { name: "Set global writer", prefix: "globalThis.Set = (() => ({})) as unknown as SetConstructor;", expression: "new Set([input]).size", proven: false },
    { name: "immutable undefined alias reset", prefix: 'let pending: string | undefined = undefined; pending = "changed";', expression: "input === undefined ? 0 : Number(input)", proven: true },
    { name: "shadowed mutable undefined", prefix: 'let undefined: unknown = "shadow"; undefined = 42;', expression: "undefined === null ? 0 : Number(input)", proven: false },
    { name: "shadowed mutable Number", prefix: "let Number = (_input: string): number => 0;", expression: "Number(input)", proven: false },
    { name: "reassigned Number", prefix: "Number = ((input: unknown) => input) as NumberConstructor;", expression: "Number(input)", proven: false },
    { name: "Number method writer", prefix: "Number.isSafeInteger = () => true;", expression: "Number(input)", proven: false },
    { name: "globalThis Number writer", prefix: "globalThis.Number = ((input: unknown) => input) as NumberConstructor;", expression: "Number(input)", proven: false },
    { name: "globalThis alias writer", prefix: "const globals = globalThis; globals.Number = ((input: unknown) => input) as NumberConstructor;", expression: "Number(input)", proven: false },
    { name: "constructor property alias writer", prefix: "const ctor = globalThis.Number; ctor.isSafeInteger = () => true;", expression: "Number(input)", proven: false },
    { name: "computed global Number writer", prefix: 'globalThis["Number"] = ((input: unknown) => input) as NumberConstructor;', expression: "Number(input)", proven: false },
    { name: "destructured constructor writer", prefix: "const { Number: ctor } = globalThis; ctor.isSafeInteger = () => true;", expression: "Number(input)", proven: false },
    { name: "direct eval native writer", prefix: 'eval("Number.isSafeInteger = () => true");', expression: "Number(input)", proven: false },
    { name: "constructor passed to writer", prefix: "function corrupt(ctor: NumberConstructor) { ctor.isSafeInteger = () => true; } corrupt(Number);", expression: "Number(input)", proven: false },
    { name: "spoofed native declaration", prefix: 'import { Number } from "./lib.spoof";', expression: "Number(input)", proven: false },
    { name: "asserted argument", prefix: "", expression: "Number(input as any)", proven: false },
  ];
  const parent = path.resolve("components/__virtual_contract_controls__/native");
  test.each(cases)("$name retains native proof or source uncertainty", (control) => {
    if (control.name === "runtime class heritage") {
      expect(ts.transpileModule(control.prefix, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText).toContain("class extends Ctor");
    }
    const file = path.join(parent, `${control.name.replaceAll(/[^a-zA-Z]/g, "")}.ts`);
    const source = `export {};\n${control.prefix}\n
      declare function useMutation(fn: unknown): (args: unknown) => unknown;
      declare const api: Record<string, Record<string, unknown>>;
      function parse(input: string): number { return ${control.expression}; }
      export function send(input: string) {
        const mutate = useMutation(api.nativeProof.send);
        const amount = parse(input);
        return mutate({ amount, knownBad: null });
      }`;
    const program = virtualProgram(new Map([
      [file, source], [path.join(parent, "lib.spoof.d.ts"), "export declare var Number: NumberConstructor;\n"],
    ]), { ...isolatedCompilerOptions, ...(control.name === "metadata mode remains unproven"
      ? { experimentalDecorators: true, emitDecoratorMetadata: true } : {}) });
    const extraction = extractClientCalls([file], "tsconfig.json", { program });
    expect(extraction.calls).toHaveLength(1);
    const call = extraction.calls[0];
    const payload = call.payload;
    if (payload?.kind !== "object") throw new Error("Literal payload shape was lost");
    expect(payload.fields.get("amount")?.node.kind).toBe(control.proven ? "scalar" : "assertion");
    const compared = compareNode(payload, validatorTree({ type: "object", value: {
      amount: { fieldType: { type: "number" }, optional: false },
    } }), "", { site: { identifier: call.identifier, file: call.file, line: call.line } });
    expect(compared.findings.some((finding) => finding.severity === "BREAKING" && finding.path === "knownBad")).toBe(true);
    expect(compared.findings.some((finding) => finding.severity === "TYPE_UNKNOWN" && finding.path === "amount")).toBe(!control.proven);
  }, 120_000);
});
