/**
 * SCRUM-1126 round 5 (B2). Every database access a website door makes is a census fact with the source of
 * the id it acts on: `ctx.db.get`, `patch`, `replace`, `delete` and `insert`. A write or a get by an id that
 * does not come from a row the door already read, from requireOwnedRow or from a compared orgId needs a
 * reasoned entry in the door table. Any use of `ctx.db` that is not a direct `ctx.db.<method>(` call (an
 * alias, `.call`, `.apply`, bracket access, a destructured `db`, passing the handle on) is reported, because
 * it hides which method touches which id.
 */
import ts from "typescript";
import { stringLiteralOf, textOf, unwrap } from "./websiteDoorModules";

const DIRECT_METHODS = new Set(["get", "patch", "replace", "delete", "insert", "query"]);
export const DB_OP_METHODS = new Set(["get", "patch", "replace", "delete", "insert"]);

const enclosingFunction = (node: ts.Node): ts.Node | undefined => {
  let fn: ts.Node | undefined = node.parent;
  while (fn && !ts.isFunctionLike(fn)) fn = fn.parent;
  return fn;
};

/** The first name of an id expression: `settings._id` -> settings, `args.rows[0]` -> args. */
const rootName = (idText: string): string => idText.split(/[.[!?(]/)[0];

/** Is `<name>.orgId` compared with === or !== anywhere in the function? */
const orgComparedIn = (fn: ts.Node | undefined, name: string, sf: ts.SourceFile): boolean => {
  let found = false;
  const scan = (node: ts.Node): void => {
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      if (op === ts.SyntaxKind.ExclamationEqualsEqualsToken || op === ts.SyntaxKind.EqualsEqualsEqualsToken) {
        for (const side of [node.left, node.right]) if (new RegExp(`^${name.replace(/\$/g, "\\$")}\\??\\.orgId$`).test(textOf(side, sf))) found = true;
      }
    }
    ts.forEachChild(node, scan);
  };
  if (fn) scan(fn);
  return found;
};

/**
 * Is the initializer a row of THIS org: an insert, a query with an orgId or websiteSettingsId index term, a helper
 * handed ctx and an org, or any other read whose orgId the function compares? A read by a global key (by_domain,
 * a get of a caller id) does not make the row the org's, so a write by its id needs the comparison (round 5, Seat 2 B3).
 */
const orgScopedRow = (init: ts.Expression, name: string, fn: ts.Node | undefined, sf: ts.SourceFile): boolean => {
  const value = unwrap(init);
  const text = textOf(value, sf);
  if (/\bctx\.db\.insert\(/.test(text)) return true;
  if (/\.query\(/.test(text) && /\.eq\("(orgId|websiteSettingsId)"/.test(text)) return true;
  if (ts.isCallExpression(value) && value.arguments[0] !== undefined && value.arguments[0].getText(sf) === "ctx") {
    if (value.arguments.slice(1).some((argument) => /orgId|websiteSettingsId|settings\._id/.test(textOf(argument, sf)))) return true;
  }
  if (!/\bctx\.(db|run(Query|Mutation))\b/.test(text) && !(ts.isCallExpression(value) && value.arguments[0]?.getText(sf) === "ctx")) return false;
  return orgComparedIn(fn, name, sf);
};

/**
 * Where the root of an id comes from, looking outwards from `from`: a row the door read or wrote
 * ("row"), a parameter of a helper ("param"), the caller's own input ("args"), or nothing known.
 */
function originOf(name: string, from: ts.Node, sf: ts.SourceFile, depth = 0): "row" | "param" | "args" | "unknown" {
  if (name === "args") return "args";
  if (!/^[A-Za-z_$][\w$]*$/.test(name) || depth > 4) return "unknown";
  const binds = (pattern: ts.Node): boolean => new RegExp(`(^|[^\\w$.])${name.replace(/\$/g, "\\$")}($|[^\\w$])`).test(pattern.getText(sf));
  const viaSource = (source: ts.Expression): "row" | "param" | "args" | "unknown" => {
    const text = textOf(unwrap(source), sf);
    if (/\bctx\.(db|run(Query|Mutation))\b/.test(text) || (ts.isCallExpression(unwrap(source)) && (unwrap(source) as ts.CallExpression).arguments[0]?.getText(sf) === "ctx")) {
      return orgScopedRow(source, name, enclosingFunction(from), sf) ? "row" : "unknown";
    }
    const sourceRoot = rootName(text);
    return sourceRoot === name ? "unknown" : originOf(sourceRoot, from, sf, depth + 1);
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
export function proofOf(call: ts.CallExpression, sf: ts.SourceFile, write: boolean): string {
  const idText = textOf(call.arguments[0], sf);
  if (/^(args\.)?orgId$/.test(idText)) return "org";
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
    if (ts.isCallExpression(node) && textOf(node.expression, sf) === "requireOwnedRow" && node.arguments.slice(1).some((argument) => textOf(argument, sf) === idText)) proof = "owned";
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      if (op === ts.SyntaxKind.ExclamationEqualsEqualsToken || op === ts.SyntaxKind.EqualsEqualsEqualsToken) {
        for (const side of [node.left, node.right]) {
          const text = textOf(side, sf);
          if (bound && new RegExp(`^${bound}\\??\\.orgId$`).test(text) && proof === "unproven") proof = "compared";
          if (!bound && /\.orgId$/.test(text) && text.includes("ctx.db.get") && proof === "unproven") proof = "compared";
        }
      }
    }
    ts.forEachChild(node, scan);
  };
  scan(fn);
  if (proof !== "unproven" || !write) return proof;
  const origin = originOf(rootName(idText), call, sf);
  // A helper parameter or the caller's args can carry any id, so only a row this function read or wrote counts.
  return origin === "row" ? origin : "unproven";
}

/** One fact for a `ctx.db.<method>(...)` call, or undefined when the call is not a get or a write. */
export function dbOpFact(call: ts.CallExpression, sf: ts.SourceFile): string | undefined {
  if (!ts.isPropertyAccessExpression(call.expression)) return undefined;
  const method = call.expression.name.text;
  if (!DB_OP_METHODS.has(method) || !call.arguments[0]) return undefined;
  if (method === "get") return `${textOf(call.arguments[0], sf)} [${proofOf(call, sf, false)}]`;
  if (method === "insert") {
    const table = stringLiteralOf(call.arguments[0]) ?? `?${textOf(call.arguments[0], sf)}`;
    return `insert ${table} [orgId=${insertedOrgId(call, sf)}]`;
  }
  return `${method} ${textOf(call.arguments[0], sf)} [${proofOf(call, sf, true)}]`;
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

/**
 * A use of `ctx.db` (or of a `db` handle) that is not a direct `.get(`, `.patch(`, `.replace(`, `.delete(`,
 * `.insert(` or `.query(` call, or an alias of ctx itself, hides which method touches which id.
 */
export function dbHandleProblem(node: ts.Node, sf: ts.SourceFile): string | undefined {
  if (ts.isVariableDeclaration(node) && node.initializer) {
    const init = unwrap(node.initializer);
    if (ts.isIdentifier(init) && init.text === "ctx") return `${textOf(node, sf)}: ctx is aliased, so the database calls on the alias cannot be read`;
  }
  if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
    const name = (node.propertyName ?? node.name).getText(sf);
    const source = ts.isVariableDeclaration(node.parent.parent) && node.parent.parent.initializer ? textOf(node.parent.parent.initializer, sf) : "";
    if (name === "db" && /^(ctx|\w+)$/.test(source)) return `{ db } is destructured from ${source}: the handle cannot be followed`;
  }
  if (ts.isElementAccessExpression(node) && /\bdb$/.test(textOf(node.expression, sf))) {
    return `${textOf(node, sf)}: bracket access to the database handle hides the method`;
  }
  // `ctx.scheduler`, `ctx.storage`, `ctx.auth`, `ctx.runQuery`...: only a direct call (of a method of the object, or of the run function itself).
  if (ts.isPropertyAccessExpression(node) && textOf(node.expression, sf) === "ctx" && node.name.text !== "db") {
    const member = node.name.text;
    const parent = node.parent;
    const direct = /^run(Query|Mutation|Action)$/.test(member)
      ? ts.isCallExpression(parent) && parent.expression === node
      : ts.isPropertyAccessExpression(parent) && parent.expression === node && ts.isCallExpression(parent.parent) && parent.parent.expression === parent;
    if (!direct) return `${textOf(node, sf)}: used as a value (alias or argument), so which method runs cannot be read`;
    return undefined;
  }
  if (!ts.isPropertyAccessExpression(node) || node.name.text !== "db") return undefined;
  if (textOf(node.expression, sf) !== "ctx") return `${textOf(node, sf)}: the database handle is reached through something other than ctx`;
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
    const method = parent.name.text;
    const grand = parent.parent;
    if (DIRECT_METHODS.has(method)) {
      if (ts.isCallExpression(grand) && grand.expression === parent) return undefined;
      return `${textOf(parent, sf)}: used as a value (alias, .call, .apply or a stored reference), so the id it acts on cannot be read`;
    }
    if (method === "system" && ts.isPropertyAccessExpression(grand) && grand.expression === parent && grand.name.text === "query") return undefined;
    return `${textOf(parent, sf)}: not a direct database method`;
  }
  return `${textOf(node, sf)}: the database handle is used as a value (alias, argument or return), so which method acts on which id cannot be read`;
}
