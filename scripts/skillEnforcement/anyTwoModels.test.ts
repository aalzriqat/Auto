/**
 * SCRUM-1139, owner ruling 2026-12-15: "we need to change the gate so it accepts any 2 regardless of which model we
 * use, it just has to be 2 different models / families". No reviewer model allowlist, no model-specific expiry; the
 * two seats must name different models after normalisation, and effort is low, medium or high (never above high).
 * Kept out of skillEnforcement.test.ts, which may only shrink (SOURCE-LINES-MAX).
 */
import { describe, expect, test } from "vitest";
import { check } from "./checkPrSkillEvidence.mjs";
import { evaluate, normalizeModel, sameModel } from "./prSkillEvidence.mjs";
import { fill, fillSigned, signedEvaluate } from "./skillEvidenceFixtures";

const money = ["convex/sales.ts", "convex/sales.test.ts"];
const sha = "a".repeat(40);
const opus = "34ac5a8c-b7c5-4c86-b828-a441cf9d671a";
const implementer = "ec2081f1-524c-4529-bd10-f70bf3c03694";
const second = "7d1c0a52-3f0e-4b8e-9a57-0c6a1e2b9f44";
const slack = "https://autoflow-ncu1880.slack.com/archives/C0CEKAY4GL8/p1794613916827239";
const reviewUrl = (id: number) => `https://github.com/o/r/pull/7#issuecomment-${id}`;

const formProblems = async (over: Record<string, string>) =>
  (await evaluate({ body: fill(over), files: money, isPrCommit: async () => true })).problems;
const signedProblems = async (over: Record<string, string>) =>
  (await signedEvaluate({ body: fillSigned(over), files: money, isPrCommit: async () => true })).problems;

describe("normalizeModel: token identity (SCRUM-1139 review round 3)", () => {
  test.each([
    ["claude-opus-5-5", "opus 5 5"], ["  Claude-Opus-5-5 ", "opus 5 5"], ["Opus 5.5", "opus 5 5"], ["opus5.5", "opus 5 5"],
    ["claude-opus-5-5-20261201", "opus 5 5"], ["claude-opus-5-5@20261201", "opus 5 5"], ["gpt-6.1-sol (Codex)", "gpt 6 1 sol codex"],
    ["GPT-6-1-SOL", "gpt 6 1 sol"], ["gpt-6.2-sol", "gpt 6 2 sol"], ["some-new-model-9", "some new 9"], ["o3", "o 3"],
    ["Gemini 4 Hydrogen", "gemini 4 hydrogen"], ["gemini-4-hydrogen-2026-12-01", "gemini 4 hydrogen"],
    ["anthropic.claude-opus-5-5-v1:0", "opus 5 5 0"], ["us.anthropic.claude-opus-5-5-20261201-v1:0", "opus 5 5 0"],
    ["Claude.Opus.5.5", "opus 5 5"], ["Opus 5.5 20261201", "opus 5 5"], ["opus-5-5_20261201", "opus 5 5"],
    ["anthropic/claude-opus-5-5", "opus 5 5"], ["vertex_ai/claude-opus-5-5@20261201", "opus 5 5"], ["claude-claude-opus-5-5", "opus 5 5"],
    ["ｇｐｔ-6.2-sol", "gpt 6 2 sol"], ["claude-\u200Bopus-5-5", "opus 5 5"], ["claude-opus-5-5\u202E", "opus 5 5"],
  ])("%j -> %s", (raw, expected) => {
    expect(normalizeModel(raw)).toBe(expected);
  });

  test("a name with nothing left has no identity", () => {
    for (const raw of ["", "   ", "claude", "anthropic.claude", "v1", "20261201"]) expect(normalizeModel(raw)).toBe("");
  });
});

describe("sameModel", () => {
  test("two names with no identity are never the same model", () => {
    expect(sameModel("", "")).toBe(false);
    expect(sameModel("claude", "anthropic")).toBe(false);
    expect(sameModel("", "opus-5-5")).toBe(false);
  });
  test("prefix in either direction is the same model, anything else is not", () => {
    expect(sameModel("opus 5 5", "opus-5-5-thinking")).toBe(true);
    expect(sameModel("opus-5-5-thinking", "opus 5 5")).toBe(true);
    expect(sameModel("gpt-6.1-sol", "gpt-6.2-sol")).toBe(false);
    expect(sameModel("opus-5-5", "fable-5-2")).toBe(false);
  });
});

describe("one model is not two (variants and modes of one base model count as the same)", () => {
  // Round 1 and round 2 repros, then the round 3 repros.
  test.each([
    "anthropic/claude-opus-5-5", "us.anthropic.claude-opus-5-5", "claude-opus-5-5-latest", "opus5.5", "claude-claude-opus-5-5",
    "opus-5-5:thinking", "opus-5-5 (note)@stable", "CLAUDE-OPUS-5-5-20261201", "claude-\u200Bopus-5-5", "clau\u200bde-opus-5-5",
    "anthropic.claude-opus-5-5-v1:0", "us.anthropic.claude-opus-5-5-20261201-v1:0", "Claude.Opus.5.5", "Opus 5.5 20261201",
    "opus-5-5_20261201", "opus 5 5 thinking", "claude-opus-5-5-thinking-high", "ｃｌａｕｄｅ-opus-5-5",
  ])("refuses %j as the same model as claude-opus-5-5", async (model) => {
    expect((await signedProblems({ "Seat 2 model": model })).join("\n")).toContain("two different models");
    expect((await signedProblems({ "Seat 1 model": model, "Seat 2 model": "claude-opus-5-5" })).join("\n")).toContain("two different models");
  });

  test.each([
    ["gpt-6.2-sol-codex", "gpt-6.2-sol"], ["gemini 4 hydrogen high", "Gemini 4 Hydrogen"], ["gｐt-6.2-sol", "gpt-6.2-sol"],
    ["gpt-6.2-sol", "openai.gpt-6.2-sol-v2"],
  ])("refuses %j as the same model as %j", async (one, other) => {
    expect((await signedProblems({ "Seat 1 model": other, "Seat 2 model": one })).join("\n")).toContain("two different models");
  });

  // One noise class per test, put before the name so that the prefix rule cannot hide a missing strip.
  test.each([
    "anthropic", "openai", "google", "vertex", "vertexai", "bedrock", "azure", "models", "model", "us", "eu", "apac", "global", "claude",
    "latest", "v1", "v23", "20261201", "2026-12-01", "2026.12.01",
  ])("the noise token %s in front of the name does not make a different model", async (noise) => {
    expect((await signedProblems({ "Seat 2 model": `${noise}-opus-5-5` })).join("\n")).toContain("two different models");
  });

  test.each(["unknown", "default", "a ()", "a@b", "model", "none", "n/a", "na", "tbd", "same", "any", "auto", "Unknown-9", "default-4", "opus", "1234", "x", "7", "v2", "claude-4"])(
    "refuses the non-model %j", async (model) => {
      expect((await signedProblems({ "Seat 2 model": model })).join("\n")).toContain("must name the reviewing model");
    });

  test.each(["o3", "o4-mini", "gpt-5", "r1", "claude-opus-5-5", "Gemini 4 Hydrogen"])("%s is a valid model name", async (model) => {
    expect((await signedProblems({ "Seat 1 model": "claude-fable-5-2", "Seat 2 model": model })).join("\n")).not.toContain("must name the reviewing model");
  });

  test("an 81-character model name is refused", async () => {
    expect((await signedProblems({ "Seat 2 model": `o3${"x".repeat(79)}` })).join("\n")).toContain("must name the reviewing model");
  });

  test.each([
    ["gpt-6.1-sol", "gpt-6.2-sol"], ["claude-opus-5-5", "claude-fable-5-2"], ["claude-opus-5-5", "gpt-6.2-sol"],
    ["Gemini 4 Hydrogen", "claude-opus-5-5"], ["anthropic/claude-opus-5-5", "openai/gpt-6.1-sol"], ["o3", "o4"],
    ["claude-opus-5-5", "claude-opus-4-5"],
  ])("keeps %s and %s as two different models", async (one, other) => {
    expect(await signedProblems({ "Seat 1 model": one, "Seat 2 model": other })).toEqual([]);
  });

  test("o3-mini is a mode of the base model o3, so it is the same model", async () => {
    expect((await signedProblems({ "Seat 1 model": "o3", "Seat 2 model": "o3-mini" })).join("\n")).toContain("two different models");
  });
});
describe("every Seat 2 must be signed (coordinator ruling after SCRUM-1139 review)", () => {
  test.each(["gpt-6.1-sol", "gpt-6-luna", "claude-fable-5-2", "some-new-model-9"])(
    "Seat 2 without a Seat 2 review line is refused (any model, incl. gpt-6.1-sol): %s", async (model) => {
      const text = (await formProblems({ "Seat 2 model": model, "Seat 2 effort": "medium" })).join("\n");
      expect(text).toContain("Seat 2 review");
      expect(text).toContain("signed");
    });
});
describe("any two different models, each with a signed Seat 2", () => {
  test.each([
    ["gpt-6.2-sol", "medium"], ["some-new-model-9", "low"], ["claude-fable-5-2", "high"], ["Gemini 4 Hydrogen", "medium"],
    ["gpt-6-luna", "medium"], ["gpt-6-sol", "high"], ["GPT-6.2-SOL", "MEDIUM"], ["gpt-6.2-sol (Codex)", "high (Codex)"],
  ])("accepts Seat 2 %s at %s with a claude-opus-5-5 Seat 1", async (model, effort) => {
    expect(await signedProblems({ "Seat 2 model": model, "Seat 2 effort": effort })).toEqual([]);
  });

  test("accepts Seat 1 claude-opus-5-5 with Seat 2 claude-fable-5-2 (both Claude)", async () => {
    expect(await signedProblems({ "Seat 2 model": "claude-fable-5-2", "Seat 2 effort": "medium" })).toEqual([]);
  });

  test("accepts a non-Opus Seat 1 when the models differ", async () => {
    expect(await signedProblems({ "Seat 1 model": "gemini-4-hydrogen", "Seat 2 model": "claude-opus-5-5" })).toEqual([]);
  });

  test.each([
    "claude-opus-5-5", "CLAUDE-OPUS-5-5", "  claude-opus-5-5  ", "claude-opus-5-5-20261201", "claude-opus-5-5@20261201",
    "Opus 5.5", "opus-5-5 (Codex)",
  ])("refuses the same model in both seats (%s)", async (model) => {
    const text = (await signedProblems({ "Seat 2 model": model })).join("\n");
    expect(text).toContain("two different models");
  });

  test.each(["xhigh", "max", "ultra", "highest", "high-ish", "", "none"])("refuses Seat 2 effort %j", async (effort) => {
    const text = (await signedProblems({ "Seat 2 effort": effort })).join("\n");
    expect(text).toContain("never above high");
  });

  test.each(["", "<model>", "n/a", "x".repeat(200), "bad;model"])("refuses an unusable Seat 2 model %j", async (model) => {
    expect((await signedProblems({ "Seat 2 model": model })).length).toBeGreaterThan(0);
  });

  test("refuses an unusable Seat 1 model", async () => {
    expect((await signedProblems({ "Seat 1 model": "<model>" })).length).toBeGreaterThan(0);
  });
});

describe("the signed Seat 2 route is not time-boxed and not model-bound", () => {
  const reviewed: Array<Record<string, unknown>> = [];
  const bodyOf = (over: Record<string, string>, session = `local:${second}`) => fill({
    "Seat 1 session": `local:${opus}`, "Seat 1 SHA": sha, "Seat 2 SHA": sha, "Seat 2 effort": "high", ...over,
  }) + `- Implementer session: ${implementer}\n- Seat 1 review: ${reviewUrl(123)}\n- Seat 2 session: ${session}\n- Seat 2 review: ${reviewUrl(124)}\n`;
  const run = (body: string, now: Date) => evaluate({
    body, files: money, head: sha, isPrCommit: async () => true, now,
    localReview: async (evidence: Record<string, unknown>) => { reviewed.push({ seat: 1, ...evidence }); return []; },
    geminiSeat2Review: async (evidence: Record<string, unknown>) => { reviewed.push({ seat: 2, ...evidence }); return []; },
  });

  test.each([
    ["claude-fable-5-2", "2026-12-24T23:59:59Z"], ["claude-fable-5-2", "2026-12-25T00:00:00Z"], ["claude-fable-5-2", "2027-06-01T00:00:00Z"],
    ["some-new-model-9", "2027-06-01T00:00:00Z"],
  ])("accepts %s as Seat 2 at %s", async (model, when) => {
    const result = await run(bodyOf({ "Seat 2 model": model }), new Date(when));
    expect(result.problems).toEqual([]);
  });

  test("accepts a Slack-permalink Seat 2 for any model after 2026-12-25", async () => {
    const body = bodyOf({ "Seat 2 model": "Gemini 4 Hydrogen", "Seat 2 effort": "not applicable" }, slack);
    expect((await run(body, new Date("2027-06-01T00:00:00Z"))).problems).toEqual([]);
  });

  test("a signed Seat 2 effort above high is refused", async () => {
    const result = await run(bodyOf({ "Seat 2 model": "claude-fable-5-2", "Seat 2 effort": "xhigh" }), new Date("2027-01-01T00:00:00Z"));
    expect(result.problems.join("\n")).toContain("never above high");
  });

  test("the same model in a signed Seat 2 is refused before any report is read", async () => {
    reviewed.length = 0;
    const result = await run(bodyOf({ "Seat 2 model": "claude-opus-5-5-20261201" }), new Date("2027-01-01T00:00:00Z"));
    expect(result.problems.join("\n")).toContain("two different models");
    expect(reviewed.filter((r) => r.seat === 2)).toEqual([]);
  });

  test("the Seat 1 review is told which model to expect", async () => {
    reviewed.length = 0;
    await run(bodyOf({ "Seat 2 model": "some-new-model-9" }), new Date("2027-01-01T00:00:00Z"));
    expect(reviewed.find((r) => r.seat === 1)).toMatchObject({ model: "claude-opus-5-5" });
  });
});

describe("signed report prefixes are not tied to a model", () => {
  const env = { REPO: "o/r", PR_NUMBER: "7", GH_TOKEN: "fixture" };
  const files = money.map((filename) => ({ filename, status: "modified", sha, additions: 1, deletions: 1, changes: 2, patch: "@@ -1 +1 @@\n-old\n+new" }));
  const lines = (prefix: string, session: string, model: string, effort: string) =>
    [`${prefix} session: ${session}`, `${prefix} model: ${model}`, `${prefix} effort: ${effort}`, `${prefix} SHA: ${sha}`,
      `${prefix} verdict: CERTIFY`, "Signed: Some reviewer"].join("\n");

  function fetchFor(seat1Report: string, seat2Report: string, over: Record<string, string> = {}, seat2Session = `local:${second}`) {
    const body = fill({ "Seat 1 session": `local:${opus}`, "Seat 1 SHA": sha, "Seat 2 SHA": sha, "Seat 2 effort": "medium", ...over }) +
      `- Implementer session: ${implementer}\n- Seat 1 review: ${reviewUrl(123)}\n- Seat 2 session: ${seat2Session}\n- Seat 2 review: ${reviewUrl(124)}\n`;
    const comment = (id: number, text: string) => ({ html_url: reviewUrl(id), issue_url: "https://api.github.com/repos/o/r/issues/7",
      author_association: "OWNER", created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z", body: text });
    const pr = { state: "open", body, head: { sha }, base: { ref: "main", sha: "b".repeat(40) }, commits: 1, changed_files: files.length };
    return (async (input: string) => {
      const path = new URL(String(input)).pathname;
      const json = path.endsWith("/comments/123") ? comment(123, seat1Report) : path.endsWith("/comments/124") ? comment(124, seat2Report)
        : path.endsWith("/files") ? files : path.endsWith("/commits") ? [{ sha, commit: { message: "Implement the change" } }] : pr;
      return { ok: true, status: 200, json: async () => json } as Response;
    }) as typeof fetch;
  }
  const run = (seat1: string, seat2: string, over: Record<string, string> = {}, seat2Session?: string) =>
    check(env, fetchFor(seat1, seat2, over, seat2Session), new Map(), () => new Date("2027-01-01T00:00:00Z"));

  test("a codex:<UUID> session with a plain Codex report prefix is accepted (PR 1005 form)", async () => {
    const result = await run(lines("Local Claude", opus, "claude-opus-5-5", "medium"),
      lines("Codex", second, "gpt-6.1-sol", "medium"), { "Seat 2 model": "gpt-6.1-sol" }, `codex:${second}`);
    expect(result.lines.join("\n")).toContain("section present and consistent");
    expect(result.exitCode).toBe(0);
  });

  test("a report that mixes two prefix families is refused", async () => {
    const mixed = `${lines("Codex", second, "gpt-6.1-sol", "medium")}\nLocal Codex session: ${second}`;
    expect((await run(lines("Local Claude", opus, "claude-opus-5-5", "medium"), mixed, { "Seat 2 model": "gpt-6.1-sol" })).exitCode).toBe(1);
  });

  test("a Local Codex report serves as Seat 2 for a Claude model, and a Local Claude report as Seat 1", async () => {
    const result = await run(lines("Local Claude", opus, "claude-opus-5-5", "medium"),
      lines("Local Codex", second, "claude-fable-5-2", "medium"), { "Seat 2 model": "claude-fable-5-2" });
    expect(result.lines.join("\n")).toContain("section present and consistent");
    expect(result.exitCode).toBe(0);
  });

  test("a Local Codex report serves as Seat 1 for any model", async () => {
    const result = await run(lines("Local Codex", opus, "gpt-6.2-sol", "low"),
      lines("Local Claude", second, "some-new-model-9", "medium"), { "Seat 1 model": "gpt-6.2-sol", "Seat 2 model": "some-new-model-9" });
    expect(result.exitCode).toBe(0);
  });

  test("a report that names another model than its seat line is refused", async () => {
    const result = await run(lines("Local Claude", opus, "claude-opus-5-5", "medium"),
      lines("Local Claude", second, "claude-opus-5-5", "medium"), { "Seat 2 model": "claude-fable-5-2" });
    expect(result.exitCode).toBe(1);
  });

  test("a report with effort above high is refused", async () => {
    const result = await run(lines("Local Claude", opus, "claude-opus-5-5", "xhigh"),
      lines("Local Claude", second, "claude-fable-5-2", "medium"), { "Seat 2 model": "claude-fable-5-2" });
    expect(result.exitCode).toBe(1);
  });
});
