/**
 * SCRUM-1126. Derives, with the TypeScript compiler (not a regex), the conditions
 * each registered function in convex/websites.ts evaluates: who may call it, which
 * rows it must prove are the caller's, which plan gate refuses it, which rate
 * limits and Turnstile check stand in front of it, which paid registrar calls sit
 * behind it, and which document fields its branches read.
 *
 * The walk starts at the registration and follows every function the door calls
 * inside the website module family: the entry file and everything under
 * convex/utils/<entry name>/. A handler that is only `(ctx, args) => xHandler(ctx, args)`
 * (the SCRUM-1125 split) is therefore read through its imported body. Shared
 * platform helpers outside the family (tenancy, audit log, plan gates) are named
 * primitives and are not entered. A call into the family that cannot be resolved
 * is reported in `unresolved`, so an empty fact set never passes silently.
 *
 * The permission cross product and its census are built from this output, so a
 * new door or a changed condition cannot slip past them by being left off a
 * hand-written list.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { PERMISSIONS } from "../convex/utils/permissions";

export type DoorFacts = {
  door: string;
  /** The registration wrapper: query, mutation, action, internalQuery, internalMutation ... */
  kind: string;
  /** One entry per requireTenantAuth call, each holding that call's permission values. */
  permissions: string[][];
  /** Tables named in requireOwnedRow calls (a caller-supplied row id proven to belong to the org). */
  ownedRows: string[];
  /** "require:<gate>" for requireFeature / requirePlanFeature, "has:<gate>" for hasPlanFeature. */
  planGates: string[];
  /** Rate limit names, from rateLimiter.limit calls and from helpers that wrap it. */
  rateLimits: string[];
  /** True when the door reaches the Cloudflare Turnstile siteverify check. */
  turnstile: boolean;
  /** domainRegistrarService methods the door calls (paid provider boundary). */
  registrar: string[];
  /** Other registered functions this door runs through ctx.runMutation / runQuery / runAction. */
  internalCalls: string[];
  /** Every comparison of an orgId against another org id (the in-body tenancy conditions). */
  orgGuards: string[];
  /** Every document or result property a branch condition reads (not `args.*`): the state axes. */
  stateGuards: string[];
  /**
   * Every table read through ctx.db.query, as "table:index[equality terms]" or "table:unindexed".
   * A term named orgId or websiteSettingsId binds the read to one dealership; the census requires
   * every read to be covered by a behaviour test per door or exempted with a reason.
   */
  scopedReads: string[];
  /** Calls into the website module family whose body could not be found. Must always be empty. */
  unresolved: string[];
};

const permissionValues: Record<string, string> = PERMISSIONS;
const PRIMITIVES = new Set(["requireTenantAuth", "requireOwnedRow", "requireFeature", "requirePlanFeature", "hasPlanFeature"]);
const PREDICATE_METHODS = new Set(["filter", "find", "some", "every", "findIndex", "findLast"]);
const PURE_CHAIN = /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)+$/;

function textOf(node: ts.Node, sf: ts.SourceFile): string {
  return node.getText(sf).replace(/\s+/g, " ").trim();
}

function stringLiteralOf(node: ts.Node | undefined): string | undefined {
  return node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : undefined;
}

function pushUnique<T>(list: T[], value: T) {
  if (!list.some((existing) => JSON.stringify(existing) === JSON.stringify(value))) list.push(value);
}

type Fn = { name: string; module: Module; params: string[]; body: ts.Node };
type ImportRef = { file: string | undefined; name: string; specifier: string; unsupported?: "namespace" | "default" };
type Module = { file: string; sf: ts.SourceFile; fns: Map<string, Fn>; imports: Map<string, ImportRef> };

function resolveRelative(from: string, specifier: string): string | undefined {
  const target = path.resolve(path.dirname(from), specifier.replace(/\.js$/, ""));
  return [`${target}.ts`, path.join(target, "index.ts")].find((candidate) => existsSync(candidate));
}

function loadModule(file: string, cache: Map<string, Module>, sources?: Map<string, string>): Module {
  const cached = cache.get(file);
  if (cached) return cached;
  const text = sources?.get(file) ?? readFileSync(file, "utf8");
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TS);
  const mod: Module = { file, sf, fns: new Map(), imports: new Map() };
  cache.set(file, mod);
  for (const statement of sf.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const specifier = statement.moduleSpecifier.text;
      const clause = statement.importClause;
      const bindings = clause?.namedBindings;
      if (!specifier.startsWith(".") || !clause || clause.isTypeOnly) continue;
      if (clause.name) {
        mod.imports.set(clause.name.text, { file: resolveRelative(file, specifier), name: "default", specifier, unsupported: "default" });
      }
      if (bindings && ts.isNamespaceImport(bindings)) {
        mod.imports.set(bindings.name.text, { file: resolveRelative(file, specifier), name: "*", specifier, unsupported: "namespace" });
      }
      if (!bindings || !ts.isNamedImports(bindings)) continue;
      for (const element of bindings.elements) {
        if (element.isTypeOnly) continue;
        mod.imports.set(element.name.text, {
          file: resolveRelative(file, specifier),
          name: (element.propertyName ?? element.name).text,
          specifier,
        });
      }
    } else if (ts.isFunctionDeclaration(statement) && statement.name && statement.body) {
      mod.fns.set(statement.name.text, {
        name: statement.name.text,
        module: mod,
        params: statement.parameters.map((p) => p.name.getText(sf)),
        body: statement.body,
      });
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        const init = declaration.initializer;
        if (ts.isIdentifier(declaration.name) && init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) {
          mod.fns.set(declaration.name.text, {
            name: declaration.name.text,
            module: mod,
            params: init.parameters.map((p) => p.name.getText(sf)),
            body: init.body,
          });
        }
      }
    }
  }
  return mod;
}

/** The registered functions: `export const x = wrapper({ ..., handler })`. */
function collectDoors(sf: ts.SourceFile): Array<{ door: string; kind: string; node: ts.CallExpression }> {
  const doors: Array<{ door: string; kind: string; node: ts.CallExpression }> = [];
  for (const statement of sf.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    if (!statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
    for (const declaration of statement.declarationList.declarations) {
      const init = declaration.initializer;
      if (!ts.isIdentifier(declaration.name) || !init || !ts.isCallExpression(init) || !ts.isIdentifier(init.expression)) continue;
      const config = init.arguments[0];
      const hasHandler =
        config !== undefined &&
        ts.isObjectLiteralExpression(config) &&
        config.properties.some((p) => p.name !== undefined && p.name.getText(sf) === "handler");
      if (hasHandler) doors.push({ door: declaration.name.text, kind: init.expression.text, node: init });
    }
  }
  return doors;
}

function permissionOf(element: ts.Expression, sf: ts.SourceFile): string {
  if (ts.isPropertyAccessExpression(element) && element.expression.getText(sf) === "PERMISSIONS") {
    return permissionValues[element.name.text] ?? `?unknown PERMISSIONS.${element.name.text}`;
  }
  return `?${textOf(element, sf)}`;
}

function isOrgIdOperand(node: ts.Node, sf: ts.SourceFile): boolean {
  return /(^|\.)orgId$/.test(textOf(node, sf));
}

function factsFor(door: string, kind: string, root: ts.Node, entry: Module, cache: Map<string, Module>, sources?: Map<string, string>): DoorFacts {
  const facts: DoorFacts = {
    door,
    kind,
    permissions: [],
    ownedRows: [],
    planGates: [],
    rateLimits: [],
    turnstile: false,
    registrar: [],
    internalCalls: [],
    orgGuards: [],
    stateGuards: [],
    scopedReads: [],
    unresolved: [],
  };
  const family = path.join(path.dirname(entry.file), "utils", path.basename(entry.file, ".ts"));
  const inFamily = (file: string) => file === entry.file || file.startsWith(family + path.sep);
  const visited = new Set<string>();
  /** name -> what a bare read of it means ("membership", or "doc.field" for a destructured field). */
  const documentLocals = new Map<string, string>();
  const recordLocals = (node: ts.Node, sf: ts.SourceFile): void => {
    if (!ts.isVariableDeclaration(node) || !node.initializer) return;
    const init = textOf(node.initializer, sf).replace(/^await /, "").replace(/\?\./g, ".");
    const fromDb = /\bctx\.(db|run(Query|Mutation))\b/.test(init);
    if (ts.isIdentifier(node.name)) {
      if (fromDb) documentLocals.set(node.name.text, node.name.text);
    } else if (ts.isObjectBindingPattern(node.name)) {
      const plain = PURE_CHAIN.test(init) || /^[A-Za-z_$][\w$]*$/.test(init);
      const source = plain ? init : fromDb ? "(row)" : undefined;
      if (source === undefined || /^(args|ctx)\b/.test(source)) return;
      for (const element of node.name.elements) {
        if (ts.isIdentifier(element.name)) {
          documentLocals.set(element.name.text, `${source}.${element.propertyName ? element.propertyName.getText(sf) : element.name.text}`);
        }
      }
    }
  };

  /** ctx.db.query("t") chains: each is one fact, "t:index[eq terms]" or "t:unindexed". */
  const recordRead = (node: ts.Node, sf: ts.SourceFile): void => {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
    const method = node.expression.name.text;
    const isDbQuery = (call: ts.CallExpression): boolean =>
      ts.isPropertyAccessExpression(call.expression) &&
      call.expression.name.text === "query" &&
      /\bdb$/.test(textOf(call.expression.expression, sf));
    const tableOf = (chain: ts.Expression): string | undefined => {
      let current: ts.Expression = chain;
      while (ts.isCallExpression(current) && ts.isPropertyAccessExpression(current.expression)) {
        if (isDbQuery(current)) return stringLiteralOf(current.arguments[0]) ?? `?${textOf(current, sf)}`;
        current = current.expression.expression;
      }
      return undefined;
    };
    if (method === "withIndex") {
      const table = tableOf(node.expression.expression);
      if (table === undefined) return;
      const terms: string[] = [];
      const collect = (n: ts.Node): void => {
        if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "eq") {
          terms.push(stringLiteralOf(n.arguments[0]) ?? "?");
        }
        ts.forEachChild(n, collect);
      };
      if (node.arguments[1]) collect(node.arguments[1]);
      pushUnique(facts.scopedReads, `${table}:${stringLiteralOf(node.arguments[0]) ?? "?"}[${terms.sort().join(",")}]`);
    } else if (isDbQuery(node)) {
      // Unindexed unless a withIndex follows in the same chain.
      let outer: ts.Node = node;
      let indexed = false;
      while (outer.parent && ts.isPropertyAccessExpression(outer.parent) && outer.parent.parent && ts.isCallExpression(outer.parent.parent)) {
        if (outer.parent.name.text === "withIndex") indexed = true;
        outer = outer.parent.parent;
      }
      if (!indexed) pushUnique(facts.scopedReads, `${stringLiteralOf(node.arguments[0]) ?? "?"}:unindexed`);
    }
  };

  /** Every property a condition reads. The receiver of a method call is a read; the method name is not. */
  const readsIn = (condition: ts.Node, sf: ts.SourceFile): void => {
    if (ts.isIdentifier(condition)) {
      // A bare identifier is a read only when it names a document: a local bound from ctx.db,
      // or a name destructured out of one.
      const origin = documentLocals.get(condition.text);
      if (origin) pushUnique(facts.stateGuards, origin);
      return;
    }
    if (ts.isElementAccessExpression(condition)) {
      const text = textOf(condition, sf).replace(/\?\./g, ".");
      if (!/^(args|ctx)\b/.test(text)) pushUnique(facts.stateGuards, text);
      readsIn(condition.expression, sf);
      readsIn(condition.argumentExpression, sf);
      return;
    }
    if (ts.isPropertyAccessExpression(condition)) {
      const text = textOf(condition, sf).replace(/\?\./g, ".");
      if (PURE_CHAIN.test(text)) {
        // `args.*` is the caller's input and `ctx.*` is the platform handle: neither is document state.
        if (!text.startsWith("args.") && !text.startsWith("ctx.")) pushUnique(facts.stateGuards, text);
        return;
      }
    }
    if (ts.isCallExpression(condition) && ts.isPropertyAccessExpression(condition.expression)) {
      readsIn(condition.expression.expression, sf);
      condition.arguments.forEach((argument) => readsIn(argument, sf));
      return;
    }
    ts.forEachChild(condition, (child) => readsIn(child, sf));
  };

  const walkFunction = (fn: Fn): void => {
    const key = `${fn.module.file}#${fn.name}`;
    if (visited.has(key)) return;
    visited.add(key);
    visit(fn.body, fn.module);
  };

  const follow = (name: string, mod: Module, call: ts.CallExpression | undefined): void => {
    if (PRIMITIVES.has(name)) return;
    const local = mod.fns.get(name);
    const imported = mod.imports.get(name);
    let helper: Fn | undefined = local;
    if (!helper && imported?.unsupported) {
      if ((imported.file && inFamily(imported.file)) || (!imported.file && path.resolve(path.dirname(mod.file), imported.specifier).startsWith(family + path.sep))) {
        pushUnique(facts.unresolved, `${name}: ${imported.unsupported} import from ${imported.specifier} is not followed`);
      }
    } else if (!helper && imported) {
      if (imported.file && inFamily(imported.file)) {
        helper = loadModule(imported.file, cache, sources).fns.get(imported.name);
        if (!helper) pushUnique(facts.unresolved, `${name} not found in ${imported.specifier}`);
      } else if (!imported.file && path.resolve(path.dirname(mod.file), imported.specifier).startsWith(family + path.sep)) {
        pushUnique(facts.unresolved, `${name}: ${imported.specifier} does not exist`);
      }
    }
    if (!helper) return;
    if (call) {
      // A helper that wraps rateLimiter.limit(ctx, <param>, ...) takes the limit's
      // name from its caller, so the name is the literal at that argument position.
      const forwarded = rateLimitNameParameter(helper);
      if (forwarded !== undefined) {
        const limitName = stringLiteralOf(call.arguments[forwarded]);
        if (limitName !== undefined) pushUnique(facts.rateLimits, limitName);
      }
    }
    if (helper.body.getText().includes("challenges.cloudflare.com/turnstile")) facts.turnstile = true;
    walkFunction(helper);
  };

  const visit = (node: ts.Node, mod: Module): void => {
    const sf = mod.sf;
    recordLocals(node, sf);
    recordRead(node, sf);
    if (ts.isIfStatement(node) || ts.isWhileStatement(node) || ts.isDoStatement(node)) readsIn(node.expression, sf);
    if (ts.isConditionalExpression(node)) readsIn(node.condition, sf);
    if (ts.isForStatement(node) && node.condition) readsIn(node.condition, sf);
    if (ts.isSwitchStatement(node)) readsIn(node.expression, sf);
    if (ts.isCaseClause(node)) readsIn(node.expression, sf);
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      if (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) {
        readsIn(node.left, sf);
      }
      if (
        (op === ts.SyntaxKind.ExclamationEqualsEqualsToken || op === ts.SyntaxKind.EqualsEqualsEqualsToken) &&
        (isOrgIdOperand(node.left, sf) || isOrgIdOperand(node.right, sf))
      ) {
        pushUnique(facts.orgGuards, textOf(node, sf));
      }
    }
    if (ts.isPropertyAssignment(node) && node.name.getText(sf) === "handler" && ts.isIdentifier(node.initializer)) {
      follow(node.initializer.text, mod, undefined);
    }
    if (ts.isCallExpression(node)) inspectCall(node, mod);
    ts.forEachChild(node, (child) => visit(child, mod));
  };

  const inspectCall = (call: ts.CallExpression, mod: Module): void => {
    const sf = mod.sf;
    const callee = call.expression;
    const calleeText = textOf(callee, sf);
    const args = call.arguments;

    if (ts.isPropertyAccessExpression(callee) && PREDICATE_METHODS.has(callee.name.text)) {
      const predicate = args[0];
      if (predicate && (ts.isArrowFunction(predicate) || ts.isFunctionExpression(predicate))) readsIn(predicate.body, sf);
    }

    if (calleeText === "requireTenantAuth") {
      const list = args[2];
      if (list === undefined) pushUnique(facts.permissions, []);
      else if (ts.isArrayLiteralExpression(list)) {
        pushUnique(facts.permissions, list.elements.map((element) => permissionOf(element, sf)));
      } else pushUnique(facts.permissions, [`?${textOf(list, sf)}`]);
    } else if (calleeText === "requireOwnedRow") {
      pushUnique(facts.ownedRows, stringLiteralOf(args[2]) ?? `?${args[2] ? textOf(args[2], sf) : ""}`);
    } else if (calleeText === "requireFeature" || calleeText === "requirePlanFeature") {
      pushUnique(facts.planGates, `require:${stringLiteralOf(args[2]) ?? "?"}`);
    } else if (calleeText === "hasPlanFeature") {
      pushUnique(facts.planGates, `has:${stringLiteralOf(args[2]) ?? "?"}`);
    } else if (calleeText === "rateLimiter.limit") {
      const name = stringLiteralOf(args[1]);
      if (name !== undefined) pushUnique(facts.rateLimits, name);
    } else if (/^domainRegistrarService\.\w+$/.test(calleeText)) {
      pushUnique(facts.registrar, calleeText.split(".")[1]);
    } else if (/^ctx\.run(Mutation|Query|Action)$/.test(calleeText) && args[0]) {
      pushUnique(facts.internalCalls, textOf(args[0], sf).replace(/^internal\.websites\./, ""));
    }

    if (ts.isIdentifier(callee)) follow(callee.text, mod, call);
    // `ns.fn(...)` on a namespace import cannot be followed to one body: report it.
    else if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && mod.imports.get(callee.expression.text)?.unsupported === "namespace") {
      follow(callee.expression.text, mod, call);
    }
  };

  const rateLimitNameParameter = (helper: Fn): number | undefined => {
    let index: number | undefined;
    const scan = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && textOf(node.expression, helper.module.sf) === "rateLimiter.limit") {
        const nameArg = node.arguments[1];
        if (nameArg && ts.isIdentifier(nameArg)) {
          const position = helper.params.indexOf(nameArg.text);
          if (position >= 0) index = position;
        }
      }
      ts.forEachChild(node, scan);
    };
    scan(helper.body);
    return index;
  };

  visit(root, entry);
  return facts;
}

/**
 * Door facts for a registration file. `sources` lets a test supply file contents
 * (keyed by absolute path) for modules that are not on disk.
 */
export function extractWebsiteDoorFacts(entryFile: string, sources?: Map<string, string>): DoorFacts[] {
  const cache = new Map<string, Module>();
  const entry = loadModule(path.resolve(entryFile), cache, sources);
  return collectDoors(entry.sf).map(({ door, kind, node }) => factsFor(door, kind, node, entry, cache, sources));
}
