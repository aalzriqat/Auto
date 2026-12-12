/**
 * SCRUM-1126 round 6 (B4, V1). Two things about a registration that the door walk cannot see by itself:
 * a registration that is not a door of the table (an `httpAction`, or any wrapper call in a family module), and the
 * arguments a door's validator marks optional, read through the checker so `args: someConst` and spreads count.
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { originalSymbol } from "./pilotAstBindings";
import { createDoorProgram } from "./websiteDoorProgram";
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

/** Every registration outside the object-form Convex doors declared in the entry module. */
export function unlistedRegistrations(entryFile: string, sources?: Map<string, string>): string[] {
  const entry = path.resolve(entryFile);
  const entryDir = path.dirname(entry);
  const files = familyFiles(entry, sources);
  const { program, checker } = createDoorProgram(entry, sources, files);
  const problems: string[] = [];

  const builderFrom = (imported: ts.Node, name: string): string | undefined => {
    if (!ts.isImportDeclaration(imported) || !ts.isStringLiteral(imported.moduleSpecifier) || !REGISTRATION.test(name)) return undefined;
    const moduleSpecifier = imported.moduleSpecifier.text;
    const relative = path.relative(entryDir, path.resolve(path.dirname(imported.getSourceFile().fileName), moduleSpecifier))
      .split(path.sep).join("/").replace(/\.[jt]s$/, "");
    if (moduleSpecifier === "convex/server" || relative === "_generated/server" || relative === "functions") return name;
    return undefined;
  };

  // Follow the checker binding, including a local immutable alias of an imported builder.
  const builderOf = (expression: ts.Expression, seen = new Set<ts.Symbol>()): string | undefined => {
    const callee = unwrap(expression);
    if (ts.isPropertyAccessExpression(callee)) {
      const binding = checker.getSymbolAtLocation(callee.expression)?.declarations?.find(ts.isNamespaceImport);
      if (binding) return builderFrom(binding.parent.parent, callee.name.text);
    }
    if (!ts.isIdentifier(callee) && !ts.isPropertyAccessExpression(callee)) return undefined;
    const symbol = checker.getSymbolAtLocation(callee);
    if (!symbol || seen.has(symbol)) return undefined;
    seen.add(symbol);
    const imported = symbol.declarations?.find(ts.isImportSpecifier);
    if (imported) {
      const found = builderFrom(imported.parent.parent.parent, (imported.propertyName ?? imported.name).text);
      if (found) return found;
    }
    const declaration = originalSymbol(symbol, checker).valueDeclaration;
    if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer &&
        ts.isVariableDeclarationList(declaration.parent) && declaration.parent.flags & ts.NodeFlags.Const) {
      return builderOf(declaration.initializer, seen);
    }
    return undefined;
  };

  for (const file of files) {
    const sf = program.getSourceFile(file);
    if (!sf) {
      problems.push(`${path.basename(file)}: could not inspect registrations`);
      continue;
    }
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const builder = builderOf(node.expression);
        if (builder) {
          const config = node.arguments[0];
          const declaration = node.parent;
          const statement = ts.isVariableDeclaration(declaration) ? declaration.parent.parent : undefined;
          const isDoor = file === entry && !/^httpaction/i.test(builder) &&
            statement !== undefined && ts.isVariableStatement(statement) && statement.parent === sf &&
            statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) &&
            config !== undefined && ts.isObjectLiteralExpression(config) &&
            config.properties.some((property) => property.name?.getText(sf) === "handler");
          if (!isDoor) {
            const name = ts.isVariableDeclaration(declaration) ? declaration.name.getText(sf) : node.expression.getText(sf);
            problems.push(`${path.basename(file)}: ${name} is a ${builder} registration that is not a door of the door table`);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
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
