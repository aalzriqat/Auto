/**
 * SCRUM-1042: a Claude Fable 5.2 review is accepted as Seat 2, in place of Codex. SCRUM-1139 (owner ruling 2026-12-15) removed the 2026-12-25 expiry and the model allowlist.
 * Owner ruling 2026-11-28 ("Fable 5.2 as a second reviewer"): Codex is out of quota until 2026-12-24 and Gemini until
 * about 2026-12-03. Seat 1 stays a local Opus 5.5 review; Seat 2 is a separate local session with its own signed report.
 */
import { describe, expect, test } from "vitest";
import { check } from "./checkPrSkillEvidence.mjs";
import { evaluate, localReviewUrls } from "./prSkillEvidence.mjs";
import { refresh } from "./refreshPrSkillEvidence.mjs";
import { fill } from "./skillEvidenceFixtures";

describe("SCRUM-1042 Fable 5.2 as Seat 2", () => {
  const sha = "a".repeat(40);
  const env = { REPO: "o/r", PR_NUMBER: "7", GH_TOKEN: "fixture" };
  const opus = "34ac5a8c-b7c5-4c86-b828-a441cf9d671a";
  const implementer = "ec2081f1-524c-4529-bd10-f70bf3c03694";
  const fable = "7d1c0a52-3f0e-4b8e-9a57-0c6a1e2b9f44";
  const slack = "https://autoflow-ncu1880.slack.com/archives/C0CEKAY4GL8/p1794613916827239";
  const reviewUrl = (id: number) => `https://github.com/o/r/pull/7#issuecomment-${id}`;
  const before = () => new Date("2026-12-24T23:59:59Z");
  const files = ["convex/sales.ts", "convex/sales.test.ts"].map((filename) => ({
    filename, status: "modified", sha, additions: 1, deletions: 1, changes: 2, patch: "@@ -1 +1 @@\n-old\n+new" }));

  const bodyOf = (over: Record<string, string> = {}, extra = "") => fill({
    "Seat 1 session": `local:${opus}`, "Seat 1 SHA": sha, "Seat 2 model": "claude-fable-5-2",
    "Seat 2 effort": "high", "Seat 2 SHA": sha, ...over,
  }) + `- Implementer session: ${implementer}\n- Seat 1 review: ${reviewUrl(123)}\n` +
    `- Seat 2 session: local:${fable}\n- Seat 2 review: ${reviewUrl(124)}\n${extra}`;

  const opusReport = `Local Claude session: ${opus}\nLocal Claude model: claude-opus-5-5\nLocal Claude effort: high\nLocal Claude SHA: ${sha}\nLocal Claude verdict: CERTIFY\nSigned: Claude Seat 1`;
  const fableLines: Record<string, string> = {
    session: `Local Claude session: ${fable}`, model: "Local Claude model: claude-fable-5-2", effort: "Local Claude effort: high",
    sha: `Local Claude SHA: ${sha}`, verdict: "Local Claude verdict: CERTIFY", signed: "Signed: Fable reviewer",
  };
  type Options = { body?: string; fableReport?: Partial<Record<string, string | null>>; fableBody?: string;
    association?: string; edited?: boolean; issueUrl?: string; seat1Body?: string; commitMessage?: string };

  function fetchFor(options: Options = {}) {
    const lines = { ...fableLines, ...options.fableReport };
    const fableBody = options.fableBody ?? Object.values(lines).filter((l) => l !== null).join("\n");
    const comment = (id: number, body: string, association: string, edited = false) => ({
      html_url: reviewUrl(id), issue_url: options.issueUrl ?? "https://api.github.com/repos/o/r/issues/7",
      author_association: association, created_at: "2026-12-01T00:00:00Z",
      updated_at: edited ? "2026-12-01T00:05:00Z" : "2026-12-01T00:00:00Z", body });
    const commits = [{ sha, commit: { message: options.commitMessage ?? "Implement the change" } }];
    const pr = { state: "open", body: options.body ?? bodyOf(), head: { sha }, base: { ref: "main", sha: "b".repeat(40) },
      commits: 1, changed_files: files.length };
    return (async (input: string) => {
      const path = new URL(String(input)).pathname;
      const json = path.endsWith("/comments/123") ? comment(123, options.seat1Body ?? opusReport, "OWNER")
        : path.endsWith("/comments/124") ? comment(124, fableBody, options.association ?? "COLLABORATOR", options.edited)
        : path.endsWith("/files") ? files : path.endsWith("/commits") ? commits : pr;
      return { ok: true, status: 200, json: async () => json } as Response;
    }) as typeof fetch;
  }
  const run = (options: Options = {}, now: () => Date = before) => check(env, fetchFor(options), new Map(), now);

  // A refusal must come from the Fable route itself, not from the generic "unknown Seat 2 model" message.
  async function refusedOnFableRoute(options: Options) {
    const result = await run(options);
    expect(result.exitCode).toBe(1);
    expect(result.lines.join("\n")).not.toContain('"Seat 2 model" must be');
  }

  test("accepts claude-fable-5-2 as Seat 2 with a local Opus Seat 1 on a money PR", async () => {
    const result = await run();
    expect(result.lines.join("\n")).toContain("section present and consistent");
    expect(result.exitCode).toBe(0);
  });

  test.each(["2026-12-25T00:00:00Z", "2026-12-25T00:00:01Z", "2027-03-01T00:00:00Z", "not a date"])("still accepts after the old expiry (%s)", async (when) => {
    const result = await run({}, () => new Date(when));
    expect(result.exitCode).toBe(0);
  });

  // A body with no "Seat 2 review" line is the form-only seat (Codex style); the Fable session and review lines are removed.
  const formBody = (over: Record<string, string>) =>
    bodyOf(over).replace(`- Seat 2 session: local:${fable}\n`, "").replace(`- Seat 2 review: ${reviewUrl(124)}\n`, "");

  test("the form-only route still passes after the old expiry", async () => {
    const codex = formBody({ "Seat 2 model": "gpt-6-luna", "Seat 2 effort": "high" });
    expect((await run({ body: codex }, () => new Date("2027-01-01T00:00:00Z"))).exitCode).toBe(0);
  });

  test("the Gemini Seat 2 route still passes", async () => {
    const claude = `Local Claude session: ${opus}\nLocal Claude model: claude-opus-5-5\nLocal Claude effort: high\nLocal Claude SHA: ${sha}\nLocal Claude verdict: CERTIFY\nSigned: Claude Seat 1`;
    const gemini = `Gemini review source: ${slack}\nGemini model: Gemini 4 Hydrogen\nGemini SHA: ${sha}\nGemini verdict: CERTIFY\nSigned: Gemini reviewer`;
    const body = bodyOf({ "Seat 2 model": "Gemini 4 Hydrogen", "Seat 2 effort": "not applicable" }).replace(`local:${fable}`, slack);
    const result = await run({ body, seat1Body: claude, fableBody: gemini });
    expect(result.exitCode).toBe(0);
  });

  // The registered Gemini-Seat-1 route is entered when the protected registry matched the PR (geminiEligible).
  // Fable is not a Codex reviewer there, so its pairing refusal must stop the route before any report is read.
  describe("on the registered Gemini Seat 1 route", () => {
    const registeredBody = bodyOf({ "Seat 1 session": slack, "Seat 1 model": "Gemini 3.8 Flash" });
    const evaluateRegistered = async (geminiEligible: boolean) => {
      const reviewed: unknown[] = [];
      const result = await evaluate({ body: registeredBody, files: ["convex/sales.ts", "convex/sales.test.ts"], head: sha, geminiEligible,
        isPrCommit: async () => true, alternateReview: async (evidence: unknown) => { reviewed.push(evidence); return []; } });
      return { result, reviewed };
    };

    test("accepts Fable as the second reviewer (no model allowlist) and reads both reports", async () => {
      const { result, reviewed } = await evaluateRegistered(true);
      expect(result.problems).toEqual([]);
      expect(reviewed).toHaveLength(2);
    });

    test("refuses the same model on both registered seats before any report is read", async () => {
      const reviewed: unknown[] = [];
      const result = await evaluate({ body: registeredBody.replace("Gemini 3.8 Flash", "claude-fable-5-2"), files: ["convex/sales.ts", "convex/sales.test.ts"],
        head: sha, geminiEligible: true, isPrCommit: async () => true, alternateReview: async (e: unknown) => { reviewed.push(e); return []; } });
      expect(result.problems.join("\n")).toContain("two different models");
      expect(reviewed).toEqual([]);
    });

    test("an unregistered PR is refused earlier, so the registered route is the one under test", async () => {
      expect((await evaluateRegistered(false)).result.problems.join("\n")).toContain("not registered for this exact PR scope");
    });
  });

  test.each([
    ["Opus Seat 1 with gpt-6-luna", { "Seat 2 model": "gpt-6-luna" }, { form: true }],
    ["Opus Seat 1 with Gemini Seat 2", { "Seat 2 model": "Gemini 4 Hydrogen", "Seat 2 effort": "not applicable" }, { gemini: true }],
    ["Opus Seat 1 with Fable Seat 2", {}, { }],
  ])("accepts a CRLF body on the route: %s", async (_name, over, flags: { gemini?: boolean; form?: boolean }) => {
    const base = flags.form ? formBody(over) : bodyOf(over);
    const body = base.replace(`local:${fable}`, flags.gemini ? slack : `local:${fable}`).replaceAll("\n", "\r\n");
    const geminiReport = `Gemini review source: ${slack}\nGemini model: Gemini 4 Hydrogen\nGemini SHA: ${sha}\nGemini verdict: CERTIFY\nSigned: Gemini reviewer`;
    const result = await run({ body, ...(flags.gemini ? { fableBody: geminiReport } : {}) });
    expect(result.lines.join("\n")).toContain("section present and consistent");
  });

  describe("the Seat 2 session appears once in the PR body and commit messages", () => {
    const separate = async (options: Options) => {
      const result = await run(options);
      expect(result.exitCode).toBe(1);
      expect(result.lines.join("\n")).toContain("Seat 2 session must be separate");
    };
    test("a commit-message line shaped like a Seat 2 session line does not hide the UUID", async () => {
      await separate({ commitMessage: `Seat 2 session: implemented and reviewed by ${fable}` });
    });
    test("a body line outside the section shaped like a Seat 2 session line does not hide the UUID", async () => {
      await separate({ body: bodyOf({}, `\n## Notes\nSeat 2 session: this is also the implementing session ${fable}\n`) });
    });
    test("a body line outside the section shaped like a Seat 1 session line does not hide the UUID", async () => {
      await separate({ body: bodyOf({}, `\n## Notes\nSeat 1 session: implementer really was ${fable}\n`) });
    });
    test("a commit trailer naming the UUID is refused", async () => {
      await separate({ commitMessage: `Implement the change\n\nSession: ${fable}` });
    });
    test("the UUID written in capitals elsewhere is refused", async () => {
      await separate({ body: bodyOf({}, `\n## Notes\nSession ${fable.toUpperCase()}\n`) });
    });
  });

  test.each([
    ["a claude.ai session link as Seat 1", { "Seat 1 session": "https://claude.ai/code/session_SEAT1abc" }],
    ["a Seat 1 that is not Opus 5.5", { "Seat 1 model": "claude-fable-5-2" }],
  ])("refuses Fable as Seat 2 with %s", async (_name, over) => {
    await refusedOnFableRoute({ body: bodyOf(over) });
  });

  test.each([
    ["Seat 2 session equals the Seat 1 session", { body: bodyOf().replace(`Seat 2 session: local:${fable}`, `Seat 2 session: local:${opus}`) }],
    ["Seat 2 session equals the implementer session", { body: bodyOf().replace(`Seat 2 session: local:${fable}`, `Seat 2 session: local:${implementer}`),
      fableReport: { session: `Local Claude session: ${implementer}` } }],
    ["Seat 2 session appears in a PR commit message", { commitMessage: `Implement with session ${fable}` }],
    ["Seat 2 session appears elsewhere in the body", { body: bodyOf({}, `- note: reviewed in ${fable}\n`) }],
    ["Seat 2 session is a claude.ai link", { body: bodyOf().replace(`local:${fable}`, "https://claude.ai/code/session_FABLE123") }],
    ["Seat 2 session is a bare UUID", { body: bodyOf().replace(`local:${fable}`, fable) }],
    ["Seat 2 session is missing", { body: bodyOf().replace(`- Seat 2 session: local:${fable}\n`, "") }],
  ] satisfies [string, Options][])("refuses when %s", async (_name, options) => {
    await refusedOnFableRoute(options);
  });

  // Owner ruling 2026-12-09 (SCRUM-1129): review seats run at medium; high stays valid for reviews already certified.
  test.each(["medium", "high"])("accepts Seat 2 effort %s when the signed report says the same", async (effort) => {
    const result = await run({ body: bodyOf({ "Seat 2 effort": effort }), fableReport: { effort: `Local Claude effort: ${effort}` } });
    expect(result.lines.join("\n")).toContain("section present and consistent");
    expect(result.exitCode).toBe(0);
  });

  test.each([
    ["medium declared, high signed", "medium", "high"],
    ["high declared, medium signed", "high", "medium"],
    ["medium declared, low signed", "medium", "low"],
  ])("refuses a declared and signed effort mismatch (%s)", async (_name, declared, signed) => {
    await refusedOnFableRoute({ body: bodyOf({ "Seat 2 effort": declared }), fableReport: { effort: `Local Claude effort: ${signed}` } });
  });

  test.each([
    ["xhigh", "xhigh"], ["max", "max"], ["high-ish", "high-ish"], ["medium-ish", "medium-ish"],
  ])("refuses Seat 2 effort %s even when the signed report says the same", async (_name, effort) => {
    await refusedOnFableRoute({ body: bodyOf({ "Seat 2 effort": effort }), fableReport: { effort: `Local Claude effort: ${effort}` } });
  });

  // Owner ruling 2026-12-09 (SCRUM-1129): the Opus 5.5 Seat 1 report is accepted at medium or high effort too.
  test.each([["medium", 0], ["high", 0], ["low", 0], ["xhigh", 1], ["max", 1], ["", 1]])("Seat 1 report signed at %s effort exits %i", async (effort, exitCode) => {
    const seat1Body = effort === "" ? opusReport.replace("Local Claude effort: high\n", "") : opusReport.replace("effort: high", `effort: ${effort}`);
    const result = await run({ seat1Body });
    expect(result.exitCode).toBe(exitCode);
    if (exitCode === 1) expect(result.lines.join("\n")).toContain("never above high");
  });

  test("the effort refusal prints its own problem line, not only the help", async () => {
    const text = (await run({ body: bodyOf({ "Seat 2 effort": "xhigh" }) })).lines.join("\n");
    expect(text).toContain("never above high");
  });

  test.each(["low", "xhigh", "max", ""])("refuses Seat 2 effort '%s' when the signed report has no effort line", async (effort) => {
    await refusedOnFableRoute({ body: bodyOf({ "Seat 2 effort": effort }), fableReport: { effort: null } });
  });

  test.each([["high-ish", "high"], ["highest", "high"], ["medium-xhigh", "medium"], ["medium high", "medium"]])("refuses the declared look-alike %s beside a report signed %s", async (declared, signed) => {
    await refusedOnFableRoute({ body: bodyOf({ "Seat 2 effort": declared }), fableReport: { effort: `Local Claude effort: ${signed}` } });
  });

  // SCRUM-1129: the signed word must equal the captured declared word exactly (no prefix, substring, parenthetical or case slack).
  test.each([
    ["high", "xhigh"], ["high", "highest"], ["high", "high (xhigh)"], ["high", "High"],
    ["medium", "xmedium"], ["medium", "medium (xhigh)"], ["medium", "medium high"], ["medium", "MEDIUM"],
  ])("refuses declared %s beside a report signed with the look-alike %s", async (declared, signed) => {
    await refusedOnFableRoute({ body: bodyOf({ "Seat 2 effort": declared }), fableReport: { effort: `Local Claude effort: ${signed}` } });
  });

  // The same look-alike on both sides: the compare must use the captured word, not the raw declared text.
  test.each([["medium (xhigh)"], ["HIGH"], ["high (max)"]])("refuses the same look-alike %s declared and signed", async (both) => {
    await refusedOnFableRoute({ body: bodyOf({ "Seat 2 effort": both }), fableReport: { effort: `Local Claude effort: ${both}` } });
  });

  test.each(["high-ish", "highest", "medium (xhigh)", "MEDIUM", "High", "medium high"])("refuses a Seat 1 report signed %s", async (effort) => {
    expect((await run({ seat1Body: opusReport.replace("effort: high", `effort: ${effort}`) })).exitCode).toBe(1);
  });

  test.each([
    ["stale body SHA", { body: bodyOf({ "Seat 2 SHA": "b".repeat(40) }) }],
    ["abbreviated body SHA", { body: bodyOf({ "Seat 2 SHA": sha.slice(0, 7) }) }],
    ["stale report SHA", { fableReport: { sha: `Local Claude SHA: ${"b".repeat(40)}` } }],
  ] satisfies [string, Options][])("refuses %s", async (_name, options) => {
    await refusedOnFableRoute(options);
  });

  test.each([
    ["same report for both seats", { body: bodyOf().replace(reviewUrl(124), reviewUrl(123)) }],
    ["comment of another PR", { issueUrl: "https://api.github.com/repos/o/r/issues/8" }],
    ["edited report comment", { edited: true }],
    ["non-collaborator author", { association: "NONE" }],
    ["contributor author", { association: "CONTRIBUTOR" }],
    ["report names Opus 5.5", { fableReport: { model: "Local Claude model: claude-opus-5-5" } }],
    ["report names another Fable version", { fableReport: { model: "Local Claude model: claude-fable-5-3" } }],
    ["report effort that differs from the declared high", { fableReport: { effort: "Local Claude effort: medium" } }],
    ["report from another session", { fableReport: { session: `Local Claude session: ${opus}` } }],
    ["verdict other than CERTIFY", { fableReport: { verdict: "Local Claude verdict: CHANGES_REQUESTED" } }],
    ["missing session line", { fableReport: { session: null } }],
    ["missing model line", { fableReport: { model: null } }],
    ["missing effort line", { fableReport: { effort: null } }],
    ["missing SHA line", { fableReport: { sha: null } }],
    ["missing verdict line", { fableReport: { verdict: null } }],
    ["missing Signed line", { fableReport: { signed: null } }],
    ["short Signed line", { fableReport: { signed: "Signed: f" } }],
    ["hidden field in an HTML comment", { fableBody: `<!-- hidden -->\n${Object.values(fableLines).join("\n")}` }],
    ["Seat 1 report that names Fable", { seat1Body: opusReport.replace("claude-opus-5-5", "claude-fable-5-2") }],
    ["Seat 1 report from another session", { seat1Body: opusReport.replace(opus, implementer) }],
  ] satisfies [string, Options][])("refuses %s", async (_name, options) => {
    await refusedOnFableRoute(options);
  });

  // The signed report must name the same model string as the Seat 2 line (exact, no allowlist).
  test.each([
    ["Fable 5.2"], ["fable 5.2"], ["claude-fable-5-2 (high)"], ["claude-fable-5-3"], ["Claude-Fable-5-2"], ["claude-fable-5-2x"], ["claude-fable-5"],
  ])("refuses the declared model string %s beside a report that names claude-fable-5-2", async (model) => {
    const result = await run({ body: bodyOf({ "Seat 2 model": model }) });
    expect(result.exitCode).toBe(1);
    expect(result.lines.join("\n")).toContain("must match its review identifier, model");
  });

  test.each([
    ["a duplicate Seat 2 review field", bodyOf({}, `- Seat 2 review: ${reviewUrl(124)}\n`)],
    ["a duplicate Seat 2 session field", bodyOf({}, `- Seat 2 session: local:${fable}\n`)],
    ["a duplicate Seat 2 effort field", bodyOf({}, "- Seat 2 effort: high\n")],
    ["an HTML comment in the section", bodyOf({}, "<!-- Seat 2 effort: medium -->\n")],
  ])("refuses %s", async (_name, body) => {
    await refusedOnFableRoute({ body });
  });

  test("a refusal prints the lines the Fable Seat 2 route needs", async () => {
    const text = (await run({ association: "NONE" })).lines.join("\n");
    for (const needle of ["Seat 2 model:", "Seat 2 session: local:", "Seat 2 effort: low, medium or high", "Seat 2 review:", "Seat 2 SHA:",
      "Local Claude session:", "Local Claude model:", "Local Claude effort: <the same effort as Seat 2 effort>", "Local Claude SHA:",
      "Local Claude verdict: CERTIFY", "Signed:", "SCRUM-1139"]) expect(text).toContain(needle);
  });

  test("an arbitrary model with a matching signed report is accepted as Seat 2", async () => {
    const result = await run({ body: bodyOf({ "Seat 2 model": "some-new-model-9" }), fableReport: { model: "Local Claude model: some-new-model-9" } });
    expect(result.exitCode).toBe(0);
  });

  test("a Local Codex report prefix serves a Claude model as Seat 2", async () => {
    const codexPrefixed = Object.values(fableLines).join("\n").replaceAll("Local Claude ", "Local Codex ");
    expect((await run({ fableBody: codexPrefixed })).exitCode).toBe(0);
  });

  test("refresh follows the Fable Seat 2 comment as well as the Seat 1 report", () => {
    expect(localReviewUrls(bodyOf())).toEqual([reviewUrl(123), reviewUrl(124)]);
    expect(localReviewUrls(formBody({ "Seat 2 model": "gpt-6-luna" }))).toEqual([reviewUrl(123)]);
  });

  test("an edited Fable Seat 2 comment fails the refreshed check", async () => {
    const read = fetchFor({ edited: true });
    const fetchImpl = (async (url: string, init?: RequestInit) => init?.method
      ? ({ ok: true, json: async () => ({ id: 42 }) } as Response) : read(url)) as typeof fetch;
    expect(await refresh({ ...env, COMMENT_ID: "124" }, fetchImpl, new Map(), before)).toEqual({ refreshed: true, head: sha, conclusion: "failure" });
  });
});
