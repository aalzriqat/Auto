/**
 * Evaluation of a PR's "Skill evidence" section. I/O is supplied through
 * callbacks, so the same rules judge every PR. Both workflows use the base
 * branch's code, so a PR cannot edit its own judge.
 *
 * It verifies form only. The seats' own signed PR comments, not this check,
 * are the authoritative evidence that a review happened. It checks that the
 * evidence is present, well formed and internally consistent: Seat 1 and Seat 2 are separate reviews that name two
 * DIFFERENT models (SCRUM-1139, owner ruling 2026-12-15: any two models, no allowlist, no expiry) at low, medium or
 * high effort (never above high), the red run shows a failure, and certified SHAs are the
 * PR head or a commit in the PR's own range, and the red run names a test file
 * that is in the PR diff. It cannot prove the text is true; the links let the
 * owner verify.
 */
import { classifyPaths, requiredSkills } from "./policy.mjs";

export const SECTION = "## Skill evidence";
const SESSION_URL = /https:\/\/claude\.ai\/code\/session_[A-Za-z0-9]+/g;
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
// The session prefix names where the review ran (local: Claude, codex: Codex CLI); it is not tied to a model (SCRUM-1139).
const LOCAL_SESSION = new RegExp(`^(?:local|codex):(${UUID})$`, "i");
const SESSION_ID = new RegExp(`^${UUID}$`, "i");
const PLACEHOLDER_WORDS = new Set(["", "n/a", "none", "-", "todo", "tbd", "pending", "placeholder"]);
// A failure needs a non-zero count ("1 failed"), an upper-case FAIL, an AssertionError or a cross mark.
// "0 failed" and prose such as "no error" do not count.
const FAILURE_SIGNS = /\b[1-9]\d*\s+(?:failed|failing|failures?)\b|\bFAIL(?:ED)?\b|AssertionError|[✗✕×]/;
const SLACK_REVIEW = /^https:\/\/autoflow-ncu1880\.slack\.com\/archives\/[A-Z0-9]+\/p\d{16}$/;
const SEAT2_SLACK_PERMALINK = /^https:\/\/autoflow-ncu1880\.slack\.com\/archives\/C0CEKAY4GL8\/p\d{16}$/;

// SCRUM-1139 (owner ruling 2026-12-15): any two reviewer models are accepted as long as they are two DIFFERENT models.
// There is no model allowlist and no model-specific expiry. Effort is low, medium or high and never above high.
const EFFORT_WORD = /^(low|medium|high)(?:\s*\(.*\))?$/i;
// A model name is one short token string: letters, digits and . _ - : @ / ( ) and spaces; the dot is escaped.
const MODEL_SHAPE = /^[A-Za-z0-9][A-Za-z0-9 ._:@/()-]{1,79}$/;

const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g; // zero-width and bidi control characters
// Tokens that name where or how a model is served, not which model it is.
const NOISE_WORDS = new Set([
  "anthropic", "openai", "google", "vertex", "vertexai", "bedrock", "azure", "models", "model", // provider and host words
  "us", "eu", "apac", "global", // region words
  "claude", "latest",
]);
// Whole tokens that are placeholders, not model names.
const NON_MODEL_WORDS = new Set(["unknown", "default", "none", "tbd", "same", "auto", "any", "na"]);

/**
 * The identity of a reviewer model is a token list (SCRUM-1139, review round 3; replaces the earlier strip chain):
 * 1. NFKC, remove zero-width and bidi control characters, lower-case.
 * 2. Replace every run of characters outside [a-z0-9] with one space, and split letter/digit boundaries ("opus5" is "opus 5").
 * 3. Drop noise: provider, host and region words, "claude" and "latest"; a "v" token followed by a digit token, with that
 *    digit token (a version suffix such as v1); "vertex ai"; an 8-digit token (a date); and a yyyy mm dd run of 4, 2 and 2 digits.
 * The tokens that remain are the identity: "claude-opus-5-5" is "opus 5 5" and "gpt-6.2-sol" is "gpt 6 2 sol".
 */
export function modelTokens(raw) {
  const text = String(raw ?? "").normalize("NFKC").replace(INVISIBLE, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, " ").replace(/([a-z])(\d)/g, "$1 $2").replace(/(\d)([a-z])/g, "$1 $2");
  const tokens = text.split(" ").filter(Boolean);
  const isDigits = (token, length) => new RegExp(`^\\d{${length}}$`).test(token ?? "");
  const kept = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === "vertex" && tokens[i + 1] === "ai") { i += 1; continue; } // "vertex_ai"
    if (NOISE_WORDS.has(token) || isDigits(token, 8)) continue;
    if (token === "v" && /^\d+$/.test(tokens[i + 1] ?? "")) { i += 1; continue; }
    if (isDigits(token, 4) && isDigits(tokens[i + 1], 2) && isDigits(tokens[i + 2], 2)) { i += 2; continue; }
    kept.push(token);
  }
  return kept;
}

export const normalizeModel = (raw) => modelTokens(raw).join(" ");

const isPrefix = (shorter, longer) => shorter.length > 0 && shorter.every((token, i) => token === longer[i]);

/** The same model if either token list is a prefix of the other, so a mode or variant ("... thinking", "... high") is the same base model. */
export const sameModel = (a, b) => {
  const [x, y] = [modelTokens(a), modelTokens(b)];
  return x.length <= y.length ? isPrefix(x, y) : isPrefix(y, x);
};

/** A model needs a letter token and a digit token after the noise is dropped, and no placeholder word ("o3" is valid). */
function validModel(model) {
  if (typeof model !== "string") return false;
  const visible = model.normalize("NFKC").replace(INVISIBLE, "").trim(); // the shape is judged on what a reader sees
  if (!MODEL_SHAPE.test(visible) || isPlaceholder(visible)) return false;
  const tokens = modelTokens(model);
  return tokens.some((token) => /^[a-z]+$/.test(token)) && tokens.some((token) => /^\d+$/.test(token)) &&
    !tokens.some((token) => NON_MODEL_WORDS.has(token));
}

/** Both seats must name a usable model, and the two must not be the same model. */
function modelProblems(seat1, seat2) {
  const problems = ["Seat 1", "Seat 2"].filter((_, i) => !validModel(i === 0 ? seat1 : seat2))
    .map((seat) => `"${seat} model" must name the reviewing model (up to 80 characters of letters, digits and . _ - : @ / ( ) and spaces; after dropping provider, region, version and date words it needs a letter word and a number, and no placeholder such as "unknown", "default" or "none").`);
  if (problems.length === 0 && sameModel(seat1, seat2)) {
    problems.push(`Seat 1 and Seat 2 must use two different models; "${seat1}" and "${seat2}" are the same model ("${normalizeModel(seat1)}" and "${normalizeModel(seat2)}", where one is a prefix of the other).`);
  }
  return problems;
}
/** Effort for a seat: low, medium or high. A slack-permalink (Gemini style) report records no effort and may say "not applicable". */
function effortProblems(label, effort, { allowNotApplicable = false } = {}) {
  if (EFFORT_WORD.test(effort ?? "") || (allowNotApplicable && /^not applicable$/i.test(effort ?? ""))) return [];
  return [`"${label} effort" must be low, medium or high (never above high).`];
}

export const SEAT2_SIGNED_HELP = `Every Seat 2 is signed (any model, SCRUM-1139; there is no form-only Seat 2). Add "Seat 2 model: <a model different from Seat 1>", "Seat 2 session: local:<a UUID different from ` +
  `Seat 1, the implementer and every other line of the PR> or an AutoFlow Slack permalink in channel C0CEKAY4GL8", "Seat 2 effort: low, medium or high", ` +
  `"Seat 2 review: <a different same-PR issue-comment URL>" and "Seat 2 SHA: <full head SHA>". That comment, never edited and by an owner, member or ` +
  `collaborator, needs the lines "Local Claude session: <the same UUID, without local:>" (or the "Local Codex ..." prefix for every line), "Local Claude model: <the Seat 2 model>", ` +
  `"Local Claude effort: <the same effort as Seat 2 effort>", "Local Claude SHA: <full head SHA>", "Local Claude verdict: CERTIFY" and "Signed: <name>". ` +
  `A Slack-permalink Seat 2 uses "Gemini review source: <the same permalink>", "Gemini model: <the Seat 2 model>", "Gemini SHA: <full head SHA>", ` +
  `"Gemini verdict: CERTIFY" and "Signed: <name>".`;

/**
 * A block is a placeholder only when it is the whole content: empty, a single
 * <angle-bracket instruction>, or one bare filler word. Real output may contain
 * generics (Promise<void>) or the word "pending".
 */
export function isPlaceholder(block) {
  const t = String(block ?? "").trim().toLowerCase().replace(/\.$/, "");
  if (PLACEHOLDER_WORDS.has(t)) return true;
  return t.startsWith("<") && t.endsWith(">") && !t.slice(1, -1).includes("<") && !t.includes("\n");
}

function section(body) {
  const i = body.indexOf(SECTION);
  if (i < 0) return null;
  const rest = body.slice(i + SECTION.length);
  const next = rest.search(/\n##\s(?!#)/);
  const text = next < 0 ? rest : rest.slice(0, next);
  return { text };
}

const linePattern = (label, flags) =>
  new RegExp(String.raw`^[ \t]*[-*]?[ \t]*${label}[ \t]*:[ \t]*(.*)$`, flags);
const line = (text, label) => text.match(linePattern(label, "im"))?.[1].trim();
// The registered non-financial route is selected by its Seat 1 identifier form (an AutoFlow Slack permalink), not by a model name.
const usesRegisteredGeminiSeat = (text) => SLACK_REVIEW.test(line(text, "Seat 1 session") ?? "");
// Prefix-only on purpose: a CRLF line (still ending in \r after the split) must be removed, as it was before Fable.
const withoutSeat1Line = (body) =>
  String(body).split("\n").filter((l) => !/^[ \t]*[-*]?[ \t]*Seat 1 session[ \t]*:/i.test(l)).join("\n");

export function localReviewUrls(body) {
  const text = section(body ?? "")?.text;
  if (!text) return [];
  const alternate = usesRegisteredGeminiSeat(text);
  // Every signed seat's report is discovered, whatever Seat 1 is: an edit to any of them must re-evaluate the check. A cloud
  // (claude.ai) Seat 1 has no report of its own, but a signed Seat 2 still does.
  const seats = [];
  if (alternate || LOCAL_SESSION.test(line(text, "Seat 1 session") ?? "")) seats.push("Seat 1");
  if (alternate || line(text, "Seat 2 review") !== undefined) seats.push("Seat 2");
  return seats.map((seat) => line(text, `${seat} review`)).filter(Boolean);
}
/**
 * The fenced block that belongs to this item: it must open on the label's line
 * or before the next list item. A fence further down the section, under another
 * label, is not this item's.
 */
function fenced(text, label) {
  const lines = text.split("\n");
  const at = lines.findIndex((l) => l.toLowerCase().replace(/^[\s*-]+/, "").startsWith(label.toLowerCase()));
  if (at < 0) return undefined;
  for (let i = at + 1; i < lines.length; i++) {
    if (lines[i].trimStart().startsWith("```")) {
      const close = lines.findIndex((l, j) => j > i && l.trimStart().startsWith("```"));
      return close < 0 ? undefined : lines.slice(i + 1, close).join("\n").trim();
    }
    if (/^\s*[-*]\s/.test(lines[i])) return undefined;
  }
  return undefined;
}

function checkSkills(t, classes) {
  const needed = new Set([...requiredSkills("commit", classes), ...requiredSkills("pr", classes)].map((s) => s.skill));
  const claimed = new Set((line(t, "Skills run") ?? "").toLowerCase().split(/[\s,]+/).filter(Boolean));
  return [...needed].filter((s) => !claimed.has(s)).map((s) => `"Skills run" must list ${s}.`);
}

const NO_BEHAVIOUR_CHANGE = /no behaviou?r change/i;

/**
 * A change that touches only test files and docs has no failing test to show.
 * It may replace the red run with a one-line reason, but only when no changed
 * file is money or permission source and both seat SHA lines confirm "no
 * behaviour change" for that SHA. Any sensitive source file needs a real red run.
 */
function noBehaviourChange(t, classes) {
  if (classes.behaviour.length > 0) return false;
  const reason = line(t, "Red run")?.match(/^no behaviou?r change\b\s*[:\u2013-]?\s*(.*)$/i)?.[1] ?? null;
  if (reason === null || reason.length < 10 || isPlaceholder(reason)) return false;
  return ["Seat 1 SHA", "Seat 2 SHA"].every((l) => NO_BEHAVIOUR_CHANGE.test(line(t, l) ?? ""));
}

const TEST_FILE_TOKEN = /[\w@./-]+\.(?:test|spec)\.[cm]?[jt]sx?/g;
const REVIEW_AXES = /reuse|simplif|efficien|altitude|no changes|no findings/i;
const MIN_SIMPLIFY_LENGTH = 40;

const inDiff = (token, files) => {
  const t = token.replace(/^\.\//, "");
  return files.some((f) => f === t || f.endsWith(`/${t}`));
};

function checkRedRun(t, files, classes) {
  if (noBehaviourChange(t, classes)) return [];
  const red = fenced(t, "Red run");
  if (red === undefined || isPlaceholder(red)) {
    return ['"Red run" needs a fenced block with the failing test output from before the fix.'];
  }
  if (!FAILURE_SIGNS.test(red)) return ['"Red run" output does not show a failure.'];
  if (!(red.match(TEST_FILE_TOKEN) ?? []).some((tok) => inDiff(tok, files))) {
    return ['"Red run" must name a test file in this PR (a path that appears in the PR diff) and show its failure.'];
  }
  return [];
}

function checkOutputs(t, files, classes) {
  const problems = classes.sensitive.length > 0 ? checkRedRun(t, files, classes) : [];
  const simplify = fenced(t, "/simplify output");
  if (simplify === undefined || isPlaceholder(simplify) || simplify.length < MIN_SIMPLIFY_LENGTH || !REVIEW_AXES.test(simplify)) {
    problems.push('"/simplify output" needs a fenced block with the real output: at least 40 characters that name what was reviewed (reuse, simplification, efficiency, altitude, or no changes/findings).');
  }
  return problems;
}

async function checkLocalSeat(t, otherSessionText, local, localReview, model) {
  const problems = [];
  const implementer = line(t, "Implementer session") ?? "";
  if (!SESSION_ID.test(implementer)) problems.push('Local review needs an explicit "Implementer session" UUID.');
  if (local === implementer.toLowerCase() || otherSessionText.toLowerCase().includes(local)) {
    problems.push("Seat 1 session is the implementing session. Seat 1 must be a separate session.");
  }
  const sha = line(t, "Seat 1 SHA")?.match(/^[0-9a-f]{40}\b/i)?.[0].toLowerCase();
  if (!sha) problems.push("Local review needs the full 40-character Seat 1 SHA.");
  if (!localReview) problems.push("Local review could not be verified against its signed PR comment.");
  else problems.push(...await localReview({ url: line(t, "Seat 1 review"), session: local, sha, model }));
  return problems;
}

/**
 * A signed Seat 2 (SCRUM-1002 Gemini, SCRUM-1042 Fable, generalised by SCRUM-1139 to any model): its own signed same-PR
 * report, exact head, and a session that is a local UUID (a separate session) or an
 * AutoFlow Slack permalink. No model allowlist and no expiry; the models-differ rule runs before this.
 */
async function checkSignedSeat2(t, rawSessionText, { local, head, review }) { // local: Seat 1's UUID, when Seat 1 is a local review
  const labels = ["Seat 2 model", "Seat 2 session", "Seat 2 effort", "Seat 2 review", "Seat 2 SHA"];
  if (t.includes("<!--") || labels.some((label) => [...t.matchAll(linePattern(label, "gim"))].length !== 1)) {
    return [`Seat 2 fields must each appear once and be visible. ${SEAT2_SIGNED_HELP}`];
  }
  const rawSession = line(t, "Seat 2 session") ?? "";
  const slack = SEAT2_SLACK_PERMALINK.test(rawSession);
  const session = slack ? rawSession : rawSession.match(LOCAL_SESSION)?.[1].toLowerCase();
  if (!session) return [`Seat 2 session must be local:<UUID> or an AutoFlow Slack permalink in channel C0CEKAY4GL8. ${SEAT2_SIGNED_HELP}`];
  if (!slack) {
    const implementer = (line(t, "Implementer session") ?? "").toLowerCase();
    // The UUID occurs once in the raw body and commit messages: in the counted Seat 2 session line, and nowhere else.
    const occurrences = rawSessionText.toLowerCase().split(session).length - 1;
    if (session === local || session === implementer || occurrences !== 1) {
      return ["Seat 2 session must be separate from Seat 1, the implementer and every other line of the PR."];
    }
  }
  const effortText = line(t, "Seat 2 effort");
  const effortIssues = effortProblems("Seat 2", effortText, { allowNotApplicable: slack });
  if (effortIssues.length > 0) return effortIssues;
  const effort = effortText.match(EFFORT_WORD)?.[1].toLowerCase();
  // The full SHA; a trailing note such as "no behaviour change" may follow. A SHA older than the head is accepted only if the
  // review callback proves the certificate carries to the head (certificate carry, SCRUM-874), exactly as for a Seat 1 local review.
  const sha = line(t, "Seat 2 SHA")?.match(/^[0-9a-f]{40}\b/i)?.[0].toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(head ?? "") || !sha) return ["Seat 2 must certify the full current PR head SHA (40 characters), or an earlier PR commit that carries to it."];
  const url = line(t, "Seat 2 review");
  if (!url || url === line(t, "Seat 1 review") || !review) return ["Seat 1 and Seat 2 need two separate signed same-PR reports."];
  return review({ url, session, sha, model: line(t, "Seat 2 model"), effort, kind: slack ? "slack" : "local" });
}

async function checkSeats(t, otherSessionText, localReview, seat2) {
  const problems = [];
  const sessionText = line(t, "Seat 1 session") ?? "";
  const local = sessionText.match(LOCAL_SESSION)?.[1].toLowerCase();
  const seat1Model = line(t, "Seat 1 model");
  const seat2Model = line(t, "Seat 2 model");
  if (local) problems.push(...await checkLocalSeat(t, otherSessionText, local, localReview, seat1Model));
  else {
    const urls = sessionText.match(SESSION_URL) ?? [];
    if (urls.length !== 1) {
      problems.push('"Seat 1 session" must be one https://claude.ai/code/session_… link or local:<UUID>.');
    } else if ((otherSessionText.match(SESSION_URL) ?? []).includes(urls[0])) {
      problems.push("Seat 1 session is the implementing session. Seat 1 must be a separate session.");
    }
  }
  const differ = modelProblems(seat1Model, seat2Model);
  problems.push(...differ);
  // Every Seat 2 is a signed seat (no form-only path, whatever the model): it must point at a signed collaborator report.
  if (line(t, "Seat 2 review") === undefined) problems.push(`Seat 2 needs a signed review: add a "Seat 2 review" line pointing at a same-PR signed report comment. ${SEAT2_SIGNED_HELP}`);
  else if (differ.length === 0) problems.push(...await checkSignedSeat2(t, seat2.rawSessionText, { local, ...seat2 }));
  return problems;
}

function alternateSeat(t, seat) {
  const isGemini = seat === "Seat 1";
  const session = line(t, `${seat} session`);
  return {
    url: line(t, `${seat} review`),
    session: isGemini ? session : session?.match(LOCAL_SESSION)?.[1].toLowerCase(),
    model: line(t, `${seat} model`),
    sha: line(t, `${seat} SHA`)?.toLowerCase(),
    effort: line(t, `${seat} effort`),
    reviewer: isGemini ? "Gemini" : "Codex",
  };
}

async function checkAlternateSeats(t, commitText, head, alternateReview) {
  const labels = ["Implementer session", "Seat 2 effort", ...["Seat 1", "Seat 2"].flatMap((seat) =>
    ["model", "session", "SHA", "review"].map((field) => `${seat} ${field}`))];
  if (t.includes("<!--") || labels.some((label) => [...t.matchAll(linePattern(label, "gim"))].length !== 1)) {
    return ["Gemini and Codex reviewer fields must each appear once and be visible."];
  }
  const gemini = alternateSeat(t, "Seat 1");
  const codex = alternateSeat(t, "Seat 2");
  const implementer = line(t, "Implementer session")?.toLowerCase() ?? "";
  if (!SLACK_REVIEW.test(gemini.session ?? "")) {
    return ["The Gemini seat must identify its review with an AutoFlow Slack message permalink."];
  }
  if (!SESSION_ID.test(implementer) || !codex.session || implementer === codex.session ||
      commitText.toLowerCase().includes(codex.session)) {
    return ["The Codex reviewer must use a distinct session, separate from the implementer."];
  }
  if (!/^[0-9a-f]{40}$/.test(head ?? "") || gemini.sha !== head || codex.sha !== head) {
    return ["Gemini and Codex must both certify the full current PR head SHA."];
  }
  const rule = [...modelProblems(gemini.model, codex.model), ...effortProblems("Seat 2", codex.effort)];
  if (rule.length > 0) return rule;
  if (!gemini.url || !codex.url || gemini.url === codex.url || !alternateReview) {
    return ["Two separate signed same-PR reports are required for Gemini and Codex."];
  }
  return (await Promise.all([alternateReview({ ...gemini, implementer }), alternateReview({ ...codex, implementer })])).flat();
}

async function checkShas(t, isPrCommit) {
  const problems = [];
  for (const seat of ["Seat 1", "Seat 2"]) {
    const sha = line(t, `${seat} SHA`)?.match(/^[0-9a-f]{7,40}\b/i)?.[0];
    if (!sha) problems.push(`"${seat} SHA" must be the certified head SHA.`);
    else if (isPrCommit && !(await isPrCommit(sha))) {
      problems.push(`${seat} SHA ${sha} is not the PR head or a commit in this PR's own range.`);
    }
  }
  return problems;
}

/**
 * @param {{body:string, files:string[], isPrCommit?:(sha:string)=>Promise<boolean>, commitText?:string,
 * localReview?:(evidence:{url:string|undefined,session:string,sha:string|undefined,model:string|undefined})=>Promise<string[]>,
 * head?:string, geminiEligible?:boolean, now?:Date,
 * geminiSeat2Review?:(evidence:{url:string,session:string,sha:string,model:string|undefined,effort?:string,kind:"slack"|"local"})=>Promise<string[]>,
 * alternateReview?:(evidence:ReturnType<typeof alternateSeat> & {implementer:string})=>Promise<string[]>}} p
 * `commitText` is the PR commit messages, which carry the implementing session link.
 * @returns {Promise<{required:boolean, ok:boolean, problems:string[]}>}
 */
export async function evaluate({ body, files, isPrCommit, commitText = "", localReview, head, geminiEligible, alternateReview,
  geminiSeat2Review, now = new Date() }) {
  const classes = classifyPaths(files);
  if (classes.sensitive.length === 0 && classes.gate.length === 0) return { required: false, ok: true, problems: [] };
  const sec = section(body ?? "");
  if (!sec) return { required: true, ok: false, problems: [`PR body has no "${SECTION}" section.`] };
  const wantsGemini = usesRegisteredGeminiSeat(sec.text);
  const reviewProblems = wantsGemini
    ? geminiEligible
      ? await checkAlternateSeats(sec.text, commitText, head, alternateReview)
      : ["Gemini and Codex are not registered for this exact PR scope."]
    : await checkSeats(sec.text, `${withoutSeat1Line(body)}\n${commitText}`, localReview, { head, now, review: geminiSeat2Review, rawSessionText: `${body}\n${commitText}` });
  const problems = [
    ...checkSkills(sec.text, classes),
    ...checkOutputs(sec.text, files, classes),
    ...reviewProblems,
    ...(await checkShas(sec.text, isPrCommit)),
  ];
  return { required: true, ok: problems.length === 0, problems };
}

export const TEMPLATE = `${SECTION}
- Skills run: tdd, blast-radius, two-axis-review, engineering-principles, technical-writing, unslop
- Red run:
\`\`\`
<failing test output before the fix>
\`\`\`
- /simplify output:
\`\`\`
<real output>
\`\`\`
- Seat 1 session: local:<UUID> OR https://claude.ai/code/session_…
- Implementer session: <UUID, required for local reviews>
- Seat 1 review: <same-PR signed issue-comment URL, required for local reviews>
- Seat 1 model: <reviewing model, e.g. claude-opus-5-5>
- Seat 1 SHA: <head sha>
- Seat 2 model: <a different model from Seat 1>
- Seat 2 effort: <low, medium or high>
- Seat 2 SHA: <head sha>
- Seat 2 session: local:<a different UUID> OR an AutoFlow Slack permalink in C0CEKAY4GL8
- Seat 2 review: <a different same-PR signed issue-comment URL; every Seat 2 is signed>`;
