// SCRUM-1151 — the flat-config blocks that switch the autoflow correction rules on.
// eslint.config.mjs spreads this array; `pnpm lint` (the required `lint` job) runs it.
import { readFileSync } from "node:fs";

import autoflow from "./autoflowRules.mjs";

const grandfathered = JSON.parse(readFileSync(new URL("./grandfathered.json", import.meta.url), "utf8"));

// Paths hold `(`, `[` and `{` in Next route folders; a glob would read them as syntax.
const escapeGlob = (file) => file.replace(/[\\()[\]{}*?!+@]/gu, "\\$&");

const TEST_FILES = ["**/*.{test,spec}.{ts,tsx,mts,js,mjs}", "playwright/**/*.{ts,tsx}"];

/** One block per rule that has grandfathered files: it turns the rule off for exactly those files. */
function grandfatherBlocks() {
  return Object.entries(grandfathered)
    .filter(([key, files]) => key.includes("/") && Array.isArray(files) && files.length > 0)
    .map(([rule, files]) => ({ files: files.map(escapeGlob), rules: { [rule]: "off" } }));
}

export const correctionConfig = [
  { plugins: { autoflow } },
  {
    files: ["**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}"],
    rules: {
      "autoflow/no-suppression-comments": "error",
      "autoflow/no-fixed-sleep": "error",
    },
  },
  {
    files: TEST_FILES,
    rules: { "autoflow/no-skipped-or-focused-tests": "error" },
  },
  {
    // The census reads these suites for pilot doors; its exemptions (a NON-PILOT-CERTIFYING
    // label, test-utils/nonPilotCertifyingBaseline.json) are honoured here too.
    files: ["**/*.test.{ts,tsx}"],
    rules: { "autoflow/literal-mock-targets": ["error", { baselineFile: "test-utils/nonPilotCertifyingBaseline.json" }] },
  },
  {
    // PR 924 (SCRUM-1039): scripts/receiptAuthorityStructuralRatchet.test.ts enumerates every manifest
    // entry and refuses a spread, 35 minutes into CI. Say so at edit time.
    files: ["convex/adminOrgs.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "VariableDeclarator[id.name='ORGANIZATION_DELETION_STEPS'] > ArrayExpression > SpreadElement",
          message:
            "Write each ORGANIZATION_DELETION_STEPS entry as a literal object; the manifest ratchet (scripts/receiptAuthorityStructuralRatchet.test.ts) cannot see through a spread. " +
            "To shorten adminOrgs.ts, move a list that is NOT the manifest (as PRE_DRAIN_TABLES moved to convex/utils/orgResetReferences.ts).",
        },
      ],
    },
  },
  ...grandfatherBlocks(),
];
