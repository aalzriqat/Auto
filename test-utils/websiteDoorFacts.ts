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
type Module = {
  file: string;
  sf: ts.SourceFile;
  fns: Map<string, Fn>;
  imports: Map<string, ImportRef>;
  /** Top-level `const NAME = <literal | array | new Set(...)>`: data, not code to follow. */
  consts: Set<string>;
};

function resolveRelative(from: string, specifier: string): string | undefined {
  const target = path.resolve(path.dirname(from), specifier.replace(/\.js$/, ""));
  return [`${target}.ts`, path.join(target, "index.ts")].find((candidate) => existsSync(candidate));
}

function loadModule(file: string, cache: Map<string, Module>, sources?: Map<string, string>): Module {
  const cached = cache.get(file);
  if (cached) return cached;
  const text = sources?.get(file) ?? readFileSync(file, "utf8");
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TS);
  const mod: Module = { file, sf, fns: new Map(), imports: new Map(), consts: new Set() };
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
        } else if (ts.isIdentifier(declaration.name) && init) {
          const data = unwrap(init);
          if (ts.isNumericLiteral(data) || ts.isStringLiteral(data) || ts.isNoSubstitutionTemplateLiteral(data) || ts.isArrayLiteralExpression(data) || (ts.isNewExpression(data) && ts.isIdentifier(data.expression) && ["Set", "Map"].includes(data.expression.text))) {
            mod.consts.add(declaration.name.text);
          }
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

/** Strips parentheses, type assertions, non-null marks and `await`: `(await x as Foo)!` reads as `x`. */
function unwrap(node: ts.Expression): ts.Expression {
  let current = node;
  for (;;) {
    if (
      ts.isParenthesizedExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isTypeAssertionExpression(current) ||
      ts.isNonNullExpression(current) ||
      ts.isSatisfiesExpression(current) ||
      ts.isAwaitExpression(current)
    ) {
      current = current.expression;
    } else return current;
  }
}

/** `a.b[c].d` as text, looking through casts and `?.`; undefined when the expression is anything but a plain chain. */
function chainText(node: ts.Expression, sf: ts.SourceFile): string | undefined {
  const inner = unwrap(node);
  if (ts.isIdentifier(inner)) return inner.text;
  if (ts.isPropertyAccessExpression(inner)) {
    const base = chainText(inner.expression, sf);
    return base === undefined ? undefined : `${base}.${inner.name.text}`;
  }
  if (ts.isElementAccessExpression(inner)) {
    const base = chainText(inner.expression, sf);
    return base === undefined ? undefined : `${base}[${textOf(inner.argumentExpression, sf)}]`;
  }
  return undefined;
}

/** The first identifier of a callee such as `ns.helpers.run`. */
function rootIdentifier(node: ts.Expression): ts.Identifier | undefined {
  const inner = unwrap(node);
  if (ts.isIdentifier(inner)) return inner;
  if (ts.isPropertyAccessExpression(inner) || ts.isElementAccessExpression(inner)) return rootIdentifier(inner.expression);
  return undefined;
}

/**
 * Platform primitives a door may call without the extractor entering them, keyed
 * "<module path under convex/>#<exported name>". Anything else imported from a relative
 * module OUTSIDE the website family is either followed or reported in `unresolved`, so
 * a handler moved to a new module, a namespace import or a default import cannot hide a
 * condition. Each entry is owned and tested elsewhere; the reason says why.
 */
export const PLATFORM_PRIMITIVES: Record<string, string> = {
  "utils/tenancy#requireTenantAuth": "the permission and membership gate; its conditions are the door's permission fact",
  "utils/tenancy#requireOwnedRow": "the caller-supplied row-id ownership gate; named in the door's ownedRows fact",
  "subscriptions#requireFeature": "the plan gate; named in the door's planGates fact",
  "subscriptions#requirePlanFeature": "the plan gate; named in the door's planGates fact",
  "subscriptions#hasPlanFeature": "the plan check; named in the door's planGates fact",
  "utils/subscriptionFeatures#requirePlanFeature": "the plan gate; named in the door's planGates fact",
  "utils/subscriptionFeatures#hasPlanFeature": "the plan check; named in the door's planGates fact",
  "rateLimit#rateLimiter": "the rate limiter component; named in the door's rateLimits fact",
  "rateLimit#checkTenantWriteLimit": "the per-dealership write limiter",
  "domainRegistrar#domainRegistrarService": "the paid registrar boundary; named in the door's registrar fact",
  "utils/auditLog#writeAuditLog": "append-only audit row; asserted per cell by the permission tests",
  "utils/env#getValidatedEnv": "reads process env; the Turnstile secret branch is a door fact",
  "utils/notifications#notifyUser": "notification side effect after the lead is stored, no access decision",
  "utils/leadActivity#recordLeadCreated": "activity-log side effect after the lead is stored, no access decision",
  "utils/leadAssignment#resolveGeneratedLeadAssignee": "picks the assignee of a lead already accepted; tested in its own suite",
  "websiteConfig#normalizedCustomDomain": "pure string normaliser; its outcome is read through the door's validation facts",
  "websiteConfig#normalizedWebsiteHost": "pure string normaliser",
  "websiteConfig#platformDomainForSlug": "pure string builder",
  "websiteConfig#sectionKeyForWebsiteForm": "pure mapping from form type to section key",
  "websiteConfig#validateCustomDomain": "pure validator; the door branches on its `.ok`",
  "websiteConfig#validateSubdomainSlug": "pure validator; the door branches on its `.ok`",
  "websiteConfig#DEFAULT_ENABLED_WEBSITE_SECTIONS": "a constant of the website config module",
  "websiteConfig#DEFAULT_WEBSITE_SECTION_KEYS": "a constant of the website config module",
  "websiteConfig#WEBSITE_FORM_TYPES": "a constant of the website config module",
  "websiteConfig#WEBSITE_DOMAIN_TARGET": "a constant of the website config module (the DNS target)",
  "websiteProjection#websitePublicProjection": "pure projection of a snapshot for the public site",
  ...Object.fromEntries(
    ["_generated/server", "functions"].flatMap((module) =>
      ["query", "mutation", "action", "internalQuery", "internalMutation", "internalAction"].map((name) => [
        `${module}#${name}`,
        "the Convex registration wrapper",
      ]),
    ),
  ),
};

/** Names of the registered Convex functions (public or internal) a loaded module exports. */
export function registeredFunctions(moduleExports: Record<string, unknown>): Array<{ name: string; visibility: "public" | "internal"; type: "query" | "mutation" | "action" }> {
  const found: Array<{ name: string; visibility: "public" | "internal"; type: "query" | "mutation" | "action" }> = [];
  for (const [name, value] of Object.entries(moduleExports)) {
    if (typeof value !== "function") continue;
    const flags = value as unknown as Record<string, unknown>;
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
  /** `s.status` where `const s = settings` reads as `settings.status`: aliases and casts do not rename a branch. */
  const canonicalChain = (chain: string): string => {
    const root = chain.split(/[.[]/)[0];
    const origin = documentLocals.get(root);
    return origin && origin !== root ? origin + chain.slice(root.length) : chain;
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

  const entryDir = path.dirname(entry.file);
  /** "<module path under the entry's folder>#<name>", the key of PLATFORM_PRIMITIVES. */
  const primitiveKey = (mod: Module, imported: ImportRef): string =>
    `${path.relative(entryDir, path.resolve(path.dirname(mod.file), imported.specifier)).split(path.sep).join("/")}#${imported.name}`;

  /** `byName` is a function passed as a value: followed only when it is a function of the family, never reported. */
  const follow = (name: string, mod: Module, call: ts.CallExpression | undefined, byName = false): void => {
    const local = mod.fns.get(name);
    const imported = mod.imports.get(name);
    // A function declared in the family under a primitive's name is the door's own code, not the platform's.
    if (byName) {
      const target = local ?? (imported && !imported.unsupported && imported.file && inFamily(imported.file) ? loadModule(imported.file, cache, sources).fns.get(imported.name) : undefined);
      if (target) walkFunction(target);
      return;
    }
    if (PRIMITIVES.has(name) && local) pushUnique(facts.unresolved, `${name}: a local function shadows the platform primitive of the same name`);
    let helper: Fn | undefined = local;
    if (!helper && imported) {
      const specifierPath = path.resolve(path.dirname(mod.file), imported.specifier);
      const insideFamily = (imported.file && inFamily(imported.file)) || specifierPath.startsWith(family + path.sep);
      if (imported.unsupported) {
        // A namespace or default import hides which function runs, wherever it comes from.
        if (!PLATFORM_PRIMITIVES[primitiveKey(mod, imported)]) {
          pushUnique(facts.unresolved, `${name}: ${imported.unsupported} import from ${imported.specifier} is not followed`);
        }
      } else if (insideFamily) {
        if (imported.file) {
          const target = loadModule(imported.file, cache, sources);
          helper = target.fns.get(imported.name);
          if (!helper && !target.consts.has(imported.name)) pushUnique(facts.unresolved, `${name} not found in ${imported.specifier}`);
        } else pushUnique(facts.unresolved, `${name}: ${imported.specifier} does not exist`);
      } else if (!PLATFORM_PRIMITIVES[primitiveKey(mod, imported)]) {
        // Outside the family and not a named platform primitive: nothing says it is safe to skip.
        pushUnique(facts.unresolved, `${name}: ${primitiveKey(mod, imported)} is outside the website modules and is not a listed platform primitive`);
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
    if (ts.isPropertyAssignment(node) && node.name.getText(sf) === "handler") {
      const handler = unwrap(node.initializer);
      if (ts.isIdentifier(handler)) follow(handler.text, mod, undefined);
      else if (!ts.isArrowFunction(handler) && !ts.isFunctionExpression(handler)) {
        // `handler: helpers.run`, `handler: makeHandler()`: no body to read here.
        pushUnique(facts.unresolved, `handler: ${textOf(handler, sf)} is neither an inline function nor a named function`);
      }
    }
    if (ts.isShorthandPropertyAssignment(node) && node.name.text === "handler") follow("handler", mod, undefined);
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

    // `fn(...)`, `ns.fn(...)`, `imported.method(...)`: the first name decides which module runs.
    const root = rootIdentifier(callee);
    if (root) follow(root.text, mod, ts.isIdentifier(unwrap(callee)) ? call : undefined);
    // A function passed by name (`list.map(helper)`) runs too.
    for (const argument of args) {
      const passed = unwrap(argument);
      if (ts.isIdentifier(passed) && (mod.fns.has(passed.text) || mod.imports.has(passed.text))) follow(passed.text, mod, undefined, true);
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
