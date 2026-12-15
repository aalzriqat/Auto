/**
 * SCRUM-994 introduced the Seat 2 (model, effort) pairing; SCRUM-1139 (owner ruling 2026-12-15) replaced it: any model
 * at low, medium or high effort, never above high. Kept out of skillEnforcement.test.ts, which may only shrink
 * (SOURCE-LINES-MAX). The model-differs rule is covered in anyTwoModels.test.ts.
 */
import { describe, expect, test } from "vitest";
import { evaluate } from "./prSkillEvidence.mjs";
import { fill } from "./skillEvidenceFixtures";

const money = ["convex/sales.ts", "convex/sales.test.ts"];
const problems = async (model: string, effort: string) =>
  (await evaluate({ body: fill({ "Seat 2 model": model, "Seat 2 effort": effort }), files: money, isPrCommit: async () => true })).problems;

describe("Seat 2 effort is low, medium or high for any model", () => {
  test.each([
    ["gpt-6-sol", "low"], ["gpt-6-sol", "medium"], ["gpt-6-sol", "high"], ["gpt-6.1-sol", "high"], ["gpt-6.1-sol (Codex)", "low (Codex)"],
    ["gpt-6-luna", "high"], ["gpt-6-luna", "medium"], ["gpt-6-luna", "low"], ["gpt-6-luna (Codex)", "HIGH"], ["GPT-6-LUNA", "High"],
    ["gpt-6-lunar", "high"], ["gpt-5", "medium"],
  ])("accepts %s at %s", async (model, effort) => {
    expect(await problems(model, effort)).toEqual([]);
  });

  test.each([
    ["gpt-6-luna", "xhigh"], ["gpt-6-luna", "max"], ["gpt-6-luna", "high-ish"], ["gpt-6-sol", "xhigh"], ["gpt-6-sol", "ultra"],
    ["gpt-6-sol", "highest"], ["gpt-5", "max"],
  ])("refuses %s at %s", async (model, effort) => {
    expect((await problems(model, effort)).join("\n")).toContain("never above high");
  });
});
