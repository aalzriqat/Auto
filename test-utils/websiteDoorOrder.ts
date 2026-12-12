/**
 * Statement order of a website door (ADR 2026-12-09 (a)): which statement runs first, and whether the
 * permission check and the plan gate come before any database read or write.
 * Split from websiteDoorFacts.ts to keep both files under the size guardrail.
 */
import ts from "typescript";
import type { DoorFacts } from "./websiteDoorFacts";
import { loadModule, textOf, unwrap, type Module } from "./websiteDoorModules";

/** Calls a statement may make before a door's first check: argument normalisation only. */
const PURE_CALLS = new Set([
  "normalizeLimitKey", "normalizedWebsiteHost", "normalizeEmail", "normalizePhone", "normalizeText", "normalizeRequiredText",
  "trim", "toLowerCase", "toUpperCase", "slice", "String", "Number", "Boolean",
]);
const PLAN_CALLS = new Set(["requireFeature", "requirePlanFeature", "hasPlanFeature"]);
const RATE_CALLS = new Set(["enforcePublicLeadRateLimit", "rateLimiter.limit"]);

function mentions(node: ts.Node, test: (n: ts.Node) => boolean): boolean {
  let found = false;
  const walk = (n: ts.Node): void => {
    if (found) return;
    if (test(n)) found = true;
    else ts.forEachChild(n, walk);
  };
  walk(node);
  return found;
}
const calls = (node: ts.Node, sf: ts.SourceFile, names: Set<string> | string): boolean =>
  mentions(node, (n) => ts.isCallExpression(n) && (typeof names === "string" ? textOf(n.expression, sf) === names : names.has(textOf(n.expression, sf))));
const usesCtx = (node: ts.Node): boolean => mentions(node, (n) => ts.isIdentifier(n) && n.text === "ctx");
const hasAwait = (node: ts.Node): boolean => mentions(node, (n) => ts.isAwaitExpression(n));

function labelOf(statement: ts.Statement, sf: ts.SourceFile): string {
  // `const auth = await requireTenantAuth(...), early = await read(ctx)`: a statement is one label, so a statement that
  // declares several names and does anything but argument normalisation hides what its later declarators run (round 6, B3).
  if (ts.isVariableStatement(statement) && statement.declarationList.declarations.length > 1 && (usesCtx(statement) || hasAwait(statement))) {
    return "nested-declarators";
  }
  const direct =ts.isVariableStatement(statement)
    ? statement.declarationList.declarations[0]?.initializer
    : ts.isExpressionStatement(statement) || ts.isReturnStatement(statement)
      ? statement.expression
      : undefined;
  const call = direct ? unwrap(direct) : undefined;
  if (call && ts.isCallExpression(call)) {
    const callee = textOf(call.expression, sf);
    if (callee === "requireTenantAuth") return "auth";
    if (PLAN_CALLS.has(callee)) return "plan";
    if (callee === "verifyTurnstileToken") return "turnstile";
    if (RATE_CALLS.has(callee)) return "rate";
  }
  // A plan check written as `if (!(await hasPlanFeature(...))) throw/return` is still the plan check.
  if (ts.isIfStatement(statement) && calls(statement.expression, sf, PLAN_CALLS) && !usesCtx(statement.thenStatement) && !(statement.elseStatement && usesCtx(statement.elseStatement))) {
    return "plan";
  }
  if (calls(statement, sf, "requireTenantAuth")) return "nested-auth";
  if (calls(statement, sf, PLAN_CALLS)) return "nested-plan";
  if (calls(statement, sf, "verifyTurnstileToken")) return "nested-turnstile";
  if (calls(statement, sf, RATE_CALLS)) return "nested-rate";
  if (usesCtx(statement) || hasAwait(statement)) return "effect";
  if (ts.isVariableStatement(statement)) {
    const impure = mentions(statement, (n) => ts.isCallExpression(n) && !PURE_CALLS.has(ts.isPropertyAccessExpression(n.expression) ? n.expression.name.text : textOf(n.expression, sf)));
    const heavy = mentions(statement, (n) => ts.isFunctionLike(n) || ts.isNewExpression(n));
    return impure || heavy ? "effect" : "pure";
  }
  return "control";
}

/** The statements a door runs, following a handler that only delegates and entering a lone try block. */
export function orderOf(
  root: ts.CallExpression,
  entry: Module,
  cache: Map<string, Module>,
  sources: Map<string, string> | undefined,
  inFamily: (file: string) => boolean,
): string[] {
  const config = root.arguments[0];
  if (!config || !ts.isObjectLiteralExpression(config)) return ["unreadable"];
  const sfOf = (mod: Module) => mod.sf;
  const resolve = (name: string, mod: Module) => {
    const local = mod.fns.get(name);
    if (local) return local;
    const imported = mod.imports.get(name);
    if (!imported || imported.unsupported || !imported.file || !inFamily(imported.file)) return undefined;
    return loadModule(imported.file, cache, sources).fns.get(imported.name);
  };
  let mod = entry;
  let body: ts.Node | undefined;
  for (const property of config.properties) {
    if (property.name?.getText(entry.sf) !== "handler") continue;
    if (ts.isPropertyAssignment(property)) {
      const init = unwrap(property.initializer);
      if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) body = init.body;
      else if (ts.isIdentifier(init)) {
        const target = resolve(init.text, entry);
        if (target) {
          body = target.body;
          mod = target.module;
        }
      }
    } else if (ts.isMethodDeclaration(property)) body = property.body;
    else if (ts.isShorthandPropertyAssignment(property)) {
      const target = resolve("handler", entry);
      if (target) {
        body = target.body;
        mod = target.module;
      }
    }
  }
  if (!body) return ["unreadable"];
  for (let depth = 0; depth < 8; depth++) {
    let statements: readonly ts.Statement[] | undefined;
    let expression: ts.Expression | undefined;
    if (ts.isBlock(body)) {
      statements = body.statements;
      const only = statements.length === 1 ? statements[0] : undefined;
      if (only && (ts.isReturnStatement(only) || ts.isExpressionStatement(only))) expression = only.expression;
    } else if (ts.isExpression(body)) expression = body;
    const delegated = expression ? unwrap(expression) : undefined;
    if (delegated && ts.isCallExpression(delegated) && ts.isIdentifier(delegated.expression)) {
      const target = resolve(delegated.expression.text, mod);
      if (target) {
        body = target.body;
        mod = target.module;
        continue;
      }
    }
    if (!statements) return ["expression-body"];
    const sf = sfOf(mod);
    const labels: string[] = [];
    let list = statements;
    const lone = list.length === 1 ? list[0] : undefined;
    if (lone && ts.isTryStatement(lone)) {
      list = lone.tryBlock.statements;
      if (lone.catchClause && usesCtx(lone.catchClause)) labels.push("catch-effect");
      if (lone.finallyBlock && usesCtx(lone.finallyBlock)) labels.push("catch-effect");
    }
    return [...list.map((statement) => labelOf(statement, sf)), ...labels];
  }
  return ["delegation-too-deep"];
}

/**
 * ADR 2026-12-09 (a): on every path of a gated door the permission check, then the plan gate, comes
 * before any database read or write. Structurally: the first statement that is not pure argument
 * normalisation is requireTenantAuth, the next is the plan gate, and neither hides inside an if,
 * a loop, a catch or a delegated helper the census could not read.
 */
export function authFirstProblems(facts: DoorFacts): string[] {
  if (facts.permissions.length === 0) return [];
  const problems: string[] = [];
  const { order } = facts;
  const first = order.findIndex((label) => label !== "pure");
  if (first < 0 || order[first] !== "auth") {
    problems.push(`door "${facts.door}": statement ${first + 1} (${order[first] ?? "none"}) comes before requireTenantAuth; nothing but argument normalisation may`);
  } else if (facts.planGates.some((gate) => gate.startsWith("require:")) && order[first + 1] !== "plan") {
    problems.push(`door "${facts.door}": the statement after requireTenantAuth is ${order[first + 1] ?? "missing"}, not the plan gate`);
  }
  for (const label of order) {
    if (label.startsWith("nested-") || ["catch-effect", "unreadable", "expression-body", "delegation-too-deep"].includes(label)) {
      problems.push(`door "${facts.door}": a ${label} statement means a check or an access is hidden where the order cannot be proved`);
    }
  }
  return problems;
}
