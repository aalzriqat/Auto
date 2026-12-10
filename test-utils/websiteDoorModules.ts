/** Source-module loading for the website door extractor: parsing, relative imports and the small shared helpers. */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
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
