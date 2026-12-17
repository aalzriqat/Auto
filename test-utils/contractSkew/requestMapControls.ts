import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { expect } from "vitest";
import { extractClientCalls } from "../../scripts/contractSkew/clientPaths.mjs";
import { compareNode, validatorTree } from "../../scripts/contractSkew/contractTree.mjs";
import { virtualProgram } from "./clientPathsKit";

/**
 * SCRUM-711 native request-map proof controls, shared by the two test files that run them
 * (clientPaths.requestMap and clientPaths.requestMapEval). The direct-eval control builds its own
 * full-project program, so it runs in a file of its own instead of after the shared program.
 */
const picker = readFileSync("components/sales/wizard/hooks/usePickerAvailability.ts", "utf8").replace(/\r\n/g, "\n");
const replace = (from: string, to: string) => {
  expect(picker).toContain(from);
  return picker.replace(from, to);
};
const cases = [
  { name: "native", source: picker, extracts: true },
  { name: "native imported alias", source: replace('import { useMemo }', 'import { useMemo as nativeMemo }').replaceAll('useMemo(', 'nativeMemo('), extracts: true },
  { name: "shadowed request factory", source: replace('  const queries = useMemo', '  const other = { useMemo: (_factory: unknown, _deps: unknown) => ({}) };\n  const queries = other.useMemo').replace('}, [orgId, chunks]);', '}, []);'), extracts: false },
  { name: "async request factory", source: replace('const queries = useMemo((): RequestForQueries =>', 'const queries = useMemo(async (): Promise<RequestForQueries> =>'), extracts: false },
  { name: "async producer factory", source: replace('useMemo(() => chunkVehicleIds(vehicleIds)', 'useMemo(async () => chunkVehicleIds(vehicleIds)'), extracts: false },
  { name: "async tuple callback", source: replace('chunks.map((chunk, index) => [', 'chunks.map(async (chunk, index) => ['), extracts: false },
  { name: "spoofed default library", source: 'import { Object } from "./lib.spoof";\n' + picker, extracts: false },
  { name: "direct eval writer", source: replace('  const queries = useMemo', '  eval("chunks.map = () => []");\n  const queries = useMemo'), extracts: false },
  ...["map", "push", "slice"].map((method) => ({ name: `explicit prototype ${method} writer`, source: replace('  const queries = useMemo', `  Array.prototype.${method} = () => [];\n  const queries = useMemo`), extracts: false })),
  { name: "shadowed Object", source: replace('  const idsKey = vehicleIds.join', '  const Object = { fromEntries: (_entries: unknown) => ({}) };\n  const idsKey = vehicleIds.join'), extracts: false },
  { name: "claimed Object binding", source: replace('  const idsKey = vehicleIds.join', '  const Object = globalThis.injected as ObjectConstructor;\n  const idsKey = vehicleIds.join'), extracts: false },
  { name: "overridden map", source: replace('  const queries = useMemo', '  chunks.map = () => [];\n  const queries = useMemo'), extracts: false },
  { name: "overridden push", source: replace('  for (let i = 0;', '  chunks.push = () => 0;\n  for (let i = 0;'), extracts: false },
  { name: "extra writer", source: replace('  return chunks;', '  chunks[0] = [];\n  return chunks;'), extracts: false },
  { name: "array alias", source: replace('  return chunks;', '  const alias = chunks;\n  return alias;'), extracts: false },
  { name: "shorthand escape", source: replace('  return chunks;', '  globalThis.escapedChunks = { chunks };\n  return chunks;'), extracts: false },
  { name: "escaped closure", source: replace('  return chunks;', '  globalThis.releaseChunks = () => chunks;\n  return chunks;'), extracts: false },
  { name: "unknown return", source: replace('  return chunks;', '  return ids.length ? chunks : ids;'), extracts: false },
  { name: "unknown map callee", source: replace('      chunks.map((chunk, index)', '      chunks.flatMap((chunk, index)'), extracts: false },
  { name: "claimed receiver", source: replace('  const chunks = useMemo(() => chunkVehicleIds(vehicleIds), [idsKey]);', '  const chunks = vehicleIds as unknown as string[][];'), extracts: false },
  { name: "shadowed useMemo", source: replace('  const idsKey = vehicleIds.join', '  const useMemo = (_factory: unknown, _deps: unknown) => [];\n  const idsKey = vehicleIds.join'), extracts: false },
  { name: "consumer array callback parameter", source: replace('chunks.forEach((chunk, index) => {', 'chunks.forEach((chunk, index, whole) => { whole.length = 0;'), extracts: false },
  { name: "consumer outer capture", source: replace('chunks.forEach((chunk, index) => {', 'chunks.forEach((chunk, index) => { chunks.length = 0;'), extracts: false },
  { name: "opaque slice value", source: replace('chunks.push(unique.slice(i, i + size))', 'chunks.push((unique.slice = () => undefined, unique.slice(i, i + size)))'), extracts: true },
  { name: "opaque element projection", source: replace('vehicleIds: chunk as Id<"vehicles">[]', 'vehicleIds: chunk.slice(0) as Id<"vehicles">[]'), extracts: true },
  { name: "invalid literal neighbor", source: replace('args: { orgId, vehicleIds:', 'args: { unexpectedField: 7, orgId, vehicleIds:'), extracts: true },
  { name: "undefined args alternative", source: replace('args: { orgId, vehicleIds:', 'args: index ? undefined : { orgId, vehicleIds:'), extracts: true },
  { name: "invalid args alternative", source: replace('args: { orgId, vehicleIds:', 'args: index ? 42 : { orgId, vehicleIds:'), extracts: true },
  { name: "undefined tuple value", source: replace('        {\n          query:', '        index ? undefined : {\n          query:'), extracts: false },
];
const parent = path.resolve("components/__virtual_contract_controls__/picker");
const files = cases.map((_control, index) => path.join(parent, `control${index}.tsx`));
const spoof = path.join(parent, "lib.spoof.d.ts");
const sources = new Map([[spoof, "export declare const Object: ObjectConstructor;\n"],
  ...cases.map((control, index): [string, string] => [files[index], control.source])]);
let extracted: ReturnType<typeof extractClientCalls> | undefined;
let controlProgram: ts.Program | undefined;
const controls = () => {
  if (extracted) return extracted;
  const sharedFiles = files.filter((_file, index) => cases[index].name !== "direct eval writer");
  controlProgram = virtualProgram(new Map([...sources].filter(([file]) => file === spoof || sharedFiles.includes(file))));
  return extracted = extractClientCalls(sharedFiles, "tsconfig.json", { program: controlProgram });
};
export const indexedCases = cases.map((control, index) => ({ ...control, index }));
export type RequestMapControl = (typeof indexedCases)[number];
export const EVAL_CONTROL = "direct eval writer";
export { files, spoof, controls };
export const currentControlProgram = (): ts.Program | undefined => controlProgram;

/** The direct-eval control is extracted from a program of its own. */
export const evalControlExtraction = (control: RequestMapControl) =>
  extractClientCalls([files[control.index]], "tsconfig.json", {
    program: virtualProgram(new Map([[files[control.index], control.source]])),
  });

export function checkControl(control: RequestMapControl, extraction: ReturnType<typeof extractClientCalls>): void {
  const inFile = (file: string) => path.resolve(file) === files[control.index];
  const calls = extraction.calls.filter((call) => inFile(call.file) && call.identifier === "vehicleAvailability:pickerAvailability");
  expect(calls).toHaveLength(control.extracts ? 1 : 0);
  if (!control.extracts) {
    const source = ts.createSourceFile(files[control.index], control.source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const requestMap = ts.forEachChild(source, function find(node): ts.Expression | undefined {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "useQueries") {
        return node.arguments[0];
      }
      return ts.forEachChild(node, find);
    });
    if (!requestMap) throw new Error("Actual useQueries request map is unavailable");
    const at = source.getLineAndCharacterOfPosition(requestMap.getStart(source));
    const mapSiteId = `${path.relative(process.cwd(), files[control.index]).replaceAll("\\", "/")}:${at.line + 1}:${at.character + 1}`;
    expect(extraction.unresolvedBinders.filter((binder) => inFile(binder.file)).map(({ cause, mapSiteId }) => ({ cause, mapSiteId })))
      .toEqual([{ cause: "DYNAMIC_REQUEST_MAP", mapSiteId }]);
    return;
  }
  const payload = calls[0].payload;
  if (!payload) throw new Error("Request payload not measured");
  const compared = compareNode(payload, validatorTree({ type: "object", value: {
    orgId: { fieldType: { type: "any" }, optional: false },
    vehicleIds: { fieldType: { type: "array", value: { type: "id", tableName: "vehicles" } }, optional: false },
  } }), "", { site: { identifier: calls[0].identifier, file: calls[0].file, line: calls[0].line } });
  if (control.name.endsWith("args alternative")) {
    expect(payload.kind).toBe("variants");
    if (payload.kind !== "variants") throw new Error("Invalid payload alternative was erased");
    const expected = control.name.startsWith("undefined") ? undefined : 42;
    expect(payload.nodes.some((node) => node.kind === "literal" && node.values.has(expected))).toBe(true);
    expect(compared.findings.some((finding) => finding.severity === "BREAKING")).toBe(true);
    return;
  }
  expect(payload?.kind).toBe("object");
  if (payload?.kind !== "object") throw new Error("Request payload not measured");
  const vehicles = payload.fields.get("vehicleIds")?.node;
  expect(vehicles?.kind).toBe("assertion");
  if (vehicles?.kind !== "assertion") throw new Error("Actual picker assertion was erased");
  expect(vehicles.node.kind).toBe("opaqueValue");
  expect(compared.findings.some((finding) => finding.severity === "SHAPE_UNKNOWN" && finding.path === "vehicleIds")).toBe(true);
  if (control.name === "invalid literal neighbor") {
    expect(payload.fields.get("unexpectedField")?.node).toMatchObject({ kind: "literal", values: new Set([7]) });
    expect(compared.findings.some((finding) => finding.severity === "BREAKING" && finding.path === "unexpectedField")).toBe(true);
  }
}
