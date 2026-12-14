/** Source-module loading for the website door extractor: parsing, relative imports and the small shared helpers. */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { originalSymbol } from "./pilotAstBindings";
import { programOf } from "./websiteDoorProgram";

export function textOf(node: ts.Node, sf: ts.SourceFile): string {
  return node.getText(sf).replace(/\s+/g, " ").trim();
}

export function stringLiteralOf(node: ts.Node | undefined): string | undefined {
  return node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : undefined;
}

export function pushUnique<T>(list: T[], value: T) {
  if (!list.some((existing) => JSON.stringify(existing) === JSON.stringify(value))) list.push(value);
}

export type Fn = { name: string; module: Module; params: string[]; body: ts.Node; node: ts.SignatureDeclaration };
export type ImportRef = { file: string | undefined; name: string; specifier: string; unsupported?: "namespace" | "default" };
export type Module = {
  file: string;
  sf: ts.SourceFile;
  fns: Map<string, Fn>;
  imports: Map<string, ImportRef>;
  /** Top-level `const NAME = <literal | array | new Set(...)>`: data, not code to follow. */
  consts: Set<string>;
  /** Top-level names bound to an object or a constructed value: a method called on one cannot be followed. */
  opaque: Set<string>;
  /** True when the module declares a class: its methods cannot be followed by name. */
  hasClass: boolean;
};

export function resolveRelative(from: string, specifier: string): string | undefined {
  const target = path.resolve(path.dirname(from), specifier.replace(/\.js$/, ""));
  return [`${target}.ts`, path.join(target, "index.ts")].find((candidate) => existsSync(candidate));
}

export function loadModule(file: string, cache: Map<string, Module>, sources?: Map<string, string>): Module {
  const cached = cache.get(file);
  if (cached) return cached;
  // The checker only knows the program's own source files, so a file the program holds is parsed once, there.
  const sf =
    programOf(cache)?.program.getSourceFile(file) ??
    ts.createSourceFile(file, sources?.get(file) ?? readFileSync(file, "utf8"), ts.ScriptTarget.ESNext, true, ts.ScriptKind.TS);
  const mod: Module = { file, sf, fns: new Map(), imports: new Map(), consts: new Set(), opaque: new Set(), hasClass: false };
  const findClass = (node: ts.Node): void => {
    if (ts.isClassLike(node)) mod.hasClass = true;
    else ts.forEachChild(node, findClass);
  };
  findClass(sf);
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
        node: statement,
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
            node: init,
          });
        } else if (ts.isIdentifier(declaration.name) && init) {
          const data = unwrap(init);
          // A top-level object (or any other non-data value) whose methods are called: `STEPS.check(x)` runs code the census would never read.
          if (ts.isObjectLiteralExpression(data)) mod.opaque.add(declaration.name.text);
          // Argument validators (`{ a: v.string() }`, `v.union(...)`) and constant arithmetic hold no code: reading one hides nothing.
          const dataShaped = ts.isObjectLiteralExpression(data) || ts.isBinaryExpression(data) || (ts.isCallExpression(data) && ts.isPropertyAccessExpression(data.expression) && ts.isIdentifier(data.expression.expression) && data.expression.expression.text === "v");
          let holdsCode = false;
          const findCode = (n: ts.Node): void => { if (ts.isFunctionLike(n) || ts.isNewExpression(n)) holdsCode = true; else ts.forEachChild(n, findCode); };
          if (dataShaped) findCode(data);
          if (dataShaped && !holdsCode) mod.consts.add(declaration.name.text);
          if (ts.isNumericLiteral(data) || ts.isStringLiteral(data) || ts.isNoSubstitutionTemplateLiteral(data) || ts.isArrayLiteralExpression(data) || (ts.isNewExpression(data) && ts.isIdentifier(data.expression) && ["Set", "Map"].includes(data.expression.text))) {
            mod.consts.add(declaration.name.text);
          }
        }
      }
    }
  }
  return mod;
}

/** Strips parentheses, type assertions, non-null marks and `await`: `(await x as Foo)!` reads as `x`. */
export function unwrap(node: ts.Expression): ts.Expression {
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

/** Bindings or member expressions written by an assignment, excluding default values. */
export function assignmentTargets(expression: ts.Expression): ts.Expression[] {
  const target = unwrap(expression);
  if (ts.isObjectLiteralExpression(target)) {
    return target.properties.flatMap((property) => {
      if (ts.isShorthandPropertyAssignment(property)) return [property.name];
      if (ts.isPropertyAssignment(property)) return assignmentTargets(property.initializer);
      if (ts.isSpreadAssignment(property)) return assignmentTargets(property.expression);
      return [];
    });
  }
  if (ts.isArrayLiteralExpression(target)) {
    return target.elements.flatMap((element) => assignmentTargets(ts.isSpreadElement(element) ? element.expression : element));
  }
  if (ts.isBinaryExpression(target) && target.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    return assignmentTargets(target.left);
  }
  return ts.isOmittedExpression(target) ? [] : [target];
}

const reboundFunctions = new WeakMap<ts.SourceFile, Set<ts.Symbol>>();

function reassignsFunction(file: ts.SourceFile, symbol: ts.Symbol, checker: ts.TypeChecker): boolean {
  let rebound = reboundFunctions.get(file);
  if (!rebound) {
    const found = new Set<ts.Symbol>();
    const visit = (node: ts.Node): void => {
      if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
          node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
        for (const target of assignmentTargets(node.left)) {
          if (!ts.isIdentifier(target)) continue;
          const binding = ts.isShorthandPropertyAssignment(target.parent)
            ? checker.getShorthandAssignmentValueSymbol(target.parent)
            : checker.getSymbolAtLocation(target);
          if (binding?.valueDeclaration && ts.isFunctionDeclaration(binding.valueDeclaration)) found.add(binding);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
    reboundFunctions.set(file, found);
    rebound = found;
  }
  return rebound.has(symbol);
}

/** Follow the function's own declaration, including the actual target of a named re-export. */
export function familyFunction(
  reference: ts.Identifier,
  checker: ts.TypeChecker,
  cache: Map<string, Module>,
  inFamily: (file: string) => boolean,
  sources?: Map<string, string>,
): Fn | undefined {
  const symbol = ts.isShorthandPropertyAssignment(reference.parent)
    ? checker.getShorthandAssignmentValueSymbol(reference.parent)
    : checker.getSymbolAtLocation(reference);
  if (!symbol) return undefined;
  const binding = originalSymbol(symbol, checker);
  const declaration = binding.valueDeclaration;
  if (!declaration) return undefined;
  const file = path.resolve(declaration.getSourceFile().fileName);
  if (!inFamily(file)) return undefined;
  const target = loadModule(file, cache, sources);
  if (ts.isFunctionDeclaration(declaration) && declaration.name) {
    const fn = target.fns.get(declaration.name.text);
    if (fn?.node === declaration && !reassignsFunction(declaration.getSourceFile(), binding, checker)) return fn;
  }
  if (ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name) &&
      ts.isVariableDeclarationList(declaration.parent) && declaration.parent.flags & ts.NodeFlags.Const) {
    const fn = target.fns.get(declaration.name.text);
    if (fn?.node === declaration.initializer) return fn;
  }
  return undefined;
}
