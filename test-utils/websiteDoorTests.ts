/**
 * SCRUM-1126. Finds the `test(...)` and `it(...)` calls of a test file with the TypeScript
 * compiler, so the census credits a test by its EXACT title and reads only that test's own
 * body. A title that merely appears in a comment, in a string, in another test's body, or on
 * a test that is skipped never counts.
 */
import ts from "typescript";

export type FoundTest = {
  /** The title as written: a template title keeps its `${...}` text. */
  title: string;
  /** The source text of the test callback. */
  body: string;
  /** True for skip, todo, fails, skipIf, runIf, each and for any test inside such a describe. */
  disabled: boolean;
};

const RUNNERS = new Set(["test", "it"]);
const SUITES = new Set(["describe", "suite"]);
const OFF_SWITCHES = new Set(["skip", "todo", "fails", "skipIf", "runIf", "each", "for"]);

/** "active" for plain test/it/describe calls, "off" for skip/todo/... forms, undefined for other calls. */
function classify(callee: ts.Expression): { kind: "test" | "suite"; off: boolean } | undefined {
  if (ts.isIdentifier(callee)) {
    if (RUNNERS.has(callee.text)) return { kind: "test", off: false };
    if (SUITES.has(callee.text)) return { kind: "suite", off: false };
    return undefined;
  }
  if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)) {
    const base = callee.expression.text;
    const kind = RUNNERS.has(base) ? "test" : SUITES.has(base) ? "suite" : undefined;
    if (kind) return { kind, off: OFF_SWITCHES.has(callee.name.text) };
  }
  // test.skipIf(cond)(title, fn), test.each(rows)(title, fn): the callee is itself a call.
  if (ts.isCallExpression(callee)) {
    const inner = classify(callee.expression);
    if (inner) return { kind: inner.kind, off: true };
  }
  return undefined;
}

export function findTests(source: string): FoundTest[] {
  const sf = ts.createSourceFile("test-file.ts", source, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TS);
  const found: FoundTest[] = [];
  const walk = (node: ts.Node, suiteOff: boolean): void => {
    let off = suiteOff;
    if (ts.isCallExpression(node)) {
      const info = classify(node.expression);
      const first = node.arguments[0];
      if (info && first) {
        const title = ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first) ? first.text : ts.isTemplateExpression(first) ? first.getText(sf).slice(1, -1) : undefined;
        if (info.kind === "test" && title !== undefined) {
          const callback = node.arguments.find((argument) => ts.isArrowFunction(argument) || ts.isFunctionExpression(argument));
          found.push({ title, body: callback ? callback.getText(sf) : "", disabled: suiteOff || info.off });
        }
        if (info.kind === "suite") off = suiteOff || info.off;
      }
    }
    ts.forEachChild(node, (child) => walk(child, off));
  };
  walk(sf, false);
  return found;
}
