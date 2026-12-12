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
import path from "node:path";
import ts from "typescript";
import { PERMISSIONS } from "../convex/utils/permissions";
import { familyFunction, loadModule, pushUnique, stringLiteralOf, textOf, unwrap, type Fn, type ImportRef, type Module } from "./websiteDoorModules";
import { PLATFORM_DATA, PLATFORM_PRIMITIVES } from "./websiteDoorPlatform";
import { orderOf } from "./websiteDoorOrder";
import { indexEqualities, type Callee } from "./websiteDoorDbOps";
import { analyseCtx, type CtxUnit } from "./websiteDoorCtx";
import { createDoorProgram, registerProgram, type DoorProgram } from "./websiteDoorProgram";
import { optionalArgsOf } from "./websiteDoorRegistrations";
import { chainText, collectDoors, rootIdentifier } from "./websiteDoorSyntax";

export { PLATFORM_DATA, PLATFORM_PRIMITIVES };
export { unlistedRegistrations } from "./websiteDoorRegistrations";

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
  /**
   * Every database access by id the door runs, with where the id comes from. A get reads "<id> [org|owned|compared|unproven]";
   * a write reads "<patch|replace|delete> <id> [org|owned|compared|row|param|unproven]" and an insert
   * "insert <table> [orgId=<the org the new row is filed under>]". An unproven fact needs a reason in the door table.
   */
  dbGets: string[];
  /**
   * Every organisation a helper or platform primitive is handed, as "<expression> [args|param|row|host]": the door's own
   * args.orgId, a helper's own organisation parameter, the orgId of a row read under org scope, or of the row the public
   * host resolved to. An organisation that traces to none of them is reported in `unresolved` instead (round 6, B2).
   */
  orgArgs: string[];
  /** The arguments the door's validator marks optional, read through the checker (round 6, V1). */
  optionalArgs: string[];
  /**
   * One label per top-level statement of the handler, in order, after following a handler that only
   * delegates and after entering a lone try block: pure (argument normalisation, no ctx), auth,
   * plan, turnstile, rate, effect (touches ctx), control (if/return/throw with no ctx), nested-*
   * (a check hidden inside a compound statement), catch-effect (ctx used in a catch or finally).
   */
  order: string[];
  /** Calls into the website module family whose body could not be found. Must always be empty. */
  unresolved: string[];
};

const permissionValues: Record<string, string> = PERMISSIONS;
const PRIMITIVES = new Set(["requireTenantAuth", "requireOwnedRow", "requireFeature", "requirePlanFeature", "hasPlanFeature"]);
const PREDICATE_METHODS = new Set(["filter", "find", "some", "every", "findIndex", "findLast"]);
const PURE_CHAIN = /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)+$/;

function permissionOf(element: ts.Expression, sf: ts.SourceFile): string {
  if (ts.isPropertyAccessExpression(element) && element.expression.getText(sf) === "PERMISSIONS") {
    return permissionValues[element.name.text] ?? `?unknown PERMISSIONS.${element.name.text}`;
  }
  return `?${textOf(element, sf)}`;
}

function isOrgIdOperand(node: ts.Node, sf: ts.SourceFile): boolean {
  return /(^|\.)orgId$/.test(textOf(node, sf));
}

// Statement order (ADR (a)) lives in websiteDoorOrder.ts.
export { authFirstProblems } from "./websiteDoorOrder";

/** Names of the registered Convex functions (public or internal) a loaded module exports. */
type Registration = { name: string; visibility: "public" | "internal"; type: "query" | "mutation" | "action" | "httpAction" };

export function registeredFunctions(moduleExports: Record<string, unknown>): Registration[] {
  const found: Registration[] = [];
  for (const [name, value] of Object.entries(moduleExports)) {
    if (typeof value !== "function") continue;
    const flags = value as unknown as Record<string, unknown>;
    if (flags.isHttp === true) {
      found.push({ name, visibility: "public", type: "httpAction" });
      continue;
    }
    const type = flags.isQuery ? "query" : flags.isMutation ? "mutation" : flags.isAction ? "action" : undefined;
    const visibility = flags.isPublic ? "public" : flags.isInternal ? "internal" : undefined;
    if (type && visibility) found.push({ name, visibility, type });
  }
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

/** The registration wrapper's name as a visibility and type: `internalMutation` -> internal mutation. */
export function classOfKind(kind: string): { visibility: "public" | "internal"; type: string } {
  const internal = kind.startsWith("internal");
  const bare = internal ? kind.slice("internal".length) : kind;
  return { visibility: internal ? "internal" : "public", type: bare.charAt(0).toLowerCase() + bare.slice(1) };
}

function factsFor(door: string, kind: string, root: ts.Node, entry: Module, cache: Map<string, Module>, doorProgram: DoorProgram, sources?: Map<string, string>): DoorFacts {
  const { checker } = doorProgram;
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
    dbGets: [],
    orgArgs: [],
    optionalArgs: [],
    order: [],
    unresolved: [],
  };
  const family = path.join(path.dirname(entry.file), "utils", path.basename(entry.file, ".ts"));
  // The public projection is read by publish and preview and holds five tenant-scoped reads: it is the family's, not a primitive (SCRUM-1126 round 4, B2).
  const projectionFile = path.join(path.dirname(entry.file), "websiteProjection.ts");
  const inFamily = (file: string) => file === entry.file || file === projectionFile || file.startsWith(family + path.sep);
  const visited = new Map<string, Fn>();
  /** Door handlers written inline in the registration, and handlers the door delegates to by name. */
  const inlineHandlers: ts.SignatureDeclaration[] = [];
  const delegatedHandlers = new Set<ts.SignatureDeclaration>();
  /** `ctx.db.query(...)` calls the allowlist pass found; the read census starts from these. */
  let queryCalls = new Set<ts.CallExpression>();
  let orgOf: ReturnType<typeof analyseCtx>["orgOf"] = () => undefined;
  let settingsOf: ReturnType<typeof analyseCtx>["settingsOf"] = () => false;
  /** name -> what a bare read of it means ("membership", or "doc.field" for a destructured field). */
  const documentLocals = new Map<string, string>();
  /** `s.status` where `const s = settings` reads as `settings.status`: aliases and casts do not rename a branch. */
  const canonicalChain = (chain: string): string => {
    const root = chain.split(/[.[]/)[0];
    const origin = documentLocals.get(root);
    return origin && origin !== root ? origin + chain.slice(root.length) : chain;
  };
  /** name -> the expression a local was initialised from, when that is a comparison, a logical test or a call. */
  const derivedConditions = new Map<string, ts.Expression>();
  const readingDerived = new Set<string>();
  const isBooleanish = (expression: ts.Expression): boolean => {
    const e = unwrap(expression);
    if (ts.isPrefixUnaryExpression(e)) return e.operator === ts.SyntaxKind.ExclamationToken;
    if (!ts.isBinaryExpression(e)) return false;
    return [
      ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken,
      ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken,
      ts.SyntaxKind.LessThanToken, ts.SyntaxKind.LessThanEqualsToken, ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.GreaterThanEqualsToken,
    ].includes(e.operatorToken.kind);
  };
  const recordLocals = (node: ts.Node, sf: ts.SourceFile): void => {
    if (!ts.isVariableDeclaration(node) || !node.initializer) return;
    const value = unwrap(node.initializer);
    const init = textOf(value, sf).replace(/\?\./g, ".");
    const fromDb = /\bctx\.(db|run(Query|Mutation))\b/.test(init);
    const chain = chainText(value, sf);
    const root = chain?.split(/[.[]/)[0];
    const fromDocument = chain !== undefined && root !== undefined && documentLocals.has(root);
    // `const settings = await requireWebsiteSettings(ctx, orgId)`: a helper given ctx returns a document too.
    const fromHelper =
      ts.isCallExpression(value) &&
      ts.isIdentifier(value.expression) &&
      !PRIMITIVES.has(value.expression.text) &&
      value.arguments[0] !== undefined &&
      value.arguments[0].getText(sf) === "ctx";
    if (ts.isIdentifier(node.name)) {
      // `const blocked = row.status !== "active"; if (blocked) ...`: the stored comparison is still the branch.
      if (!fromDb && !fromHelper && (isBooleanish(value) || ts.isCallExpression(value) || ts.isConditionalExpression(value))) derivedConditions.set(node.name.text, value);
      if (fromDb || fromHelper) documentLocals.set(node.name.text, node.name.text);
      else if (fromDocument) documentLocals.set(node.name.text, canonicalChain(chain));
    } else if (ts.isObjectBindingPattern(node.name)) {
      const source = chain !== undefined ? canonicalChain(chain) : fromDb ? "(row)" : undefined;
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
    const isDbQuery = (call: ts.CallExpression): boolean => queryCalls.has(call);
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
      const equalities = indexEqualities(node);
      if (!equalities) pushUnique(facts.unresolved, `read of ${table}: unresolved index callback`);
      for (const condition of equalities ?? []) {
        const term = stringLiteralOf(condition.arguments[0]);
        const bound = condition.arguments[1];
        terms.push(term ?? "?");
        if (term === "websiteSettingsId" && (!bound || !settingsOf(bound, condition))) {
          pushUnique(facts.unresolved, `read of ${table}: the websiteSettingsId term does not trace to the website settings`);
        }
        if (term === "orgId" && (!bound || !orgOf(bound, condition))) {
          const value = bound ? textOf(bound, sf) : "(missing)";
          pushUnique(facts.unresolved, `read of ${table}: the orgId term is bound to \`${value}\`, not to the org itself`);
        }
      }
      // A `.filter(...)` chained after the index narrows the read by something the index terms do not show.
      let outer: ts.Node = node;
      let filtered = false;
      while (outer.parent && ts.isPropertyAccessExpression(outer.parent) && outer.parent.parent && ts.isCallExpression(outer.parent.parent)) {
        if (outer.parent.name.text === "filter") filtered = true;
        outer = outer.parent.parent;
      }
      pushUnique(facts.scopedReads, `${table}:${stringLiteralOf(node.arguments[0]) ?? "?"}[${terms.sort().join(",")}]${filtered ? "+filter" : ""}`);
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
      const derived = derivedConditions.get(condition.text);
      if (derived && !readingDerived.has(condition.text)) {
        readingDerived.add(condition.text);
        readsIn(derived, sf);
        readingDerived.delete(condition.text);
      }
      return;
    }
    if (ts.isElementAccessExpression(condition)) {
      const base = chainText(condition.expression, sf);
      const text = base === undefined ? textOf(condition, sf).replace(/\?\./g, ".") : canonicalChain(`${base}[${textOf(condition.argumentExpression, sf)}]`);
      if (!/^(args|ctx)\b/.test(text)) pushUnique(facts.stateGuards, text);
      readsIn(condition.expression, sf);
      readsIn(condition.argumentExpression, sf);
      return;
    }
    if (ts.isPropertyAccessExpression(condition)) {
      // A cast or parenthesis does not hide the read: `(settings as any).verified` is `settings.verified`.
      const chain = chainText(condition, sf);
      const text = chain === undefined ? textOf(condition, sf).replace(/\?\./g, ".") : canonicalChain(chain);
      if (chain !== undefined || PURE_CHAIN.test(text)) {
        // `args.*` is the caller's input and `ctx.*` is the platform handle: neither is document state.
        // `args.*` is the caller's input: a branch on it is still a branch that changes what a door does (B5), so it is a fact too.
        if (!text.startsWith("ctx.")) pushUnique(facts.stateGuards, text);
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
    visited.set(key, fn);
    visit(fn.body, fn.module);
  };

  const entryDir = path.dirname(entry.file);
  /** "<module path under the entry's folder>#<name>", the key of PLATFORM_PRIMITIVES. */
  const primitiveKey = (mod: Module, imported: ImportRef): string =>
    `${path.relative(entryDir, path.resolve(path.dirname(mod.file), imported.specifier)).split(path.sep).join("/")}#${imported.name}`;

  const lookupFn = (reference: ts.Identifier) => familyFunction(reference, checker, cache, inFamily, sources);

  /** `byName` is a function passed as a value: followed only when it is a function of the family, never reported. */
  const follow = (reference: ts.Identifier, mod: Module, call: ts.CallExpression | undefined, byName = false): void => {
    const name = reference.text;
    const local = mod.fns.get(name);
    const imported = mod.imports.get(name);
    // A function declared in the family under a primitive's name is the door's own code, not the platform's.
    if (byName) {
      const target = lookupFn(reference);
      if (target) walkFunction(target);
      return;
    }
    if (PRIMITIVES.has(name) && local) pushUnique(facts.unresolved, `${name}: a local function shadows the platform primitive of the same name`);
    const helper = lookupFn(reference);
    if (imported && (!helper || imported.unsupported)) {
      const specifierPath = path.resolve(path.dirname(mod.file), imported.specifier);
      const insideFamily = (imported.file && inFamily(imported.file)) || specifierPath.startsWith(family + path.sep) || specifierPath === projectionFile.replace(/\.ts$/, "");
      if (imported.unsupported) {
        // A namespace or default import hides which function runs, wherever it comes from.
        if (!PLATFORM_PRIMITIVES[primitiveKey(mod, imported)]) {
          pushUnique(facts.unresolved, `${name}: ${imported.unsupported} import from ${imported.specifier} is not followed`);
        }
      } else if (insideFamily) {
        if (imported.file) {
          const target = loadModule(imported.file, cache, sources);
          if (!helper && !target.consts.has(imported.name)) pushUnique(facts.unresolved, `${name} not found in ${imported.specifier}`);
        } else pushUnique(facts.unresolved, `${name}: ${imported.specifier} does not exist`);
      } else if (!PLATFORM_PRIMITIVES[primitiveKey(mod, imported)]) {
        // Outside the family and not a named platform primitive: nothing says it is safe to skip.
        pushUnique(facts.unresolved, `${name}: ${primitiveKey(mod, imported)} is outside the website modules and is not a listed platform primitive`);
      }
    }
    if (!helper) {
      if (local) pushUnique(facts.unresolved, `${name}: the local helper binding does not identify a fixed function body`);
      return;
    }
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

  /** An import that is data (a constant), not code: reading it as a value hides nothing. */
  const isDataImport = (mod: Module, imported: ImportRef): boolean => {
    if (imported.unsupported) return false;
    if (PLATFORM_DATA.has(primitiveKey(mod, imported))) return true;
    return imported.file !== undefined && inFamily(imported.file) && loadModule(imported.file, cache, sources).consts.has(imported.name);
  };

  /**
   * A family function, an imported function or a namespace binding may be named only as a direct callee
   * or as a direct call argument. Anything else (`const f = helper`, `{ x: helper }`, `(c ? a : b)(ctx)`,
   * `const { h } = ns`, a return value) hides which function runs, so it is reported.
   */
  const checkValueUse = (id: ts.Identifier, mod: Module): void => {
    const local = mod.fns.get(id.text);
    const imported = mod.imports.get(id.text);
    if (!local && !imported) return;
    const parent = id.parent;
    if (!parent) return;
    // A local variable or parameter of the same name is not the function.
    for (let scope: ts.Node | undefined = parent; scope; scope = scope.parent) {
      if (ts.isFunctionLike(scope) && scope.parameters.some((p) => ts.isIdentifier(p.name) && p.name.text === id.text)) return;
      if (ts.isBlock(scope) && scope.statements.some((s) => ts.isVariableStatement(s) && s.declarationList.declarations.some((d) => ts.isIdentifier(d.name) && d.name.text === id.text))) return;
    }
    if (ts.isImportSpecifier(parent) || ts.isImportClause(parent) || ts.isNamespaceImport(parent)) return;
    if ((ts.isFunctionDeclaration(parent) || ts.isVariableDeclaration(parent) || ts.isParameter(parent)) && parent.name === id) return;
    if (ts.isBindingElement(parent) && (parent.name === id || parent.propertyName === id)) return;
    if (ts.isPropertyAccessExpression(parent) && parent.name === id) return;
    if ((ts.isPropertyAssignment(parent) || ts.isPropertySignature(parent) || ts.isMethodDeclaration(parent)) && parent.name === id) return;
    if (ts.isTypeReferenceNode(parent) || ts.isTypeQueryNode(parent) || ts.isExpressionWithTypeArguments(parent) || ts.isQualifiedName(parent)) return;
    // A platform or outside function handed to another function as a value runs where the receiver calls it, which
    // cannot be read (`withCtx(ctx, requireAuth)`); only a function of the family may be passed by name.
    if (!local && imported && ts.isCallExpression(parent) && parent.arguments.includes(id) && !isDataImport(mod, imported) && !(imported.file && inFamily(imported.file))) {
      pushUnique(facts.unresolved, `${id.text}: an imported function outside the website modules is passed by name, so where it runs cannot be read`);
      return;
    }
    if (ts.isCallExpression(parent) && (parent.expression === id || parent.arguments.includes(id))) return;
    if (ts.isPropertyAssignment(parent) && parent.name.getText(mod.sf) === "handler" && parent.initializer === id) return;
    if (ts.isShorthandPropertyAssignment(parent) && parent.name.text === "handler") return;
    if (!local && imported && isDataImport(mod, imported)) return;
    // `imported.method(...)` on a platform object is a direct use of that object's method.
    if (!local && imported && !imported.unsupported && ts.isPropertyAccessExpression(parent) && parent.expression === id) {
      const outer = parent.parent;
      if (outer && ts.isCallExpression(outer) && outer.expression === parent) return;
    }
    pushUnique(facts.unresolved, `${id.text}: used as a value, not as a direct call or a direct call argument, so the function that runs cannot be read`);
  };

  const visit = (node: ts.Node, mod: Module): void => {
    const sf = mod.sf;
    if (ts.isIdentifier(node)) checkValueUse(node, mod);
    recordLocals(node, sf);
    if (ts.isIfStatement(node) || ts.isWhileStatement(node) || ts.isDoStatement(node)) readsIn(node.expression, sf);
    if (ts.isConditionalExpression(node)) readsIn(node.condition, sf);
    // `return row.status === "active"`: a boolean handed back to the caller's `if` is the branch, wherever it is tested.
    if (ts.isReturnStatement(node) && node.expression && isBooleanish(node.expression)) readsIn(node.expression, sf);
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
    if (ts.isPropertyAssignment(node) && node.name.getText(sf) === "handler") {
      const handler = unwrap(node.initializer);
      if (ts.isIdentifier(handler)) {
        follow(handler, mod, undefined);
        const delegated = lookupFn(handler);
        if (delegated) delegatedHandlers.add(delegated.node);
      } else if (ts.isArrowFunction(handler) || ts.isFunctionExpression(handler)) inlineHandlers.push(handler);
      else {
        // `handler: helpers.run`, `handler: makeHandler()`: no body to read here.
        pushUnique(facts.unresolved, `handler: ${textOf(handler, sf)} is neither an inline function nor a named function`);
      }
    }
    if (ts.isShorthandPropertyAssignment(node) && node.name.text === "handler") {
      follow(node.name, mod, undefined);
      const delegated = lookupFn(node.name);
      if (delegated) delegatedHandlers.add(delegated.node);
    }
    if (ts.isMethodDeclaration(node) && node.name.getText(sf) === "handler" && ts.isObjectLiteralExpression(node.parent)) inlineHandlers.push(node);
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      pushUnique(facts.unresolved, `import(${textOf(node.arguments[0], sf)}): a dynamic import hides which module runs`);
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
    }

    // `fn(...)`, `ns.fn(...)`, `imported.method(...)`: the first name decides which module runs.
    const root = rootIdentifier(callee);
    if (root && mod.opaque.has(root.text) && !mod.fns.has(root.text)) {
      pushUnique(facts.unresolved, `${calleeText}: a method of the local object ${root.text} runs code that cannot be followed by name`);
    }
    if (root) follow(root, mod, ts.isIdentifier(unwrap(callee)) ? call : undefined);
    // A function passed by name (`list.map(helper)`) runs too.
    for (const argument of args) {
      const passed = unwrap(argument);
      if (ts.isIdentifier(passed) && (mod.fns.has(passed.text) || mod.imports.has(passed.text))) follow(passed, mod, undefined, true);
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

  // Round 6: every use of ctx is classified against the allowlist, and every organisation handed on is traced.
  const isTopLevel = (declaration: ts.Declaration): boolean =>
    ts.isFunctionDeclaration(declaration)
      ? ts.isSourceFile(declaration.parent)
      : ts.isVariableDeclaration(declaration) && ts.isVariableDeclarationList(declaration.parent) && ts.isVariableStatement(declaration.parent.parent) && ts.isSourceFile(declaration.parent.parent.parent);
  /** A call resolved by symbol: a listed platform primitive, or a function of the family; anything else is unknown. */
  const resolveCall = (call: ts.CallExpression): Callee | undefined => {
    const mod = [...cache.values()].find((candidate) => candidate.sf === call.getSourceFile());
    if (!mod || call.questionDotToken) return undefined;
    let base: ts.Expression = unwrap(call.expression);
    let viaMember = false;
    while (ts.isPropertyAccessExpression(base) && !base.questionDotToken) {
      base = unwrap(base.expression);
      viaMember = true;
    }
    if (!ts.isIdentifier(base)) return undefined;
    const declaration = checker.getSymbolAtLocation(base)?.declarations?.[0];
    if (!declaration || !(ts.isImportSpecifier(declaration) || ts.isImportClause(declaration) || ts.isNamespaceImport(declaration) || isTopLevel(declaration))) return undefined;
    const imported = mod.imports.get(base.text);
    if (imported) {
      if (PLATFORM_PRIMITIVES[primitiveKey(mod, imported)] !== undefined) return { kind: "primitive", name: imported.name };
      const target = viaMember || imported.unsupported ? undefined : lookupFn(base);
      return target ? { kind: "fn", fn: target } : undefined;
    }
    const local = lookupFn(base);
    return local && !viaMember ? { kind: "fn", fn: local } : undefined;
  };
  const units: CtxUnit[] = [];
  const addUnit = (node: ts.SignatureDeclaration, mod: Module, isHandler: boolean) => {
    if (!units.some((unit) => unit.node === node)) units.push({ node, mod, isHandler });
  };
  inlineHandlers.forEach((node) => addUnit(node, entry, true));
  for (const fn of visited.values()) addUnit(fn.node, fn.module, delegatedHandlers.has(fn.node));
  const analysis = analyseCtx(checker, units, resolveCall);
  queryCalls = analysis.queryCalls;
  orgOf = analysis.orgOf;
  settingsOf = analysis.settingsOf;
  const scanReads = (node: ts.Node, sf: ts.SourceFile): void => {
    recordRead(node, sf);
    ts.forEachChild(node, (child) => scanReads(child, sf));
  };
  for (const unit of units) scanReads(unit.node, unit.mod.sf);
  analysis.dbFacts.forEach((fact) => pushUnique(facts.dbGets, fact));
  analysis.internalCalls.forEach((call) => pushUnique(facts.internalCalls, call));
  analysis.orgArgs.forEach((fact) => pushUnique(facts.orgArgs, fact));
  analysis.unresolved.forEach((problem) => pushUnique(facts.unresolved, problem));
  if (ts.isCallExpression(root)) facts.optionalArgs = optionalArgsOf(root, checker);

  facts.order = ts.isCallExpression(root) ? orderOf(root, entry, cache, sources, inFamily) : ["unreadable"];
  for (const mod of cache.values()) {
    if (mod.hasClass && inFamily(mod.file)) pushUnique(facts.unresolved, `${path.basename(mod.file)}: declares a class, whose methods cannot be followed by name`);
  }
  return facts;
}

/**
 * Door facts for a registration file. `sources` lets a test supply file contents
 * (keyed by absolute path) for modules that are not on disk.
 */
export function extractWebsiteDoorFacts(entryFile: string, sources?: Map<string, string>): DoorFacts[] {
  const cache = new Map<string, Module>();
  const doorProgram = createDoorProgram(entryFile, sources);
  registerProgram(cache, doorProgram);
  const entry = loadModule(path.resolve(entryFile), cache, sources);
  return collectDoors(entry.sf).map(({ door, kind, node }) => factsFor(door, kind, node, entry, cache, doorProgram, sources));
}
