# SCRUM-1139: the skill-evidence gate accepts any two different reviewer models

Status: accepted (owner ruling 2026-12-15). Supersedes the model rules of SCRUM-994 (Sol/Luna pairing), SCRUM-1002 (Gemini as Seat 2, expiry 2026-12-25), SCRUM-1042 (Fable as Seat 2, same expiry) and SCRUM-1129 (medium/high effort for Opus and Fable). It changes the gate scripts under `scripts/skillEnforcement/`, which run from `main` (`pull_request_target`), so a PR cannot loosen its own check.

## Owner ruling

"we need to change the gate so it accepts any 2 regardless of which model we use, it just has to be 2 different models / families" (2026-12-15). Recorded interpretation: two different models suffice, so Opus 5.5 plus Fable 5.2 (both Claude) is valid.

## Context

The gate carried a growing set of model allowlists and dated exceptions: Seat 1 had to be Opus 5.5; Seat 2 had to be a Codex Sol or Luna model at a model-specific effort, or, until 2026-12-25, Gemini 4 Hydrogen or claude-fable-5-2. Every change in which reviewers were available meant a gate PR, and the two dated exceptions were about to lapse. The owner's invariant is independence of review, not a vendor list.

## Decision

1. **No reviewer model allowlist and no model-specific expiry**, for Seat 1 and Seat 2, on the regular (financial) route and on the registered non-accounting route.
2. **The two seats must name different models, decided by one string rule that fails closed** (`normalizeModel`, `sameModel`). Strip chains (rounds 1 and 2) and token lists with noise words and prefix matching (round 3) each lost to free-text aliases, so the comparison is now deliberately blunt. The canonical string is built in this order: NFKC; remove zero-width and bidi control characters; lower-case; remove every `(...)` annotation (repeatedly, so nested ones go); cut at the first `@` and then the first `:`; keep the part after the last `/`; remove every character outside `[a-z0-9]`; remove leading provider and region words (`claude`, `anthropic`, `openai`, `google`, `vertex`, `bedrock`, `usgov`, `us`, `eu`, `apac`, `global`, repeated). `openrouter/anthropic/claude-opus-5-5 (high)@x` becomes `opus55`; `gpt-6.2-sol` and `gpt-6.2sol` become `gpt62sol`. **Same model: either canonical string contains the other as a substring** (an empty string never matches). Removing leading words only shortens a string, so it can only add refusals. **Valid model:** the raw name is 2 to 80 characters from letters, digits, space and `. _ - : @ / ( )` (judged after NFKC and invisible-character removal) and not a placeholder, and its canonical string is 2 to 80 characters with a letter and a digit and does not start with `unknown`, `default`, `none`, `tbd`, `same` or `auto`; `o3` is valid, `@stable` and `claude-4` are not. **Accepted over-refusal:** a name that contains another is refused as the same model even where the models differ, for example `gpt-6` vs `gpt-6.1-sol`, `opus-5` vs `opus-5-5`, `gpt-6.1` vs `gpt-6.12` and `o3` vs `o3-mini`; the reviewer then chooses a model whose name does not contain the other seat's. Different pairs pass (`gpt-6.1-sol` vs `gpt-6.2-sol`, `claude-opus-5-5` vs `claude-fable-5-2`, `o3` vs `o4`). The same model in both seats is refused before any signed report is read.3. **Effort is low, medium or high for either seat; anything above high is refused** (owner rule: never above high). A Slack-permalink seat records no effort and may say `not applicable`.
4. **Report prefixes are not tied to a model.** A local signed report uses one of the `Local Claude`, `Local Codex`, `Claude` or `Codex` prefixes (one for all of its lines), and its session may be written `local:<UUID>` or `codex:<UUID>`; the Seat 1 report must repeat the Seat 1 model line exactly. The registered non-accounting route is selected by its Seat 1 session being an AutoFlow Slack permalink, not by a model name (its protected per-PR registration of the Slack seat's model stays: it is a registry binding, not an allowlist).
5. **Every Seat 2 is signed (coordinator ruling, 2026-12-15, after the first review).** The form-only Seat 2 was tolerable only while it was bound to specific Codex models; with the allowlist gone it would have weakened the evidence. Every Seat 2, for any model, must carry a `Seat 2 review` line pointing at a signed same-PR collaborator report (or the registered Slack permalink), whose model, effort, SHA and CERTIFY verdict match the body (separate local UUID or Slack permalink, never-edited comment, effort word repeated in the report). A body without the line is refused ("Seat 2 needs a signed review"). The registered non-accounting route already required it. The Seat 2 SHA is the exact head or an earlier PR commit whose certificate carries to the head by the SCRUM-874 proof, the same as Seat 1. A signed Seat 2 no longer requires a local-review Seat 1 (that condition belonged to the Gemini and Fable special cases; Seat 1 rules are unchanged).

## Kept unchanged

Signed seat comments with session, model, effort, SHA and verdict lines; SHA binding to the full current head; certificate carry across update-from-main merges (SCRUM-874); red run naming a test in the PR diff; `/simplify` output; the implementer session line and its separation from every seat; edited or non-collaborator reports refused; the check verifies form, not model execution.

## Revocation

Report discovery (`localReviewUrls`, used by `refresh`) lists every signed seat report on every route, including a signed Seat 2 behind a cloud (claude.ai) Seat 1. Editing any seat report therefore re-evaluates the check and replaces the earlier result.

## Consequences and residual risk

- Two reviews on two names are accepted whatever those names are. The gate cannot tell a strong reviewer from a weak one; the seats' own signed comments, read by the owner, remain the authoritative evidence. This is the owner's explicit choice.
- There is no form-only Seat 2 left. Fixtures and tests that relied on one now supply a signed Seat 2.
- Gemini and Fable ceased to need their special-case routes and expiry constants; `GEMINI_SEAT2_*` and `FABLE_SEAT2_*` exports are gone, and `SEAT2_SIGNED_HELP` replaces both help texts.
- Tests: `scripts/skillEnforcement/anyTwoModels.test.ts` is new (it failed first); `seat2Pairing`, `geminiSeat2`, `fableSeat2`, `nonFinancialReviewerEvidence`, `certificateCarry` and `skillEnforcement` tests that asserted the old allowlists, expiry or effort rules were rewritten to the new rule.
