import { expect, test } from "vitest";
import { isContraToSection, sectionSignedMinor } from "./sectionSignedBalance";

// SCRUM-1086: the contra flag and the section sign come from one predicate, so they cannot disagree.
test("isContraToSection flags an account whose own side opposes its section and no other", () => {
  expect(isContraToSection("EQUITY", "DEBIT")).toBe(true);
  expect(isContraToSection("ASSET", "CREDIT")).toBe(true);
  expect(isContraToSection("ASSET", "DEBIT")).toBe(false);
  expect(isContraToSection("LIABILITY", "CREDIT")).toBe(false);
  expect(isContraToSection("EQUITY", "CREDIT")).toBe(false);
});

test("the flag is true exactly when the section total subtracts the balance", () => {
  const types = ["ASSET", "LIABILITY", "EQUITY"] as const;
  for (const type of types) {
    for (const side of ["DEBIT", "CREDIT"] as const) {
      expect(sectionSignedMinor(type, side, 100) < 0).toBe(isContraToSection(type, side));
    }
  }
});