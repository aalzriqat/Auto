/**
 * SCRUM-1126 round 6. The census treats a handler's context as a closed world (an allowlist), not as a list of bad
 * shapes. Using the TypeScript checker, every occurrence of the handler's ctx (its first parameter, a helper parameter
 * that is handed it, and any binding whose declared type is a Convex ctx type) must sit in exactly one allowed position:
 *   (i)   `ctx.db.<get|query|insert|patch|replace|delete|normalizeId>(...)` or `ctx.db.system.<get|query|normalizeId>(...)`
 *         as a direct call: a fact naming the id it acts on;
 *   (ii)  `ctx.<runQuery|runMutation|runAction>(...)`, `ctx.scheduler.<runAfter|runAt>(...)` or `ctx.storage.<method>(...)`
 *         as a direct call: a fact naming its target;
 *   (iii) `ctx` as an argument of a call whose callee the census knows: a listed platform primitive, or a helper of the
 *         website family whose body is read too.
 * Anything else is unresolved: bracket access, `?.`, `Reflect.get`, `Object.values`, `Promise.resolve(ctx)`, destructuring
 * in a parameter, an alias, a returned or stored ctx, an unknown callee. The decision uses syntax kinds and symbols, so a
 * line break, a cast or a different name for ctx changes nothing.
 */
import ts from "typescript";
import { dbOpFact, DB_OP_METHODS, type Callee, type DbEnv } from "./websiteDoorDbOps";
import { traceOrgArgs } from "./websiteDoorOrgArgs";
import { pushUnique, textOf, type Module } from "./websiteDoorModules";

export type CtxUnit = { node: ts.SignatureDeclaration; mod: Module; isHandler: boolean };

export type CtxResult = {
  /** Facts for `facts.dbGets`: database reads and writes by id, inserts, and storage calls. */
  dbFacts: string[];
  internalCalls: string[];
  orgArgs: string[];
  unresolved: string[];
  /** The `ctx.db.query(...)` calls, which the read census (table and index terms) starts from. */
  queryCalls: Set<ts.CallExpression>;
  isCtx: (id: ts.Identifier) => boolean;
};

const CTX_TYPE = /^(Generic)?(Query|Mutation|Action)Ctx$/;
const HANDLE_TYPE = /^(Generic)?Database(Reader|Writer)(WithTable)?$|^Storage(Reader|Writer|ActionWriter)$|^Scheduler$|^Auth$/;
const TRANSPARENT = (n: ts.Node): n is ts.ParenthesizedExpression | ts.AsExpression | ts.NonNullExpression | ts.TypeAssertion | ts.SatisfiesExpression =>
  ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n) || ts.isTypeAssertionExpression(n) || ts.isSatisfiesExpression(n);

/** Looks down through parentheses, casts and non-null marks: they change the type, never the value. */
const strip = (node: ts.Expression): ts.Expression => (TRANSPARENT(node) ? strip(node.expression) : node);
/** Looks up through the same wrappers to the outermost expression that is still the same value. */
function climb(node: ts.Expression): ts.Expression {
  let current = node;
  while (current.parent && TRANSPARENT(current.parent) && current.parent.expression === current) current = current.parent;
  return current;
}
const directCall = (expression: ts.Expression): ts.CallExpression | undefined => {
  const parent = expression.parent;
  return parent && ts.isCallExpression(parent) && parent.expression === expression && !parent.questionDotToken ? parent : undefined;
};

export function analyseCtx(checker: ts.TypeChecker, units: CtxUnit[], resolveCall: (call: ts.CallExpression) => Callee | undefined): CtxResult {
  const roots = new Set<ts.Symbol>();
  const argRoots = new Set<ts.Symbol>();
  const result: CtxResult = { dbFacts: [], internalCalls: [], orgArgs: [], unresolved: [], queryCalls: new Set(), isCtx: () => false };
  const report = (node: ts.Node, why: string): void => {
    const text = textOf(node, node.getSourceFile());
    pushUnique(result.unresolved, `${text.length > 90 ? `${text.slice(0, 87)}...` : text}: ${why}`);
  };
  const symbolOf = (id: ts.Identifier): ts.Symbol | undefined =>
    ts.isShorthandPropertyAssignment(id.parent) && id.parent.name === id ? checker.getShorthandAssignmentValueSymbol(id.parent) : checker.getSymbolAtLocation(id);
  const isCtx = (id: ts.Identifier): boolean => {
    const symbol = symbolOf(id);
    return symbol !== undefined && roots.has(symbol);
  };
  result.isCtx = isCtx;
  const env: DbEnv = { resolve: resolveCall, isCtx };

  // ----- What a declared type says: a Convex ctx, or one of its handles (database, storage, scheduler, auth).
  const kindOfType = (type: ts.Type, depth = 0): "ctx" | "handle" | undefined => {
    if (depth > 3) return undefined;
    const names = [type.aliasSymbol?.name, type.symbol?.name].filter((name): name is string => name !== undefined);
    if (names.some((name) => CTX_TYPE.test(name))) return "ctx";
    if (names.some((name) => HANDLE_TYPE.test(name))) return "handle";
    const members = type.isUnionOrIntersection() ? type.types : [];
    const kinds = members.map((member) => kindOfType(member, depth + 1));
    return kinds.includes("ctx") ? "ctx" : kinds.includes("handle") ? "handle" : undefined;
  };
  const kindOfTypeNode = (node: ts.TypeNode, depth = 0): "ctx" | "handle" | undefined => {
    if (depth > 4) return undefined;
    if (ts.isParenthesizedTypeNode(node)) return kindOfTypeNode(node.type, depth + 1);
    if (ts.isUnionTypeNode(node) || ts.isIntersectionTypeNode(node)) {
      const kinds = node.types.map((member) => kindOfTypeNode(member, depth + 1));
      return kinds.includes("ctx") ? "ctx" : kinds.includes("handle") ? "handle" : undefined;
    }
    if (!ts.isTypeReferenceNode(node)) return undefined;
    const name = ts.isIdentifier(node.typeName) ? node.typeName.text : node.typeName.right.text;
    if (CTX_TYPE.test(name)) return "ctx";
    if (HANDLE_TYPE.test(name)) return "handle";
    const declaration = checker.getSymbolAtLocation(node.typeName)?.declarations?.find(ts.isTypeAliasDeclaration);
    return declaration ? kindOfTypeNode(declaration.type, depth + 1) : undefined;
  };
  const kindOfDeclaration = (declaration: ts.ParameterDeclaration | ts.VariableDeclaration | ts.BindingElement): "ctx" | "handle" | undefined => {
    const annotated = "type" in declaration && declaration.type ? kindOfTypeNode(declaration.type) : undefined;
    return annotated ?? kindOfType(checker.getTypeAtLocation(declaration.name));
  };

  // ----- Roots: handler ctx parameters, ctx-typed bindings, and every helper parameter that is handed a ctx.
  const calls: ts.CallExpression[] = [];
  for (const unit of units) {
    const [ctxParam, argsParam] = unit.node.parameters;
    if (unit.isHandler && ctxParam) {
      const symbol = ts.isIdentifier(ctxParam.name) ? checker.getSymbolAtLocation(ctxParam.name) : undefined;
      if (symbol) roots.add(symbol);
      else report(ctxParam, "the handler's ctx parameter is destructured, so which part of ctx is used cannot be followed");
      const argsSymbol = argsParam && ts.isIdentifier(argsParam.name) ? checker.getSymbolAtLocation(argsParam.name) : undefined;
      if (argsSymbol) argRoots.add(argsSymbol);
    }
    const seed = (node: ts.Node): void => {
      if (ts.isParameter(node) || ts.isVariableDeclaration(node) || ts.isBindingElement(node)) {
        const kind = kindOfDeclaration(node);
        if (kind === "handle") report(node, "a database, storage, scheduler or auth handle is bound to a name: only ctx itself may be handed on");
        if (kind === "ctx" && ts.isIdentifier(node.name)) {
          const symbol = checker.getSymbolAtLocation(node.name);
          if (symbol) roots.add(symbol);
          if (!ts.isParameter(node)) report(node, "a ctx-typed value is bound to a name outside the handler's parameters");
        } else if (kind === "ctx") report(node, "a ctx-typed value is destructured");
      }
      if (ts.isCallExpression(node)) calls.push(node);
      ts.forEachChild(node, seed);
    };
    seed(unit.node);
  }
  for (let changed = true; changed; ) {
    changed = false;
    for (const call of calls) {
      const callee = resolveCall(call);
      if (callee?.kind !== "fn") continue;
      call.arguments.forEach((argument, index) => {
        const value = strip(argument);
        if (!ts.isIdentifier(value)) return;
        // The handler's `args`, handed on whole to a helper, is that helper's `args`: its `.orgId` is still the caller's own.
        const holder = isCtx(value) ? roots : argRoots.has(checker.getSymbolAtLocation(value) as ts.Symbol) ? argRoots : undefined;
        const parameter = callee.fn.node.parameters[index];
        const symbol = holder && parameter && ts.isIdentifier(parameter.name) ? checker.getSymbolAtLocation(parameter.name) : undefined;
        if (holder && symbol && !holder.has(symbol)) {
          holder.add(symbol);
          changed = true;
        }
      });
    }
  }

  // ----- Each occurrence of a ctx, in exactly one allowed position.
  const classifyDb = (dbRef: ts.Expression): void => {
    const q = dbRef.parent;
    if (!ts.isPropertyAccessExpression(q) || q.expression !== dbRef || q.questionDotToken) return report(dbRef, "the database handle is used as a value (alias, argument, optional chain or return), so which method acts on which id cannot be read");
    const sf = q.getSourceFile();
    const method = q.name.text;
    const qTop = climb(q);
    if (method === "system") {
      const r = qTop.parent;
      const call = ts.isPropertyAccessExpression(r) && r.expression === qTop && !r.questionDotToken && ["get", "query", "normalizeId"].includes(r.name.text) ? directCall(climb(r)) : undefined;
      if (!call) report(q, "ctx.db.system is used other than as a direct get, query or normalizeId call");
      return;
    }
    const call = directCall(qTop);
    if (!call || !(DB_OP_METHODS.has(method) || method === "query" || method === "normalizeId")) {
      report(q, "ctx.db is used other than as a direct get, query, insert, patch, replace, delete or normalizeId call (alias, .call, .apply, bracket access, optional call or a stored method)");
      return;
    }
    if (method === "query") result.queryCalls.add(call);
    else if (DB_OP_METHODS.has(method)) {
      const fact = dbOpFact(call, method, sf, env);
      if (fact) pushUnique(result.dbFacts, fact);
      else report(call, "a database call with no id argument");
    }
  };

  const classifyOccurrence = (id: ts.Identifier): void => {
    const top = climb(id);
    const parent = top.parent;
    if (ts.isPropertyAccessExpression(parent) && parent.expression === top) {
      if (parent.questionDotToken) return report(parent, "optional chaining on ctx hides whether and which member runs");
      const member = parent.name.text;
      const memberTop = climb(parent);
      const sf = parent.getSourceFile();
      if (member === "db") return classifyDb(memberTop);
      if (/^run(Query|Mutation|Action)$/.test(member)) {
        const call = directCall(memberTop);
        if (call?.arguments[0]) pushUnique(result.internalCalls, textOf(call.arguments[0], sf).replace(/^internal\.websites\./, ""));
        else report(parent, `ctx.${member} is used other than as a direct call naming the function it runs`);
        return;
      }
      if (member === "scheduler" || member === "storage") {
        const next = memberTop.parent;
        const allowed = ts.isPropertyAccessExpression(next) && next.expression === memberTop && !next.questionDotToken && (member === "storage" || ["runAfter", "runAt"].includes(next.name.text));
        const call = allowed ? directCall(climb(next)) : undefined;
        if (!call) return report(parent, `ctx.${member} is used other than as a direct method call`);
        if (member === "storage") pushUnique(result.dbFacts, `storage.${(next as ts.PropertyAccessExpression).name.text}`);
        else if (call.arguments[1]) pushUnique(result.internalCalls, `scheduler:${textOf(call.arguments[1], sf).replace(/^internal\.websites\./, "")}`);
        else report(call, "a scheduled call that names no function");
        return;
      }
      return report(parent, `ctx.${member} is not an allowed use of ctx (only db, run*, scheduler.run* and storage calls are)`);
    }
    if (ts.isCallExpression(parent) && parent.arguments.includes(top)) {
      if (parent.questionDotToken) return report(parent, "an optional call hides whether the function that receives ctx runs");
      const callee = resolveCall(parent);
      if (!callee) return report(parent, "ctx is handed to a function the census cannot read (not a listed platform primitive and not a helper of the website family)");
      if (callee.kind === "fn") {
        const parameter = callee.fn.node.parameters[parent.arguments.indexOf(top)];
        if (!parameter || !ts.isIdentifier(parameter.name)) report(parent, `ctx is handed to ${callee.fn.name}, whose matching parameter is missing or destructured`);
      }
      return;
    }
    if (ts.isElementAccessExpression(parent) && parent.expression === top) return report(parent, "bracket access on ctx hides which member is used");
    report(parent, `ctx is used as ${ts.SyntaxKind[parent.kind]} (an alias, a stored, returned or spread value, or an argument of something that is not a call)`);
  };

  const isDeclarationName = (id: ts.Identifier): boolean => {
    const p = id.parent;
    return (
      ((ts.isParameter(p) || ts.isVariableDeclaration(p) || ts.isBindingElement(p) || ts.isFunctionDeclaration(p) || ts.isFunctionExpression(p)) && p.name === id) ||
      (ts.isPropertyAccessExpression(p) && p.name === id) ||
      (ts.isPropertyAssignment(p) && p.name === id) ||
      (ts.isBindingElement(p) && p.propertyName === id) ||
      (ts.isMethodDeclaration(p) && p.name === id) ||
      ts.isTypeQueryNode(p) ||
      ts.isTypeReferenceNode(p) ||
      ts.isQualifiedName(p)
    );
  };

  const oe = { checker, argRoots, env };
  const inspectCall = (call: ts.CallExpression): void => {
    const callee = strip(call.expression);
    if (call.questionDotToken) report(call, "an optional call: whether, and which, function runs depends on a value");
    else if (ts.isElementAccessExpression(callee) || ts.isConditionalExpression(callee) || ts.isBinaryExpression(callee) || ts.isCallExpression(callee) || ts.isTaggedTemplateExpression(callee)) {
      report(call, "the function that runs is chosen by a computed key, a condition or an earlier call, so the census cannot tell which one it is");
    }
    const target = resolveCall(call);
    if (!target) return;
    const traced = traceOrgArgs(call, target, oe);
    traced.facts.forEach((fact) => pushUnique(result.orgArgs, fact));
    traced.problems.forEach((problem) => pushUnique(result.unresolved, problem));
    if (target.kind !== "fn") return;
    target.fn.node.parameters.forEach((parameter, index) => {
      const argument = call.arguments[index];
      if (!argument || !ts.isIdentifier(parameter.name) || kindOfDeclaration(parameter) !== "ctx") return;
      const value = strip(argument);
      if (!ts.isIdentifier(value) || !isCtx(value)) report(argument, `the ctx parameter of ${target.fn.name} is handed something that is not the handler's ctx`);
    });
  };

  for (const unit of units) {
    const walk = (node: ts.Node): void => {
      if (ts.isIdentifier(node) && !isDeclarationName(node) && isCtx(node)) classifyOccurrence(node);
      if (ts.isCallExpression(node)) inspectCall(node);
      ts.forEachChild(node, walk);
    };
    walk(unit.node);
  }
  return result;
}
