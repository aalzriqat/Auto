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
const ORG_PRIMITIVES = new Set(["requireTenantAuth", "requireOwnedRow", "requireFeature", "requirePlanFeature", "hasPlanFeature", "resolveGeneratedLeadAssignee", "notifyUser"]);

export type OrgEnv = { checker: ts.TypeChecker; argRoots: Set<ts.Symbol>; invalidated: Set<ts.Symbol>; reassignments: Map<ts.Symbol, ts.Expression[]>; env: DbEnv };

/** `Id<"organizations">`, alone or in a union with undefined or null. */
function hasIdBrand(type: ts.Type, tableName: string, checker: ts.TypeChecker, at: ts.Node): boolean {
  const brand = checker.getPropertyOfType(type, "__tableName");
  if (brand) {
    const table = checker.getTypeOfSymbolAtLocation(brand, at);
    return table.isStringLiteral() && table.value === tableName;
  }
  return type.isUnion() && type.types.some((member) => hasIdBrand(member, tableName, checker, at));
}

function isOrgIdType(node: ts.TypeNode | undefined, checker: ts.TypeChecker): boolean {
  if (!node) return false;
  if (hasIdBrand(checker.getTypeFromTypeNode(node), "organizations", checker, node)) return true;
  if (ts.isParenthesizedTypeNode(node)) return isOrgIdType(node.type, checker);
  if (ts.isUnionTypeNode(node)) return node.types.some((member) => isOrgIdType(member, checker));
  if (!ts.isTypeReferenceNode(node) || !ts.isIdentifier(node.typeName) || node.typeName.text !== "Id") return false;
  const [table] = node.typeArguments ?? [];
  return table !== undefined && ts.isLiteralTypeNode(table) && ts.isStringLiteral(table.literal) && table.literal.text === "organizations";
}

/** Members of an options-object parameter type that hold an organisation id. */
function orgMembers(node: ts.TypeNode | undefined, checker: ts.TypeChecker): string[] {
  if (!node) return [];
  const type = checker.getTypeFromTypeNode(node);
  // Persisted rows carry authority through the row ownership check, not the options-object rule.
  if (checker.getPropertyOfType(type, "_id") && checker.getPropertyOfType(type, "_creationTime")) return [];
  return checker.getPropertiesOfType(type).filter((member) => {
    const memberType = checker.getTypeOfSymbolAtLocation(member, node);
    const declaration = member.valueDeclaration;
    return hasIdBrand(memberType, "organizations", checker, node) ||
      Boolean(declaration && ts.isPropertySignature(declaration) && isOrgIdType(declaration.type, checker));
  }).map((member) => member.name);
}

const hasQuestionDot = (node: ts.PropertyAccessExpression | ts.ElementAccessExpression): boolean => node.questionDotToken !== undefined;

export function resolveOrg(expression: ts.Expression, call: ts.CallExpression, oe: OrgEnv, depth = 0): string | undefined {
  if (depth > 4) return undefined;
  const e = unwrap(expression);
  const symbolOf = (id: ts.Identifier) =>
    ts.isShorthandPropertyAssignment(id.parent) && id.parent.name === id ? oe.checker.getShorthandAssignmentValueSymbol(id.parent) : oe.checker.getSymbolAtLocation(id);
  if (ts.isIdentifier(e)) {
    const symbol = symbolOf(e);
    if (!symbol || (oe.invalidated.has(symbol) || oe.reassignments.has(symbol))) return undefined;
    const declaration = symbol.valueDeclaration;
    if (!declaration) return undefined;
    // A helper's own organisation parameter: every call into that helper is traced here as well.
    if (ts.isParameter(declaration)) return isOrgIdType(declaration.type, oe.checker) ? "param" : undefined;
    if (ts.isVariableDeclaration(declaration) && declaration.initializer && ts.isIdentifier(declaration.name)) {
      return resolveOrg(declaration.initializer, call, oe, depth + 1);
    }
    if (ts.isBindingElement(declaration) && ts.isObjectBindingPattern(declaration.parent) && ts.isVariableDeclaration(declaration.parent.parent)) {
      const source = declaration.parent.parent.initializer ? unwrap(declaration.parent.parent.initializer) : undefined;
      const property = (declaration.propertyName ?? declaration.name).getText();
      if (source && ts.isIdentifier(source) && property === "orgId") {
        const sourceSymbol = symbolOf(source);
        if (sourceSymbol && oe.argRoots.has(sourceSymbol) && !oe.invalidated.has(sourceSymbol) && !oe.reassignments.has(sourceSymbol)) return "args";
      }
    }
    return undefined;
  }
  if (!ts.isPropertyAccessExpression(e) || hasQuestionDot(e) || e.name.text !== "orgId") return undefined;
  const base = unwrap(e.expression);
  if (!ts.isIdentifier(base)) return undefined;
  const symbol = symbolOf(base);
  if (!symbol || (oe.invalidated.has(symbol) || oe.reassignments.has(symbol))) return undefined;
  if (oe.argRoots.has(symbol)) return "args";
  const declaration = symbol.valueDeclaration;
  if (declaration && ts.isParameter(declaration) && orgMembers(declaration.type, oe.checker).includes("orgId")) return "param";
  if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer) return undefined;
  return resolveOrgFromRow(base, call, oe);
}

function resolveOrgFromRow(base: ts.Identifier, call: ts.CallExpression, oe: OrgEnv): "host" | "row" | undefined {
  const symbol = oe.checker.getSymbolAtLocation(base);
  const declaration = symbol?.valueDeclaration;
  if (!symbol || oe.invalidated.has(symbol) || oe.reassignments.has(symbol) || !declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer) return undefined;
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

function settingsIdType(node: ts.Node, oe: OrgEnv): boolean {
  return hasIdBrand(oe.checker.getTypeAtLocation(node), "websiteSettings", oe.checker, node);
}

function settingsDocType(node: ts.Node, oe: OrgEnv): boolean {
  const documentType = oe.checker.getTypeAtLocation(node);
  const id = oe.checker.getPropertyOfType(documentType, "_id");
  return id !== undefined && hasIdBrand(oe.checker.getTypeOfSymbolAtLocation(id, node), "websiteSettings", oe.checker, node);
}

function settingsRow(value: ts.Expression, call: ts.CallExpression, oe: OrgEnv, depth: number): boolean {
  if (depth > 5) return false;
  const row = unwrap(value);
  if (ts.isObjectLiteralExpression(row)) {
    // Publish creates a new projection object by spreading a scoped settings document.
    const spreads = row.properties.filter(ts.isSpreadAssignment);
    return spreads.length === 1 && row.properties.every((property) => ts.isSpreadAssignment(property) ||
      (property.name && ts.isIdentifier(property.name) && property.name.text !== "_id" && property.name.text !== "orgId")) &&
      settingsRow(spreads[0].expression, call, oe, depth + 1);
  }
  if (ts.isCallExpression(row) && isSettingsDbCall(row, "get", oe)) {
    return row.arguments[0] !== undefined && settingsIdFrom(row.arguments[0], call, oe, depth + 1);
  }
  if (!ts.isIdentifier(row)) return false;
  const symbol = oe.checker.getSymbolAtLocation(row);
  const declaration = symbol?.valueDeclaration;
  if (!symbol || oe.invalidated.has(symbol) || !declaration) return false;
  const reassignments = oe.reassignments.get(symbol) ?? [];
  if (!reassignments.every((source) => settingsRow(source, call, oe, depth + 1))) return false;
  if (ts.isParameter(declaration)) return settingsDocType(declaration, oe);
  if (!ts.isVariableDeclaration(declaration) || !declaration.initializer) return false;
  return originOf(row.text, call, row.getSourceFile(), oe.env) === "row" ||
    settingsRow(declaration.initializer, call, oe, depth + 1);
}

function isSettingsDbCall(call: ts.CallExpression, method: string, oe: OrgEnv): boolean {
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== method) return false;
  const db = callee.expression;
  return ts.isPropertyAccessExpression(db) && db.name.text === "db" &&
    ts.isIdentifier(db.expression) && oe.env.isCtx(db.expression);
}

export function settingsIdFrom(value: ts.Expression, call: ts.CallExpression, oe: OrgEnv, depth = 0): boolean {
  if (depth > 5) return false;
  const id = unwrap(value);
  if (ts.isPropertyAccessExpression(id)) {
    if (id.name.text === "_id" && settingsIdType(id, oe)) return settingsRow(id.expression, call, oe, depth + 1);
    if (id.name.text !== "websiteSettingsId" || !settingsIdType(id, oe)) return false;
    const root = unwrap(id.expression);
    return ts.isIdentifier(root) && resolveOrgFromRow(root, call, oe) === "host";
  }
  if (!ts.isIdentifier(id) || !settingsIdType(id, oe)) return false;
  const symbol = oe.checker.getSymbolAtLocation(id);
  const declaration = symbol?.valueDeclaration;
  if (!symbol || oe.invalidated.has(symbol) || oe.reassignments.has(symbol) || !declaration) return false;
  if (ts.isParameter(declaration)) return true;
  if (!ts.isVariableDeclaration(declaration) || !declaration.initializer) return false;
  const init = unwrap(declaration.initializer);
  return (ts.isCallExpression(init) && isSettingsDbCall(init, "insert", oe) &&

    init.arguments[0] !== undefined && ts.isStringLiteral(init.arguments[0]) && init.arguments[0].text === "websiteSettings") ||
    settingsIdFrom(init, call, oe, depth + 1);
}

/** The object literal an options argument is: written inline, or a const initialised with one. */
function objectOf(argument: ts.Expression, oe: OrgEnv, depth = 0): ts.ObjectLiteralExpression | undefined {
  const e = unwrap(argument);
  if (ts.isObjectLiteralExpression(e)) return e;
  if (ts.isIdentifier(e) && depth < 2) {
    const symbol = oe.checker.getSymbolAtLocation(e);
    if (!symbol || (oe.invalidated.has(symbol) || oe.reassignments.has(symbol))) return undefined;
    const declaration = symbol.valueDeclaration;
    if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer) return objectOf(declaration.initializer, oe, depth + 1);
  }
  return undefined;
}

function propertyName(name: ts.PropertyName | undefined): string | undefined {
  if (name && (ts.isIdentifier(name) || ts.isStringLiteral(name))) return name.text;
  return undefined;
}

/** Exposes an unambiguous orgId value from a data write or a platform options object. */
export function orgIdProperty(argument: ts.Expression, oe: OrgEnv): ts.Expression | undefined {
  const literal = objectOf(argument, oe);
  if (!literal || literal.properties.some((property) => {
    if (property.name && ts.isComputedPropertyName(property.name)) return true;
    if (!ts.isSpreadAssignment(property)) return false;
    const type = oe.checker.getTypeAtLocation(property.expression);
    return Boolean(type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) ||
      oe.checker.getPropertiesOfType(type).length === 0 ||
      Boolean(oe.checker.getPropertyOfType(type, "orgId")) ||
      oe.checker.getIndexInfosOfType(type).length > 0 || type.isUnion();
  })) return undefined;
  const matches = literal.properties.filter((property) => propertyName(property.name) === "orgId");
  if (matches.length !== 1) return undefined;
  const property = matches[0];
  if (ts.isShorthandPropertyAssignment(property)) return property.name;
  if (ts.isPropertyAssignment(property)) return property.initializer;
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
  const noteObject = (argument: ts.Expression, members: string[], where: string): void => {
    const literal = objectOf(argument, oe);
    if (!literal || literal.properties.some((property) => ts.isSpreadAssignment(property) ||
        (property.name && ts.isComputedPropertyName(property.name)))) {
      problems.push(`${textOf(argument, sf)}: the options object passed to ${where} is not a plain object, so its organisation cannot be traced`);
      return;
    }
    for (const member of members) {
      const matches = literal.properties.filter((candidate) => propertyName(candidate.name) === member);
      if (matches.length > 1) {
        problems.push(`${where}: the options object supplies ${member} more than once`);
        continue;
      }
      const [property] = matches;
      if (!property) continue;
      if (ts.isShorthandPropertyAssignment(property)) note(property.name, resolveOrg(property.name, call, oe, 0), where);
      else if (ts.isPropertyAssignment(property)) note(property.initializer, resolveOrg(property.initializer, call, oe, 0), where);
      else problems.push(`${textOf(property, sf)}: ${member} of the options passed to ${where} is not a plain property`);
    }
  };
  if (callee.kind === "primitive") {
    if (ORG_PRIMITIVES.has(callee.name) && call.arguments[1]) note(call.arguments[1], resolveOrg(call.arguments[1], call, oe, 0), callee.name);
    const optionsIndex = callee.name === "writeAuditLog" ? 2 : callee.name === "recordLeadCreated" ? 1 : undefined;
    if (optionsIndex !== undefined && call.arguments[optionsIndex]) {
      const options = call.arguments[optionsIndex];
      const org = orgIdProperty(options, oe);
      note(org ?? options, org && resolveOrg(org, call, oe), callee.name);
    }
    return { facts, problems };
  }
  callee.fn.node.parameters.forEach((parameter, index) => {
    const argument = call.arguments[index];
    if (!argument) return;
    const where = `${callee.fn.name}(...)`;
    if (isOrgIdType(parameter.type, oe.checker)) return note(argument, resolveOrg(argument, call, oe, 0), where);
    if (settingsIdType(parameter, oe) && !settingsIdFrom(argument, call, oe)) {
      problems.push(`${textOf(argument, sf)}: the website settings id passed to ${where} is not scoped to the website`);
    }
    if (settingsDocType(parameter, oe) && !settingsRow(argument, call, oe, 0)) {
      problems.push(`${textOf(argument, sf)}: the website settings passed to ${where} are not scoped to the website`);
    }
    const members = orgMembers(parameter.type, oe.checker);
    if (members.length === 0) return;
    // The door's own `args` handed on whole (a handler moved to a delegated function): its organisation is the caller's own.
    const whole = unwrap(argument);
    const wholeSymbol = ts.isIdentifier(whole) ? oe.checker.getSymbolAtLocation(whole) : undefined;
    if (wholeSymbol && oe.argRoots.has(wholeSymbol) && !oe.invalidated.has(wholeSymbol) && !oe.reassignments.has(wholeSymbol)) {
      for (const member of members) {
        if (member === "orgId") facts.push(`${whole.getText()}.${member} [args]`);
        else problems.push(`${whole.getText()}.${member}: only the authorised orgId field of the door arguments can be forwarded as an organisation`);
      }
      return;
    }
    noteObject(argument, members, where);
  });
  return { facts, problems };
}
