import { describe, expect, it } from "vitest";
import { normalize } from "./PageFinder";

// The regex the finder used before the marks were listed one by one.
const previousStrip = /[ـً-ٟ]/g;
const previousNormalize = (value: string) =>
  value.trim().toLowerCase().normalize("NFKD").replace(previousStrip, "");

describe("PageFinder normalize", () => {
  it("removes tatweel", () => {
    expect(normalize("مــال")).toBe("مال");
  });

  it("removes each Arabic mark from U+064B to U+065F", () => {
    for (let code = 0x064b; code <= 0x065f; code += 1) {
      const mark = String.fromCharCode(code);
      expect(normalize(`م${mark}ا`), `U+${code.toString(16)}`).toBe("ما");
    }
  });

  it("keeps the characters on either side of the mark range", () => {
    expect(normalize("ي٠")).toBe(previousNormalize("ي٠"));
    expect(normalize("٠١")).toBe(previousNormalize("٠١"));
  });

  it("matches the previous regex for every code point in the Arabic blocks and Latin text", () => {
    for (let code = 0x0020; code <= 0x06ff; code += 1) {
      const text = ` Ab${String.fromCharCode(code)}ـًّc `;
      expect(normalize(text), `U+${code.toString(16)}`).toBe(previousNormalize(text));
    }
  });
});
