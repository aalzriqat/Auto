/**
 * SCRUM-1067 - the comparison key of a manual finance company's name.
 *
 * A manual financier has no party row: its identity is the name typed off the
 * approval letter. The same company is typed many ways ("Al-Ameen Islamic
 * Finance", "al ameen islamic finance", Arabic with or without hamza, harakat
 * or tatweel), so the NAME alone cannot say that two deals have the same payer.
 * This pure function is the one place that decides "same name"; it is stored
 * beside the display name (`manualApproval.financierNameKey`) and used to
 *   - offer names already used in the organisation,
 *   - snap a re-typed name onto the display name already in use,
 *   - refuse a name that is a configured finance company.
 * It never rewrites a posted row: posting surfaces keep comparing the frozen
 * DISPLAY name.
 *
 * Rules, in order: Unicode NFKC; Arabic and Persian digits to ASCII; Arabic
 * harakat (U+064B-U+065F, U+0670) and tatweel (U+0640) removed; alef with
 * hamza/madda/wasla to bare alef; teh marbuta to heh; alef maksura to yeh;
 * lower-case (`String.prototype.toLowerCase`, not Unicode case folding: Turkish dotted I and
 * German sharp s are lower-cased the same way on every runtime and are not folded to i or ss); every run of anything that is not a
 * letter, number or combining mark becomes one space; trimmed.
 *
 * Leaf module: no Convex imports, so it can be tested and reused anywhere.
 */
const ARABIC_MARKS = /[ً-ٰٟـ]/g;
const NON_WORD_RUNS = /[^\p{L}\p{N}\p{M}]+/gu;

function asciiDigit(char: string): string {
  const code = char.charCodeAt(0);
  if (code >= 0x0660 && code <= 0x0669) return String(code - 0x0660); // Arabic-Indic
  if (code >= 0x06f0 && code <= 0x06f9) return String(code - 0x06f0); // Extended Arabic-Indic
  return char;
}

export function financierNameKey(raw: string): string {
  return raw
    .normalize("NFKC")
    .replace(/[٠-٩۰-۹]/g, asciiDigit)
    .replace(ARABIC_MARKS, "")
    .replace(/[آأإٱ]/g, "ا") // آ أ إ ٱ -> ا
    .replace(/ة/g, "ه") // ة -> ه
    .replace(/ى/g, "ي") // ى -> ي
    .toLowerCase()
    .replace(NON_WORD_RUNS, " ")
    .trim();
}
