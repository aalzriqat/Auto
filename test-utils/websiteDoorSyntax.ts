/** Syntax helpers of the door census: the registrations of a module, a plain property chain, a callee's first name. */
import ts from "typescript";
import { textOf, unwrap } from "./websiteDoorModules";

export function collectDoors(sf: ts.SourceFile): Array<{ door: string; kind: string; node: ts.CallExpression }> {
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

/** `a.b[c].d` as text, looking through casts and `?.`; undefined when the expression is anything but a plain chain. */
export function chainText(node: ts.Expression, sf: ts.SourceFile): string | undefined {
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
export function rootIdentifier(node: ts.Expression): ts.Identifier | undefined {
  const inner = unwrap(node);
  if (ts.isIdentifier(inner)) return inner;
  if (ts.isPropertyAccessExpression(inner) || ts.isElementAccessExpression(inner)) return rootIdentifier(inner.expression);
  return undefined;
}

