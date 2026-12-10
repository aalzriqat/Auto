/**
 * SCRUM-1126 round 6 (B4, V1). Two things about a registration that the door walk cannot see by itself:
 * a registration that is not a door of the table (an `httpAction`, or any wrapper call in a family module), and the
 * arguments a door's validator marks optional, read through the checker so `args: someConst` and spreads count.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { PLATFORM_PRIMITIVES } from "./websiteDoorPlatform";
import { unwrap } from "./websiteDoorModules";

const REGISTRATION = /^(internal)?(query|mutation|action)(generic)?$|^httpaction(generic)?$/i;

function familyFiles(entry: string, sources?: Map<string, string>): string[] {
  const dir = path.dirname(entry);
  const family = path.join(dir, "utils", path.basename(entry, ".ts"));
  const found = new Set<string>([entry]);
  const walk = (folder: string): void => {
    if (!existsSync(folder)) return;
    for (const name of readdirSync(folder)) {
      const file = path.join(folder, name);
      if (statSync(file).isDirectory()) walk(file);
      else if (name.endsWith(".ts") && !name.endsWith(".test.ts")) found.add(file);
    }
  };
  walk(family);
  for (const name of existsSync(dir) ? readdirSync(dir) : []) {
    if (/^website.*\.ts$/.test(name) && !name.endsWith(".test.ts")) found.add(path.join(dir, name));
  }
  for (const file of sources?.keys() ?? []) if (file.startsWith(family + path.sep) || path.dirname(file) === dir) found.add(file);
  return [...found];
}

/** Every top-level registration (query, mutation, action, httpAction, internal or Generic) of the entry or its family that is not a door. */
export function unlistedRegistrations(entryFile: string, sources?: Map<string, string>): string[] {
  const entry = path.resolve(entryFile);
  const entryDir = path.dirname(entry);
  const problems: string[] = [];
  for (const file of familyFiles(entry, sources)) {
    const sf = ts.createSourceFile(file, sources?.get(file) ?? readFileSync(file, "utf8"), ts.ScriptTarget.ESNext, true, ts.ScriptKind.TS);
    const wrappers = new Set<string>();
    for (const statement of sf.statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
      const bindings = statement.importClause?.namedBindings;
      if (!bindings || !ts.isNamedImports(bindings)) continue;
      const specifier = statement.moduleSpecifier.text;
      for (const element of bindings.elements) {
        const imported = (element.propertyName ?? element.name).text;
        const key = `${path.relative(entryDir, path.resolve(path.dirname(file), specifier)).split(path.sep).join("/")}#${imported}`;
        if ((specifier === "convex/server" && REGISTRATION.test(imported)) || PLATFORM_PRIMITIVES[key] === "the Convex registration wrapper") wrappers.add(element.name.text);
      }
    }
    const check = (initializer: ts.Expression | undefined, name: string): void => {
      const call = initializer ? unwrap(initializer) : undefined;
      if (!call || !ts.isCallExpression(call) || !ts.isIdentifier(call.expression) || !wrappers.has(call.expression.text)) return;
      const config = call.arguments[0];
      const isDoor = file === entry && config !== undefined && ts.isObjectLiteralExpression(config) && config.properties.some((property) => property.name?.getText(sf) === "handler");
      if (!isDoor) problems.push(`${path.basename(file)}: ${name} is a ${call.expression.text} registration that is not a door of the door table`);
    };
    for (const statement of sf.statements) {
      if (ts.isVariableStatement(statement)) for (const declaration of statement.declarationList.declarations) check(declaration.initializer, declaration.name.getText(sf));
      if (ts.isExportAssignment(statement)) check(statement.expression, "export default");
    }
  }
  return problems;
}

type Field = { name: string; optional: boolean };

/** The fields of an args validator, following a constant, an imported constant, a spread and `v.object({...})`. */
function fieldsOf(expression: ts.Expression, checker: ts.TypeChecker, depth = 0): Field[] {
  if (depth > 5) return [];
  const e = unwrap(expression);
  const isOptional = (value: ts.Expression): boolean => {
    const call = unwrap(value);
    return ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === "optional";
  };
  const declarationOf = (node: ts.Node): ts.VariableDeclaration | undefined => {
    let symbol = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    const declaration = symbol?.valueDeclaration;
    return declaration && ts.isVariableDeclaration(declaration) ? declaration : undefined;
  };
  if (ts.isObjectLiteralExpression(e)) {
    return e.properties.flatMap((property): Field[] => {
      if (ts.isSpreadAssignment(property)) return fieldsOf(property.expression, checker, depth + 1);
      const name = property.name ? (ts.isStringLiteralLike(property.name) ? property.name.text : property.name.getText()) : "?";
      if (ts.isPropertyAssignment(property)) return [{ name, optional: isOptional(property.initializer) }];
      if (ts.isShorthandPropertyAssignment(property)) {
        const initializer = declarationOf(property.name)?.initializer;
        return [{ name, optional: initializer !== undefined && isOptional(initializer) }];
      }
      return [];
    });
  }
  if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && e.expression.name.text === "object" && e.arguments[0]) return fieldsOf(e.arguments[0], checker, depth + 1);
  if (ts.isIdentifier(e) || ts.isPropertyAccessExpression(e)) {
    const initializer = declarationOf(e)?.initializer;
    return initializer ? fieldsOf(initializer, checker, depth + 1) : [];
  }
  return [];
}

/** Names of the arguments a registration's `args` validator marks `v.optional(...)`. */
export function optionalArgsOf(registration: ts.CallExpression, checker: ts.TypeChecker): string[] {
  const config = registration.arguments[0];
  if (!config || !ts.isObjectLiteralExpression(config)) return [];
  for (const property of config.properties) {
    if (property.name?.getText() !== "args") continue;
    const source = ts.isPropertyAssignment(property) ? property.initializer : ts.isShorthandPropertyAssignment(property) ? property.name : undefined;
    return source ? [...new Set(fieldsOf(source, checker).filter((field) => field.optional).map((field) => field.name))] : [];
  }
  return [];
}
