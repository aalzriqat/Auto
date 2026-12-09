/**
 * SCRUM-1126. Derives, with the TypeScript compiler (not a regex), the conditions
 * each registered function in convex/websites.ts evaluates: who may call it, which
 * rows it must prove are the caller's, which plan gate refuses it, which rate
 * limits and Turnstile check stand in front of it, and which paid registrar calls
 * sit behind it. Calls reached through local helpers are followed.
 *
 * The permission cross product and its census are built from this output, so a
 * new door or a changed condition cannot slip past them by being left off a
 * hand-written list.
 */
import ts from "typescript";
import { PERMISSIONS } from "../convex/utils/permissions";

export type DoorFacts = {
  door: string;
  /** The registration wrapper: query, mutation, action, internalQuery, internalMutation ... */
  kind: string;
  /** One entry per requireTenantAuth call, each holding that call's permission values. */
  permissions: string[][];
  /** Tables named in requireOwnedRow calls (a caller-supplied row id proven to belong to the org). */
  ownedRows: string[];
  /** "require:<gate>" for requireFeature / requirePlanFeature, "has:<gate>" for hasPlanFeature. */
  planGates: string[];
  /** Rate limit names, from rateLimiter.limit calls and from helpers that wrap it. */
  rateLimits: string[];
  /** True when the door reaches the Cloudflare Turnstile siteverify check. */
  turnstile: boolean;
  /** domainRegistrarService methods the door calls (paid provider boundary). */
  registrar: string[];
  /** Other registered functions this door runs through ctx.runMutation / runQuery / runAction. */
  internalCalls: string[];
  /** Every comparison of an orgId against another org id (the in-body tenancy conditions). */
  orgGuards: string[];
  /** Document-state fields a branch condition reads (status, enabled, isDeleted ...): the state axes. */
  stateGuards: string[];
};

const STATE_FIELDS = new Set(["status", "enabled", "isDeleted", "isActive", "expiresAt", "isPrimary", "available"]);

const permissionValues: Record<string, string> = PERMISSIONS;

function textOf(node: ts.Node, sf: ts.SourceFile): string {
  return node.getText(sf).replace(/\s+/g, " ").trim();
}

function stringLiteralOf(node: ts.Node | undefined): string | undefined {
  return node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : undefined;
}

function pushUnique<T>(list: T[], value: T) {
  if (!list.some((existing) => JSON.stringify(existing) === JSON.stringify(value))) list.push(value);
}

type LocalFunction = {
  name: string;
  params: string[];
  body: ts.Node;
};

function collectLocalFunctions(sf: ts.SourceFile): Map<string, LocalFunction> {
  const locals = new Map<string, LocalFunction>();
  for (const statement of sf.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name && statement.body) {
      locals.set(statement.name.text, {
        name: statement.name.text,
        params: statement.parameters.map((p) => p.name.getText(sf)),
        body: statement.body,
      });
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        const init = declaration.initializer;
        if (
          ts.isIdentifier(declaration.name) &&
          init &&
          (ts.isArrowFunction(init) || ts.isFunctionExpression(init))
        ) {
          locals.set(declaration.name.text, {
            name: declaration.name.text,
            params: init.parameters.map((p) => p.name.getText(sf)),
            body: init.body,
          });
        }
      }
    }
  }
  return locals;
}

/** The registered functions: `export const x = wrapper({ ..., handler })`. */
function collectDoors(sf: ts.SourceFile): Array<{ door: string; kind: string; node: ts.CallExpression }> {
  const doors: Array<{ door: string; kind: string; node: ts.CallExpression }> = [];
  for (const statement of sf.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    const exported = statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    if (!exported) continue;
    for (const declaration of statement.declarationList.declarations) {
      const init = declaration.initializer;
      if (!ts.isIdentifier(declaration.name) || !init || !ts.isCallExpression(init)) continue;
      if (!ts.isIdentifier(init.expression)) continue;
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

function permissionOf(element: ts.Expression, sf: ts.SourceFile): string {
  if (ts.isPropertyAccessExpression(element) && element.expression.getText(sf) === "PERMISSIONS") {
    return permissionValues[element.name.text] ?? `?unknown PERMISSIONS.${element.name.text}`;
  }
  return `?${textOf(element, sf)}`;
}

function isOrgIdOperand(node: ts.Node, sf: ts.SourceFile): boolean {
  return /(^|\.)orgId$/.test(textOf(node, sf));
}

function factsFor(
  door: string,
  kind: string,
  root: ts.Node,
  sf: ts.SourceFile,
  locals: Map<string, LocalFunction>,
): DoorFacts {
  const facts: DoorFacts = {
    door,
    kind,
    permissions: [],
    ownedRows: [],
    planGates: [],
    rateLimits: [],
    turnstile: false,
    registrar: [],
    internalCalls: [],
    orgGuards: [],
    stateGuards: [],
  };
  const visited = new Set<string>();

  const collectStateReads = (condition: ts.Node): void => {
    if (
      ts.isPropertyAccessExpression(condition) &&
      STATE_FIELDS.has(condition.name.text) &&
      !textOf(condition, sf).startsWith("args.")
    ) {
      pushUnique(facts.stateGuards, textOf(condition, sf));
    }
    ts.forEachChild(condition, collectStateReads);
  };

  const visit = (node: ts.Node): void => {
    if (ts.isIfStatement(node)) collectStateReads(node.expression);
    if (ts.isConditionalExpression(node)) collectStateReads(node.condition);
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      if (
        (op === ts.SyntaxKind.ExclamationEqualsEqualsToken || op === ts.SyntaxKind.EqualsEqualsEqualsToken) &&
        (isOrgIdOperand(node.left, sf) || isOrgIdOperand(node.right, sf))
      ) {
        pushUnique(facts.orgGuards, textOf(node, sf));
      }
    }
    if (ts.isCallExpression(node)) inspectCall(node);
    ts.forEachChild(node, visit);
  };

  const inspectCall = (call: ts.CallExpression): void => {
    const callee = call.expression;
    const calleeText = textOf(callee, sf);
    const args = call.arguments;

    if (calleeText === "requireTenantAuth") {
      const list = args[2];
      if (list === undefined) pushUnique(facts.permissions, []);
      else if (ts.isArrayLiteralExpression(list)) {
        pushUnique(
          facts.permissions,
          list.elements.map((element) => permissionOf(element, sf)),
        );
      } else pushUnique(facts.permissions, [`?${textOf(list, sf)}`]);
    } else if (calleeText === "requireOwnedRow") {
      pushUnique(facts.ownedRows, stringLiteralOf(args[2]) ?? `?${args[2] ? textOf(args[2], sf) : ""}`);
    } else if (calleeText === "requireFeature" || calleeText === "requirePlanFeature") {
      pushUnique(facts.planGates, `require:${stringLiteralOf(args[2]) ?? "?"}`);
    } else if (calleeText === "hasPlanFeature") {
      pushUnique(facts.planGates, `has:${stringLiteralOf(args[2]) ?? "?"}`);
    } else if (calleeText === "rateLimiter.limit") {
      const name = stringLiteralOf(args[1]);
      if (name !== undefined) pushUnique(facts.rateLimits, name);
    } else if (/^domainRegistrarService\.\w+$/.test(calleeText)) {
      pushUnique(facts.registrar, calleeText.split(".")[1]);
    } else if (/^ctx\.run(Mutation|Query|Action)$/.test(calleeText) && args[0]) {
      pushUnique(facts.internalCalls, textOf(args[0], sf).replace(/^internal\.websites\./, ""));
    }

    if (ts.isIdentifier(callee)) {
      const helper = locals.get(callee.text);
      if (helper) {
        // A helper that wraps rateLimiter.limit(ctx, <param>, ...) takes the limit's
        // name from its caller, so the name is the literal at that argument position.
        const forwarded = rateLimitNameParameter(helper);
        if (forwarded !== undefined) {
          const name = stringLiteralOf(args[forwarded]);
          if (name !== undefined) pushUnique(facts.rateLimits, name);
        }
        if (helper.body.getText(sf).includes("challenges.cloudflare.com/turnstile")) facts.turnstile = true;
        if (!visited.has(helper.name)) {
          visited.add(helper.name);
          visit(helper.body);
        }
      }
    }
  };

  const rateLimitNameParameter = (helper: LocalFunction): number | undefined => {
    let index: number | undefined;
    const scan = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && textOf(node.expression, sf) === "rateLimiter.limit") {
        const nameArg = node.arguments[1];
        if (nameArg && ts.isIdentifier(nameArg)) {
          const position = helper.params.indexOf(nameArg.text);
          if (position >= 0) index = position;
        }
      }
      ts.forEachChild(node, scan);
    };
    scan(helper.body);
    return index;
  };

  visit(root);
  return facts;
}

export function extractWebsiteDoorFacts(source: string): DoorFacts[] {
  const sf = ts.createSourceFile("websites.ts", source, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TS);
  const locals = collectLocalFunctions(sf);
  return collectDoors(sf).map(({ door, kind, node }) => factsFor(door, kind, node, sf, locals));
}
