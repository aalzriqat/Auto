/**
 * SCRUM-1126 rounds 5 and 6. Every database access a website door makes is a census fact with the source of
 * the id it acts on: `ctx.db.get`, `patch`, `replace`, `delete` and `insert`. A write or a get by an id that
 * does not come from a row the door already read, from requireOwnedRow or from a compared orgId needs a
 * reasoned entry in the door table. Which uses of ctx are allowed at all is decided by websiteDoorCtx.ts.
 */
import ts from "typescript";
import { stringLiteralOf, textOf, unwrap, type Fn } from "./websiteDoorModules";

export const DB_OP_METHODS = new Set(["get", "patch", "replace", "delete", "insert"]);

/** What a call resolves to inside the website family: a function whose body is read, or a named platform primitive. */
export type Callee = { kind: "fn"; fn: Fn } | { kind: "primitive"; name: string };
export type Resolver = (call: ts.CallExpression) => Callee | undefined;
/** What the allowlist pass knows: how a call resolves, and which identifiers are a handler's ctx. */
export type DbEnv = {
  resolve: Resolver;
  isCtx: (id: ts.Identifier) => boolean;
  scopedTerm: (field: string, value: ts.Expression, at: ts.CallExpression) => boolean;
};

/** Equality calls actually chained from the range-builder parameter returned by an index callback. */
export function indexEqualities(index: ts.CallExpression): ts.CallExpression[] | undefined {
  const callback = index.arguments[1];
  if (!callback) return [];
  if (!(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))) return undefined;
  const parameter = callback.parameters[0]?.name;
  if (!parameter || !ts.isIdentifier(parameter)) return undefined;
  const body = callback.body;
  const statement = ts.isBlock(body) && body.statements.length === 1 ? body.statements[0] : undefined;
  let value = ts.isBlock(body) ? (statement && ts.isReturnStatement(statement) ? statement.expression : undefined) : body;
  const terms: ts.CallExpression[] = [];
  while (value) {
    value = unwrap(value);
    if (ts.isIdentifier(value)) return value.text === parameter.text ? terms.reverse() : undefined;
    if (!ts.isCallExpression(value) || !ts.isPropertyAccessExpression(value.expression) ||
        value.questionDotToken || value.expression.questionDotToken) break;
    if (value.expression.name.text === "eq") terms.push(value);
    value = value.expression.expression;
  }
  return undefined;
}

function hasScopedIndex(expression: ts.Expression, env: DbEnv): boolean {
  const call = unwrap(expression);
  if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression)) return false;
  if (call.expression.name.text !== "withIndex") return hasScopedIndex(call.expression.expression, env);
  const query = unwrap(call.expression.expression);
  if (!ts.isCallExpression(query) || !ts.isPropertyAccessExpression(query.expression) || query.expression.name.text !== "query") return false;
  const db = query.expression.expression;
  if (!ts.isPropertyAccessExpression(db) || db.name.text !== "db") return false;
  const ctx = unwrap(db.expression);
  return ts.isIdentifier(ctx) && env.isCtx(ctx) && (indexEqualities(call)?.some((term) => {
    const field = stringLiteralOf(term.arguments[0]);
    const value = term.arguments[1];
    return field !== undefined && value !== undefined && env.scopedTerm(field, value, term);
  }) ?? false);
}

/** Does the node read through ctx: `<ctx>.db`, `<ctx>.runQuery` or `<ctx>.runMutation`, however ctx is named? */
function readsViaCtx(node: ts.Node, env: DbEnv): boolean {
  let found = false;
  const scan = (n: ts.Node): void => {
    if (found) return;
    if (ts.isPropertyAccessExpression(n) && ["db", "runQuery", "runMutation"].includes(n.name.text)) {
      const base = unwrap(n.expression);
      if (ts.isIdentifier(base) && env.isCtx(base)) found = true;
    }
    ts.forEachChild(n, scan);
  };
  scan(node);
  return found;
}

const enclosingFunction = (node: ts.Node): ts.Node | undefined => {
  let fn: ts.Node | undefined = node.parent;
  while (fn && !ts.isFunctionLike(fn)) fn = fn.parent;
  return fn;
};

/** The first name of an id expression: `settings._id` -> settings, `args.rows[0]` -> args. */
const rootName = (idText: string): string => idText.split(/[.[!?(]/)[0];

/** Is `<name>.orgId` compared with === or !== anywhere in the function? */
export const orgComparedIn = (fn: ts.Node | undefined, name: string, sf: ts.SourceFile): boolean => {
  let found = false;
  const pattern = new RegExp(`^${name.replace(/[$()]/g, "\\$&")}\\??\\.orgId$`);
  const scan = (node: ts.Node): void => {
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      if (op === ts.SyntaxKind.ExclamationEqualsEqualsToken || op === ts.SyntaxKind.EqualsEqualsEqualsToken) {
        for (const side of [node.left, node.right]) if (pattern.test(textOf(side, sf))) found = true;
      }
    }
    ts.forEachChild(node, scan);
  };
  if (fn) scan(fn);
  return found;
};

/** Every `return <expr>` of a function body, not looking into nested functions. */
function returnsOf(body: ts.Node): ts.ReturnStatement[] {
  const found: ts.ReturnStatement[] = [];
  const scan = (node: ts.Node): void => {
    if (ts.isReturnStatement(node)) found.push(node);
    if (!ts.isFunctionLike(node) || node === body) ts.forEachChild(node, scan);
  };
  scan(body);
  return found;
}

/** Does every return of a family helper hand back a row (or nothing) that is read under org scope? */
function returnsOrgRow(fn: Fn, env: DbEnv, depth: number): boolean {
  if (depth > 6) return false;
  const returns = returnsOf(fn.body);
  if (returns.length === 0) return false;
  return returns.every((statement) => {
    const expression = statement.expression ? unwrap(statement.expression) : undefined;
    if (!expression) return false;
    if (expression.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(expression) && expression.text === "undefined")) return true;
    if (ts.isIdentifier(expression)) return originOf(expression.text, statement, fn.module.sf, env, depth + 1) === "row";
    return orgScopedRow(expression, "__none__", enclosingFunction(statement), fn.module.sf, env, depth + 1);
  });
}

/**
 * Is the initializer a row of THIS org: an insert, a query with an orgId or websiteSettingsId index term, a call to a
 * family helper that itself returns only a row read under org scope, requireOwnedRow, or any other read whose orgId the
 * function compares? A read by a global key (by_domain, a get of a caller id) does not make the row the org's, however
 * a helper is handed an org: what counts is the helper's own returned row (round 6, Seat 2 N09).
 */
function orgScopedRow(init: ts.Expression, name: string, fn: ts.Node | undefined, sf: ts.SourceFile, env: DbEnv, depth: number): boolean {
  const value = unwrap(init);
  const text = textOf(value, sf);
  if (readsViaCtx(value, env) && /\.insert\(/.test(text)) return true;
  if (hasScopedIndex(value, env)) return true;
  if (ts.isCallExpression(value)) {
    const target = env.resolve(value);
    if (target?.kind === "primitive" && target.name === "requireOwnedRow") return true;
    if (target?.kind === "fn" && returnsOrgRow(target.fn, env, depth)) return true;
    if (!target && !readsViaCtx(value, env)) return false;
    return orgComparedIn(fn, name, sf);
  }
  if (!readsViaCtx(value, env)) return false;
  return orgComparedIn(fn, name, sf);
}

/**
 * Where the root of an id comes from, looking outwards from `from`: a row the door read or wrote
 * ("row"), a parameter of a helper ("param"), the caller's own input ("args"), or nothing known.
 */
export function originOf(name: string, from: ts.Node, sf: ts.SourceFile, env: DbEnv, depth = 0): "row" | "param" | "args" | "unknown" {
  if (name === "args") return "args";
  if (!/^[A-Za-z_$][\w$]*$/.test(name) || depth > 6) return "unknown";
  const binds = (pattern: ts.Node): boolean => new RegExp(`(^|[^\\w$.])${name.replace(/\$/g, "\\$")}($|[^\\w$])`).test(pattern.getText(sf));
  const viaSource = (source: ts.Expression): "row" | "param" | "args" | "unknown" => {
    const value = unwrap(source);
    const text = textOf(value, sf);
    const isCall = ts.isCallExpression(value) && env.resolve(value) !== undefined;
    if (readsViaCtx(value, env) || isCall) {
      return orgScopedRow(source, name, enclosingFunction(from), sf, env, depth) ? "row" : "unknown";
    }
    const sourceRoot = rootName(text);
    return sourceRoot === name ? "unknown" : originOf(sourceRoot, from, sf, env, depth + 1);
  };
  for (let scope: ts.Node | undefined = from.parent; scope; scope = scope.parent) {
    if (ts.isBlock(scope) || ts.isSourceFile(scope)) {
      for (const statement of scope.statements) {
        if (!ts.isVariableStatement(statement)) continue;
        for (const declaration of statement.declarationList.declarations) {
          const bound = ts.isIdentifier(declaration.name) ? declaration.name.text === name : binds(declaration.name);
          if (bound && declaration.initializer) return viaSource(declaration.initializer);
        }
      }
    }
    if ((ts.isForOfStatement(scope) || ts.isForInStatement(scope)) && ts.isVariableDeclarationList(scope.initializer)) {
      if (scope.initializer.declarations.some((declaration) => binds(declaration.name))) return viaSource(scope.expression);
    }
    if (ts.isFunctionLike(scope)) {
      const parameter = scope.parameters.find((candidate) => binds(candidate.name));
      if (parameter) {
        // A callback parameter of `rows.map((row) => ...)` takes the origin of `rows`.
        const call = scope.parent;
        if (ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression) && call.arguments.includes(scope as ts.Expression)) {
          return viaSource(call.expression.expression);
        }
        return "param";
      }
    }
  }
  return "unknown";
}

/**
 * What proves that a row acted on by id belongs to the org: `org` (the id IS the org), `owned` (the id goes
 * through requireOwnedRow in the same function), `compared` (the fetched row's orgId is compared in the same
 * function), and for writes also `row` (the id comes from a row this function read or inserted), or `unproven`.
 */
export function proofOf(call: ts.CallExpression, sf: ts.SourceFile, write: boolean, env: DbEnv): string {
  const idText = textOf(call.arguments[0], sf);
  if (env.scopedTerm("orgId", call.arguments[0], call) && /^(args\.)?orgId$/.test(idText)) return "org";
  const fn = enclosingFunction(call);
  if (!fn) return "unproven";
  let proof = "unproven";
  let bound: string | undefined;
  for (let up: ts.Node | undefined = call.parent; up && up !== fn; up = up.parent) {
    if (ts.isVariableDeclaration(up) && ts.isIdentifier(up.name)) {
      bound = up.name.text;
      break;
    }
  }
  const scan = (node: ts.Node): void => {
    const target = ts.isCallExpression(node) ? env.resolve(node) : undefined;
    if (ts.isCallExpression(node) && target?.kind === "primitive" && target.name === "requireOwnedRow" && node.arguments.slice(1).some((argument) => textOf(argument, sf) === idText)) proof = "owned";
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      if (op === ts.SyntaxKind.ExclamationEqualsEqualsToken || op === ts.SyntaxKind.EqualsEqualsEqualsToken) {
        for (const side of [node.left, node.right]) {
          const text = textOf(side, sf);
          if (bound && new RegExp(`^${bound}\\??\\.orgId$`).test(text) && proof === "unproven") proof = "compared";
          if (!bound && /\.orgId$/.test(text) && readsViaCtx(side, env) && /\.get\(/.test(text) && proof === "unproven") proof = "compared";
        }
      }
    }
    ts.forEachChild(node, scan);
  };
  scan(fn);
  if (proof !== "unproven" || !write) return proof;
  const origin = originOf(rootName(idText), call, sf, env);
  // A helper parameter or the caller's args can carry any id, so only a row this function read or wrote counts.
  return origin === "row" ? origin : "unproven";
}

/** One fact for a `ctx.db.<method>(...)` call, or undefined when the call is not a get or a write. */
export function dbOpFact(call: ts.CallExpression, method: string, sf: ts.SourceFile, env: DbEnv): string | undefined {
  if (!DB_OP_METHODS.has(method) || !call.arguments[0]) return undefined;
  if (method === "get") return `${textOf(call.arguments[0], sf)} [${proofOf(call, sf, false, env)}]`;
  if (method === "insert") {
    const table = stringLiteralOf(call.arguments[0]) ?? `?${textOf(call.arguments[0], sf)}`;
    return `insert ${table} [orgId=${insertedOrgId(call, sf)}]`;
  }
  return `${method} ${textOf(call.arguments[0], sf)} [${proofOf(call, sf, true, env)}]`;
}

/** The org a new row is filed under: the `orgId` property of the payload, looking through a local payload object. */
function insertedOrgId(call: ts.CallExpression, sf: ts.SourceFile): string {
  const payload = call.arguments[1] ? unwrap(call.arguments[1]) : undefined;
  const fromLiteral = (literal: ts.ObjectLiteralExpression): string | undefined => {
    for (const property of literal.properties) {
      if (ts.isShorthandPropertyAssignment(property) && property.name.text === "orgId") return "orgId";
      if (ts.isPropertyAssignment(property) && property.name.getText(sf) === "orgId") return textOf(property.initializer, sf);
      if (ts.isSpreadAssignment(property)) return "...spread";
    }
    return undefined;
  };
  if (payload && ts.isObjectLiteralExpression(payload)) return fromLiteral(payload) ?? "none";
  if (payload && ts.isIdentifier(payload)) {
    const fn = enclosingFunction(call);
    let found: string | undefined;
    const scan = (node: ts.Node): void => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === payload.text && node.initializer) {
        const init = unwrap(node.initializer);
        if (ts.isObjectLiteralExpression(init)) found = fromLiteral(init);
      }
      ts.forEachChild(node, scan);
    };
    if (fn) scan(fn);
    return found ?? `payload:${payload.text}`;
  }
  return payload ? `payload:${textOf(payload, sf)}` : "none";
}
