/**
 * SCRUM-1126 round 6 (Seat 1 B2). At every call into a website helper (or a platform primitive that takes an org), the
 * argument bound to an organisation parameter is traced to where it came from. A parameter is an organisation parameter
 * because its declared type is `Id<"organizations">` (or an options object with such a member), never because of what it
 * is called. An argument resolves when it is the door's own `args.orgId`, a helper's own organisation parameter (traced at
 * that helper's call sites), the `orgId` of a row the function read under org scope, or the `orgId` of the row a public
 * host resolved to. Anything else (`(org as any).parentOrgId`, `user.homeOrgId`, a spread) is reported as unresolved.
 */
import ts from "typescript";
import { originOf, type Callee, type DbEnv } from "./websiteDoorDbOps";
import { textOf, unwrap } from "./websiteDoorModules";

/** Platform primitives whose second argument is the organisation the call acts for. */
const ORG_PRIMITIVES = new Set(["requireTenantAuth", "requireOwnedRow", "requireFeature", "requirePlanFeature", "hasPlanFeature", "resolveGeneratedLeadAssignee"]);

export type OrgEnv = { checker: ts.TypeChecker; argRoots: Set<ts.Symbol>; env: DbEnv };

/** `Id<"organizations">`, alone or in a union with undefined or null. */
function isOrgIdType(node: ts.TypeNode | undefined): boolean {
  if (!node) return false;
  if (ts.isParenthesizedTypeNode(node)) return isOrgIdType(node.type);
  if (ts.isUnionTypeNode(node)) return node.types.some((member) => isOrgIdType(member));
  if (!ts.isTypeReferenceNode(node) || !ts.isIdentifier(node.typeName) || node.typeName.text !== "Id") return false;
  const [table] = node.typeArguments ?? [];
  return table !== undefined && ts.isLiteralTypeNode(table) && ts.isStringLiteral(table.literal) && table.literal.text === "organizations";
}

/** Members of an options-object parameter type that hold an organisation id. */
function orgMembers(node: ts.TypeNode | undefined): string[] {
  if (!node || !ts.isTypeLiteralNode(node)) return [];
  return node.members.filter((member): member is ts.PropertySignature => ts.isPropertySignature(member) && isOrgIdType(member.type)).map((member) => member.name.getText());
}

const hasQuestionDot = (node: ts.PropertyAccessExpression | ts.ElementAccessExpression): boolean => node.questionDotToken !== undefined;

function resolveOrg(expression: ts.Expression, call: ts.CallExpression, oe: OrgEnv, depth: number): string | undefined {
  if (depth > 4) return undefined;
  const e = unwrap(expression);
  const symbolOf = (id: ts.Identifier) =>
    ts.isShorthandPropertyAssignment(id.parent) && id.parent.name === id ? oe.checker.getShorthandAssignmentValueSymbol(id.parent) : oe.checker.getSymbolAtLocation(id);
  if (ts.isIdentifier(e)) {
    const declaration = symbolOf(e)?.valueDeclaration;
    if (!declaration) return undefined;
    // A helper's own organisation parameter: every call into that helper is traced here as well.
    if (ts.isParameter(declaration)) return isOrgIdType(declaration.type) ? "param" : undefined;
    if (ts.isVariableDeclaration(declaration) && declaration.initializer && ts.isIdentifier(declaration.name)) {
      return resolveOrg(declaration.initializer, call, oe, depth + 1);
    }
    if (ts.isBindingElement(declaration) && ts.isObjectBindingPattern(declaration.parent) && ts.isVariableDeclaration(declaration.parent.parent)) {
      const source = declaration.parent.parent.initializer ? unwrap(declaration.parent.parent.initializer) : undefined;
      const property = (declaration.propertyName ?? declaration.name).getText();
      if (source && ts.isIdentifier(source) && property === "orgId") {
        const sourceSymbol = symbolOf(source);
        if (sourceSymbol && oe.argRoots.has(sourceSymbol)) return "args";
      }
    }
    return undefined;
  }
  if (!ts.isPropertyAccessExpression(e) || hasQuestionDot(e) || e.name.text !== "orgId") return undefined;
  const base = unwrap(e.expression);
  if (!ts.isIdentifier(base)) return undefined;
  const symbol = symbolOf(base);
  if (!symbol) return undefined;
  if (oe.argRoots.has(symbol)) return "args";
  const declaration = symbol.valueDeclaration;
  if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer) return undefined;
  // A row read through the host's own domain index names the dealership the host belongs to. It is never the caller's own row,
  // even when the function also compares other rows against its orgId, so this is decided before the org-scope rule.
  let byDomain = false;
  const scan = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "withIndex") {
      const [index] = node.arguments;
      if (index && ts.isStringLiteralLike(index) && index.text === "by_domain") byDomain = true;
    }
    ts.forEachChild(node, scan);
  };
  scan(declaration.initializer);
  if (byDomain) return "host";
  return originOf(base.text, call, call.getSourceFile(), oe.env) === "row" ? "row" : undefined;
}

/** The object literal an options argument is: written inline, or a const initialised with one. */
function objectOf(argument: ts.Expression, oe: OrgEnv, depth = 0): ts.ObjectLiteralExpression | undefined {
  const e = unwrap(argument);
  if (ts.isObjectLiteralExpression(e)) return e;
  if (ts.isIdentifier(e) && depth < 2) {
    const declaration = oe.checker.getSymbolAtLocation(e)?.valueDeclaration;
    if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer) return objectOf(declaration.initializer, oe, depth + 1);
  }
  return undefined;
}

/** One fact per organisation argument of the call, and one problem per argument that does not trace to the caller's org. */
export function traceOrgArgs(call: ts.CallExpression, callee: Callee, oe: OrgEnv): { facts: string[]; problems: string[] } {
  const facts: string[] = [];
  const problems: string[] = [];
  const sf = call.getSourceFile();
  const note = (value: ts.Expression, label: string | undefined, where: string) => {
    if (label) facts.push(`${textOf(unwrap(value), sf)} [${label}]`);
    else problems.push(`${textOf(value, sf)}: the organisation passed to ${where} does not trace to args.orgId, a helper's own organisation parameter, or the orgId of a row read under org scope`);
  };
  if (callee.kind === "primitive") {
    if (ORG_PRIMITIVES.has(callee.name) && call.arguments[1]) note(call.arguments[1], resolveOrg(call.arguments[1], call, oe, 0), callee.name);
    return { facts, problems };
  }
  callee.fn.node.parameters.forEach((parameter, index) => {
    const argument = call.arguments[index];
    if (!argument) return;
    const where = `${callee.fn.name}(...)`;
    if (isOrgIdType(parameter.type)) return note(argument, resolveOrg(argument, call, oe, 0), where);
    const members = orgMembers(parameter.type);
    if (members.length === 0) return;
    // The door's own `args` handed on whole (a handler moved to a delegated function): its organisation is the caller's own.
    const whole = unwrap(argument);
    const wholeSymbol = ts.isIdentifier(whole) ? oe.checker.getSymbolAtLocation(whole) : undefined;
    if (wholeSymbol && oe.argRoots.has(wholeSymbol)) {
      members.forEach((member) => facts.push(`${whole.getText()}.${member} [args]`));
      return;
    }
    const literal = objectOf(argument, oe);
    if (!literal || literal.properties.some((property) => ts.isSpreadAssignment(property))) {
      problems.push(`${textOf(argument, sf)}: the options object passed to ${where} is not a plain object, so its organisation cannot be traced`);
      return;
    }
    for (const member of members) {
      const property = literal.properties.find((candidate) => candidate.name?.getText() === member);
      if (!property) continue;
      if (ts.isShorthandPropertyAssignment(property)) note(property.name, resolveOrg(property.name, call, oe, 0), where);
      else if (ts.isPropertyAssignment(property)) note(property.initializer, resolveOrg(property.initializer, call, oe, 0), where);
      else problems.push(`${textOf(property, sf)}: ${member} of the options passed to ${where} is not a plain property`);
    }
  });
  return { facts, problems };
}
