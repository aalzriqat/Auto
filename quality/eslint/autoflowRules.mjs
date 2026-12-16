// SCRUM-1151 — agent corrections as lint rules. Every message names the fix, so
// an agent that trips a rule is told what to write instead of what it did wrong.
// Written to ESLint's custom-rule contract (https://eslint.org/docs/latest/extend/custom-rules):
// `meta.messages` with placeholders, `context.report({ messageId })`, no I/O in `create`
// except the one file read the exemptions need.
import { readFileSync } from "node:fs";
import path from "node:path";

const TEST_ROOTS = new Set(["it", "test", "describe", "suite"]);
const FOCUSED = new Set(["only"]);
// `skipIf(condition)` is a platform or environment gate (a Windows-only suite on Linux), not a
// parked scenario, so it is deliberately not listed.
const SKIPPED = new Set(["skip", "todo", "fixme"]);
const LEGACY_FOCUSED = new Set(["fit", "fdescribe"]);
const LEGACY_SKIPPED = new Set(["xit", "xdescribe", "xtest"]);

const docs = (description) => ({ description, url: "https://github.com/AutoflowDealer/Auto/blob/main/docs/adr/2026-12-16-corrections-into-lint.md" });

/** Property names from `a.b.c` down to the root identifier; null when the chain is not plain. */
function memberChain(node) {
  const names = [];
  let current = node;
  while (current?.type === "MemberExpression" && !current.computed && current.property.type === "Identifier") {
    names.unshift(current.property.name);
    current = current.object;
  }
  return current?.type === "Identifier" ? { root: current.name, names } : null;
}

function isStringLiteral(node) {
  if (!node) return false;
  if (node.type === "Literal") return typeof node.value === "string";
  return node.type === "TemplateLiteral" && node.expressions.length === 0;
}

function isLiteralModuleSpecifier(node) {
  if (isStringLiteral(node)) return true;
  // `vi.mock(import("./x"))` is the type-checked spelling the census also reads.
  return node?.type === "ImportExpression" && isStringLiteral(node.source);
}

const noSuppressionComments = {
  meta: {
    type: "problem",
    docs: docs("Disallow comments that hide a finding from Sonar, coverage or the type checker."),
    schema: [],
    messages: {
      nosonar:
        "Remove the NOSONAR marker and fix the finding Sonar reported. Suppression comments are not allowed (owner rule); " +
        "a true false positive is recorded in Jira and resolved in SonarCloud, not in source.",
      coverageIgnore:
        "Remove the `{{pragma}}` pragma and cover the branch with a test. Coverage-ignore pragmas hide untested code from the coverage gate.",
      tsNocheck:
        "Remove `@ts-nocheck` and type the file. Whole-file type suppression is not allowed; " +
        "use one narrowly typed cast, with a reason, on the single line that needs it.",
    },
  },
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          const text = comment.value;
          const coverage = /\b((?:istanbul|c8|v8) ignore)\b/u.exec(text);
          if (/\bNOSONAR\b/iu.test(text)) context.report({ loc: comment.loc, messageId: "nosonar" });
          else if (coverage) context.report({ loc: comment.loc, messageId: "coverageIgnore", data: { pragma: coverage[1] } });
          else if (/@ts-nocheck\b/u.test(text)) context.report({ loc: comment.loc, messageId: "tsNocheck" });
        }
      },
    };
  },
};

const literalMockTargets = {
  meta: {
    type: "problem",
    docs: docs("Require string-literal targets for vi.mock, vi.doMock and vi.spyOn so the pilot-door census can read them."),
    schema: [
      {
        type: "object",
        properties: { baselineFile: { type: "string" } },
        additionalProperties: false,
      },
    ],
    messages: {
      mockSpecifier:
        "vi.{{method}} needs a string-literal module specifier. The pilot-door census (test-utils/pilotConfigParity.ts) cannot read a computed one " +
        "and fails the unit slice. Write the path as a plain string, or label the suite NON-PILOT-CERTIFYING if it really opens a pilot door.",
      spyMethod:
        "vi.spyOn needs a string-literal method name as its second argument; the pilot-door census (test-utils/pilotConfigParity.ts) cannot read a computed one. " +
        'Write one vi.spyOn(target, "log") per method instead of mapping over a list.',
    },
  },
  create(context) {
    const text = context.sourceCode.text;
    if (text.includes("NON-PILOT-CERTIFYING")) return {};
    const baselineFile = context.options[0]?.baselineFile;
    if (baselineFile) {
      const baseline = JSON.parse(readFileSync(path.resolve(context.cwd, baselineFile), "utf8")).files ?? [];
      const relative = path.relative(context.cwd, context.filename).split(path.sep).join("/");
      if (baseline.includes(relative)) return {};
    }
    return {
      CallExpression(node) {
        const chain = memberChain(node.callee);
        if (!chain || (chain.root !== "vi" && chain.root !== "vitest") || chain.names.length !== 1) return;
        const [method] = chain.names;
        if ((method === "mock" || method === "doMock") && !isLiteralModuleSpecifier(node.arguments[0])) {
          context.report({ node, messageId: "mockSpecifier", data: { method } });
        } else if (method === "spyOn" && !isStringLiteral(node.arguments[1])) {
          context.report({ node, messageId: "spyMethod" });
        }
      },
    };
  },
};

const noSkippedOrFocusedTests = {
  meta: {
    type: "problem",
    docs: docs("Disallow focused and skipped tests: a scenario that cannot run is a failure, never a skip (SCRUM-760)."),
    schema: [],
    messages: {
      focused:
        "Remove `{{spelling}}`: it silently disables every other test in the file, so CI passes on a fraction of the suite.",
      skipped:
        "Remove `{{spelling}}`. A skipped test is a scenario that cannot run, and the pilot gate (SCRUM-760) counts that as a failure. " +
        "Fix the test so it runs, or delete it and record the reason in the commit; do not leave it skipped.",
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        const callee = node.callee;
        if (callee.type === "Identifier") {
          if (LEGACY_FOCUSED.has(callee.name)) context.report({ node, messageId: "focused", data: { spelling: `${callee.name}(...)` } });
          else if (LEGACY_SKIPPED.has(callee.name)) context.report({ node, messageId: "skipped", data: { spelling: `${callee.name}(...)` } });
          return;
        }
        const chain = memberChain(callee);
        if (!chain || !TEST_ROOTS.has(chain.root)) return;
        const last = chain.names[chain.names.length - 1];
        const spelling = `${chain.root}.${chain.names.join(".")}`;
        if (FOCUSED.has(last)) context.report({ node, messageId: "focused", data: { spelling } });
        else if (SKIPPED.has(last)) context.report({ node, messageId: "skipped", data: { spelling } });
      },
    };
  },
};

const noFixedSleep = {
  meta: {
    type: "problem",
    docs: docs("Disallow page.waitForTimeout: a fixed sleep is slow when the page is ready and flaky when it is not."),
    schema: [],
    messages: {
      sleep:
        "Replace waitForTimeout with a wait on the condition: `await expect(locator).toBeVisible()`, `await page.waitForResponse(...)` " +
        "or `await expect.poll(...)`. A fixed sleep is slow when the page is ready and flaky when it is not " +
        "(Playwright best practices: do not use hard-coded timeouts).",
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        const callee = node.callee;
        if (callee.type === "MemberExpression" && !callee.computed && callee.property.type === "Identifier" && callee.property.name === "waitForTimeout") {
          context.report({ node, messageId: "sleep" });
        }
      },
    };
  },
};

export default {
  meta: { name: "autoflow", version: "1.0.0" },
  rules: {
    "no-suppression-comments": noSuppressionComments,
    "literal-mock-targets": literalMockTargets,
    "no-skipped-or-focused-tests": noSkippedOrFocusedTests,
    "no-fixed-sleep": noFixedSleep,
  },
};
