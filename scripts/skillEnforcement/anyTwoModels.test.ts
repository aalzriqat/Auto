/**
 * SCRUM-1139, owner ruling 2026-12-15: "we need to change the gate so it accepts any 2 regardless of which model we
 * use, it just has to be 2 different models / families". No reviewer model allowlist, no model-specific expiry; the
 * two seats must name different models after normalisation, and effort is low, medium or high (never above high).
 * Kept out of skillEnforcement.test.ts, which may only shrink (SOURCE-LINES-MAX).
 */
import { describe, expect, test } from "vitest";
import { check } from "./checkPrSkillEvidence.mjs";
import { evaluate, modelKey, normalizeModel, sameModel } from "./prSkillEvidence.mjs";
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

describe("normalizeModel: canonical string (SCRUM-1139 review round 4)", () => {
  test.each([
    ["claude-opus-5-5", "opus55"], ["  Claude-Opus-5-5 ", "opus55"], ["Opus 5.5", "opus55"], ["opus5.5", "opus55"],
    ["openrouter/anthropic/claude-opus-5-5 (high)@x", "opus55"], ["aws/claude-opus-5-5", "opus55"], ["us-gov.anthropic.claude-opus-5-5", "opus55"],
    ["claude-opus-5-5:thinking", "opus55"], ["claude-opus-5-5 (high)", "opus55"], ["claude-opus-5-5 (a (b)) (c)", "opus55"],
    ["gpt-6.1-sol (Codex)", "gpt61sol"], ["GPT-6-1-SOL", "gpt61sol"], ["gpt-6.2-sol", "gpt62sol"], ["gpt-6.2sol", "gpt62sol"], ["o3", "o3"],
    ["Gemini 4 Hydrogen", "gemini4hydrogen"], ["vertex_ai/claude-opus-5-5@20261201", "opus55"], ["ｇｐｔ-6.2-sol", "gpt62sol"],
    ["claude-\u200Bopus-5-5", "opus55"], ["claude-opus-5-5\u202E", "opus55"], ["a/b:c/opus-5-5", "b"], ["x1/y2/opus-5-5", "opus55"], ["usher-2", "usher2"], ["us-usher-2", "usher2"], ["us-gov.anthropic.claude-opus-5-5", "opus55"], ["usopus-5", "usopus5"], ["openai.gpt-6.2-sol", "gpt62sol"], ["google.gemini-4-hydrogen", "gemini4hydrogen"],
    ["vertex.claude-opus-5-5", "opus55"], ["bedrock.claude-opus-5-5", "opus55"], ["us.anthropic.claude-opus-5-5", "opus55"], ["eu.anthropic.claude-opus-5-5", "opus55"],
    ["apac.anthropic.claude-opus-5-5", "opus55"], ["global.anthropic.claude-opus-5-5", "opus55"], ["@stable", ""], ["", ""],
  ])("%j -> %j", (raw, expected) => {
    expect(normalizeModel(raw)).toBe(expected);
  });
});

describe("modelKey: family and version", () => {
  test.each([
    ["gpt-6.1-sol", "gpt", "61"], ["gpt-6.2-sol", "gpt", "62"], ["claude-opus-5-5", "opus", "55"], ["claude-5-5-opus", "opus", "55"],
    ["opus-v5.5", "opus", "55"], ["latest-opus-5-5", "opus", "55"], ["opus-5-5-latest", "opus", "55"], ["opus-5-5-high", "opus", "55"],
    ["claude-fable-5-2", "fable", "52"], ["claude-opus-4-5", "opus", "45"], ["Gemini 4 Hydrogen", "gemini", "4"], ["o3", "o", "3"], ["o4", "o", "4"],
    ["5-opus", "opus", "5"], ["opus-claude-5-sol", "opus", "5"], ["claude-5-opus-sol", "opus", "5"], ["claude-5", "", "5"], ["anthropic.claude-opus-5-5-v1:0", "opus", "55"], ["anthropic.claude-3-5-sonnet-20241022-v2:0", "sonnet", "35"], ["claude-3-5-sonnet-v2@20241022", "sonnet", "35"], ["us.anthropic.claude-opus-5-5-20261201-v1:0", "opus", "55"], ["claude-3-7-sonnet-20250219", "sonnet", "37"], ["opus-v5.5", "opus", "55"], ["opus-1234567-5", "opus", "12345675"], ["opus-5-123456789", "opus", "5123456789"], ["opus-5-v", "opus", "5"], ["opus-latest-5", "opus", "5"], ["claude-5-ab", "", "5"], ["claude-opus-5-5[1m]", "opus", "55"], ["Claude Opus 5.5 [1M]", "opus", "55"], ["openrouter/anthropic/claude-opus-5-5 (x)@y", "opus", "55"],
    ["us.anthropic.global-ab-9", "ab", "9"], ["opus", "", ""], ["", "", ""], ["ｏｐｕｓ-5", "opus", "5"], ["op\u200bus-5", "opus", "5"],
  ])("%j -> family %j, version %j", (raw, family, version) => {
    expect(modelKey(raw)).toEqual({ family, version });
  });
});

describe("sameModel: either canonical string contains the other", () => {
  test("two names with no identity are never the same model", () => {
    expect(sameModel("", "")).toBe(false);
    expect(sameModel("@stable", "@beta")).toBe(false);
    expect(sameModel("", "opus-5-5")).toBe(false);
    expect(sameModel("opus-5-5", "")).toBe(false);
  });
  test("containment in either direction is the same model", () => {
    expect(sameModel("opus55", "claude-opus-5-5-thinking")).toBe(true);
    expect(sameModel("claude-opus-5-5-thinking", "opus55")).toBe(true);
    expect(sameModel("thinking-opus-5-5", "opus-5-5")).toBe(true);
    expect(sameModel("opus-5-5", "thinking-opus-5-5")).toBe(true);
  });
  test("the family and version key joins names that containment misses, and needs a version", () => {
    expect(sameModel("latest-opus-5-5", "opus-5-5-latest")).toBe(true);
    expect(sameModel("opus-5-5-high", "opus-5-5-medium")).toBe(true);
    expect(sameModel("opus-high", "opus-medium")).toBe(false); // no version: the key does not apply
    expect(sameModel("opus-5-5-high", "fable-5-5-medium")).toBe(false);
  });
  test("a match inside the unstripped string still counts after the leading words are stripped", () => {
    expect(sameModel("claudeopus5", "claude-opus-5-5")).toBe(true);
    expect(sameModel("claude-opus-5-5", "claudeopus5")).toBe(true);
  });
  test("names that do not contain each other are different", () => {
    expect(sameModel("gpt-6.1-sol", "gpt-6.2-sol")).toBe(false);
    expect(sameModel("opus-5-5", "fable-5-2")).toBe(false);
  });
});

describe("one model is not two: every repro of rounds 1 to 4, in both seat orders", () => {
  const same: Array<[string, string]> = [
    // round 1
    ...["anthropic/claude-opus-5-5", "us.anthropic.claude-opus-5-5", "claude-opus-5-5-latest", "opus5.5", "claude-claude-opus-5-5",
      "opus-5-5:thinking", "opus-5-5 (note)@stable", "CLAUDE-OPUS-5-5-20261201"].map((name): [string, string] => ["claude-opus-5-5", name]),
    // round 2
    ...["anthropic.claude-opus-5-5-v1:0", "us.anthropic.claude-opus-5-5-20261201-v1:0", "Claude.Opus.5.5", "Opus 5.5 20261201", "opus-5-5_20261201"]
      .map((name): [string, string] => ["claude-opus-5-5", name]),
    // round 3 (the rounds 1 and 2 forms in other spellings)
    ...["openrouter/anthropic/claude-opus-5-5", "aws/claude-opus-5-5", "gcp/claude-opus-5-5", "us-gov.anthropic.claude-opus-5-5",
      "eu.anthropic.claude-opus-5-5-20261201-v1:0", "bedrock/anthropic.claude-opus-5-5-v2:0", "vertex_ai/claude-opus-5-5@20261201",
      "opus 5 5 thinking", "claude-opus-5-5-thinking-high", "thinking-opus-5-5", "claude-opus-5-5 (high)"].map((name): [string, string] => ["claude-opus-5-5", name]),
    ["opus55", "opus-5-5"], ["gpt62sol", "gpt-6.2-sol"], ["gpt-6.2sol", "gpt-6.2-sol"], ["claude-opus-5-5 (high)", "claude-opus-5-5 (medium)"],
    ["opus-5-5", "thinking-opus-5-5"], ["gpt-6.2-sol-codex", "gpt-6.2-sol"], ["gemini 4 hydrogen high", "Gemini 4 Hydrogen"],
    // fullwidth and invisible characters
    ["claude-opus-5-5", "ｃｌａｕｄｅ-opus-5-5"], ["claude-opus-5-5", "clau\u200bde-opus-5-5"], ["claude-opus-5-5", "claude-\u200Bopus-5-5"],
    ["gpt-6.2-sol", "gｐt-6.2-sol"], ["claude-opus-5-5", "claude-opus-5-5\u202E"],
    // round 5 (family and version key; word order and suffix modes)
    ["latest-opus-5-5", "opus-5-5-latest"], ["thinking-opus-5-5", "opus-5-5-thinking"], ["opus-5-5-high", "opus-5-5-medium"],
    ["claude-5-5-opus", "claude-opus-5-5"], ["opus-v5.5", "claude-opus-5-5"], ["opus-v5.5", "opus-5-5"], ["gpt-6.2-sol", "sol-gpt-6.2"],
    ["claudeopus5", "claude-opus-5-5"], // contained in the unstripped string only
    // round 6 (provider ids with a date in the middle, brackets, commas)
    ["anthropic.claude-3-5-sonnet-20241022-v2:0", "claude-3-5-sonnet-v2@20241022"], ["us.anthropic.claude-opus-5-5-20261201-v1:0", "claude-opus-5-5"],
    ["claude-opus-5-5[1m]", "claude-opus-5-5"], ["Claude Opus 5.5 [1M]", "claude-opus-5-5"], ["gpt-6.2-sol (medium, Codex)", "gpt-6.2-sol"],
    // over-refusal that is accepted: a name that contains another is the same model, and the reviewer picks a different model
    ["gpt-6", "gpt-6.1-sol"], ["opus-5", "opus-5-5"], ["gpt-6.1", "gpt-6.12"], ["o3", "o3-mini"],
  ];
  test.each(same.flatMap(([a, b]) => [[a, b], [b, a]]))("%j and %j are the same model", async (one, other) => {
    expect((await signedProblems({ "Seat 1 model": one, "Seat 2 model": other })).join("\n")).toContain("two different models");
  });

  test.each([
    ["gpt-6.1-sol", "gpt-6.2-sol"], ["claude-opus-5-5", "claude-fable-5-2"], ["claude-opus-5-5", "gpt-6.2-sol"],
    ["Gemini 4 Hydrogen", "claude-opus-5-5"], ["anthropic/claude-opus-5-5", "openai/gpt-6.1-sol"], ["o3", "o4"],
    ["claude-opus-5-5", "claude-opus-4-5"], ["claude-3-5-sonnet-20241022", "claude-3-7-sonnet-20250219"], ["gpt-6.1-sol", "gemini-4-hydrogen"], ["o3", "gpt-5"], ["usher-2", "opus-5-5"],
  ])("keeps %s and %s as two different models, in both orders", async (one, other) => {
    expect(await signedProblems({ "Seat 1 model": one, "Seat 2 model": other })).toEqual([]);
    expect(await signedProblems({ "Seat 1 model": other, "Seat 2 model": one })).toEqual([]);
  });

  test.each(["@stable", "@beta", "unknown", "default", "a ()", "a@b", "none", "n/a", "tbd", "same", "auto", "Unknown-9", "default-4", "tbd1",
    "same2", "auto3", "opus", "1234", "x", "7", "claude-4", "anthropic.claude", "o3;x", "<o3>", "none2", "tbd1", `o3${"x".repeat(79)}`])("refuses the non-model %j", async (model) => {
    expect((await signedProblems({ "Seat 2 model": model })).join("\n")).toContain("must name the reviewing model");
  });

  test.each(["claude-opus-5-5[1m]", "Claude Opus 5.5 [1M]", "gpt-6.2-sol (medium, Codex)", "anthropic.claude-3-5-sonnet-20241022-v2:0"])("%s is a valid model name with brackets, commas or a date", async (model) => {
    expect((await signedProblems({ "Seat 1 model": model, "Seat 2 model": "gpt-9-zeta" })).join("\n")).not.toContain("must name the reviewing model");
  });
  test.each(["o3", "o4-mini", "gpt-5", "r1", "v2", "deepseek-v3", "Gemini 4 Hydrogen"])("%s is a valid model name", async (model) => {
    expect((await signedProblems({ "Seat 1 model": "claude-fable-5-2", "Seat 2 model": model })).join("\n")).not.toContain("must name the reviewing model");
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
