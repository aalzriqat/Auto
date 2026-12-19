import { readFileSync } from "node:fs";
import { extractClientCalls } from "../../scripts/contractSkew/clientPaths.mjs";

/**
 * Direct tests for the extractor.
 *
 * ⚠️ These exist because `clientPaths.mjs` had NO unit tests while the rest of
 * the detector had twenty. A syntax error in it survived a fully green suite —
 * the tests imported `compare.mjs` and `specIndex.mjs` and never loaded the
 * file doing the hardest work. Coverage that stops at the easy modules is the
 * same false assurance this whole ticket is about.
 *
 * Each case pins a defect that only a whole-repo run exposed.
 */
export type Node = {
  kind: string;
  fields?: Map<string, { node: Node; provenance: string }>;
  element?: Node;
  keysComplete?: boolean;
  values?: Set<unknown>;
  nodes?: Node[];
  effect?: "TYPE_CLAIM" | "NON_NULL_ERASURE";
  node?: Node;
  empty?: boolean;
  type?: string;
};
export type Call = {
  identifier: string;
  file?: string;
  line: number;
  payload: Node | null;
  skipped?: boolean;
  unknowns: string[];
  casts: string[];
  via?: string;
};

/**
 * ⚠️ PATHS ARE A READING OF THE TREE, NOT THE TREE.
 *
 * The extractor now emits a structure; these helpers flatten it so the
 * assertions stay as readable as they were against the old path map. Producing
 * the path here rather than in the extractor is the point of the redesign — the
 * comparator never sees these strings.
 */
export const pathsOf = (node: Node | null | undefined, prefix = ""): string[] => {
  if (!node) return [];
  if (node.kind === "assertion") return pathsOf(node.node, prefix);
  if (node.kind === "object" && node.fields) {
    return [...node.fields].flatMap(([name, entry]) => {
      const at = prefix ? `${prefix}.${name}` : name;
      return [at, ...pathsOf(entry.node, at)];
    });
  }
  if (node.kind === "array") return pathsOf(node.element, `${prefix}[*]`);
  return [];
};

/** The field entry a dotted/bracketed path names, or undefined. */
export const entryAt = (node: Node | null | undefined, path: string) => {
  let cur: Node | undefined = node ?? undefined;
  let entry: { node: Node; provenance: string } | undefined;
  for (const part of path.split(".")) {
    while (cur?.kind === "assertion") cur = cur.node;
    const name = part.replace(/(\[\*\])+$/, "");
    const arrays = (part.length - name.length) / 3;
    if (!cur || cur.kind !== "object" || !cur.fields) return undefined;
    entry = cur.fields.get(name);
    if (!entry) return undefined;
    cur = entry.node;
    for (let i = 0; i < arrays; i += 1) {
      while (cur?.kind === "assertion") cur = cur.node;
      cur = cur?.kind === "array" ? cur.element : undefined;
    }
  }
  return entry;
};

export const FIXTURE = "scripts/contractSkew/__fixtures__/clientCases.tsx";

/** 1-based line of the first fixture line containing `needle`. */
export const lineOf = (needle: string) =>
  readFileSync(FIXTURE, "utf8").split(/\r?\n/).findIndex((l) => l.includes(needle)) + 1;

let cached: Call[] | null = null;
export function calls(): Call[] {
  if (!cached) {
    cached = extractClientCalls([FIXTURE], "tsconfig.json").calls as unknown as Call[];
  }
  return cached;
}
export const forFn = (identifier: string) => calls().filter((c) => c.identifier === identifier);
