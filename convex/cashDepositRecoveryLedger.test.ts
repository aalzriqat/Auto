import { describe, expect, test } from "vitest";
import { recoveryJournalMatches } from "./utils/cashDepositRecoveryLedger";

describe("SCRUM-1170 recovery journal", () => {
  const debit = {
    account: "4200",
    debitMinor: 50_000,
    creditMinor: 0,
    currency: "JOD",
    scale: 3,
  };
  const credit = {
    account: "2100",
    debitMinor: 0,
    creditMinor: 50_000,
    currency: "JOD",
    scale: 3,
  };

  test("proves an exact JOD forfeiture reversal without touching cash or bank", () => {
    expect(recoveryJournalMatches([credit, debit], "4200", "2100", 50_000)).toBe(true);
    expect(recoveryJournalMatches([{ ...credit, account: "1100" }, debit], "4200", "2100", 50_000)).toBe(false);
    expect(recoveryJournalMatches([{ ...credit, account: "1110" }, debit], "4200", "2100", 50_000)).toBe(false);
    expect(recoveryJournalMatches([credit, { ...debit, debitMinor: 49_999 }], "4200", "2100", 50_000)).toBe(
      false,
    );
    expect(recoveryJournalMatches([credit, { ...debit, currency: "USD" }], "4200", "2100", 50_000)).toBe(false);
    expect(recoveryJournalMatches([credit, { ...debit, scale: 2 }], "4200", "2100", 50_000)).toBe(false);
    expect(recoveryJournalMatches([credit, debit, { ...debit, debitMinor: 0 }], "4200", "2100", 50_000)).toBe(
      false,
    );
  });
});
