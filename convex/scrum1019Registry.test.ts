import { describe, expect, test } from "vitest";
import { registrySelfCheck } from "./scrum1019PostCutoverCorrection";
import {
  SCRUM1019_CURRENCY, SCRUM1019_ITEMS, SCRUM1019_OPENING_DATE_MS, SCRUM1019_ORG_ID, SCRUM1019_OWNER_IDS,
} from "./utils/scrum1019Items";

/**
 * SCRUM-1019: the LITERAL production registry (this file does not mock it) against a hard-coded copy of the ADR's tables.
 * A figure, an account, a side, a date or a pinned id that drifts from the owner-approved table fails here.
 */
const NOV_PERIOD = "jh72q6y9b56kqmydperaqkrde98hke1g";
// id, group, cash side of the item's own cash line, amount, other account, original journal number (or forward), date
type Row = [string, "A" | "B" | "C", "DEBIT" | "CREDIT", number, string, string | null, number];
const TABLE: Row[] = [
  ["A1", "A", "DEBIT", 9_250_000, "OPENING_SUSPENSE", "JE-2ZQN8J6R5D", 1_794_664_853_424],
  ["A2", "A", "CREDIT", 10_500_000, "OPENING_SUSPENSE", "JE-R6098JJV4H", 1_795_194_313_522],
  ["A3", "A", "DEBIT", 9_350_000, "OPENING_SUSPENSE", "JE-FS7X8JY2H4", 1_795_686_546_041],
  ["A4", "A", "DEBIT", 170_000, "OPENING_SUSPENSE", "JE-RSK18J8TJ7", 1_794_739_864_678],
  ["A5", "A", "DEBIT", 120_000, "OPENING_SUSPENSE", "JE-Q1FX8J8TY3", 1_794_741_209_117],
  ["A6", "A", "CREDIT", 2_100_000, "OPENING_SUSPENSE", "JE-SAX18JZNWQ", 1_795_694_955_326],
  ["A7", "A", "DEBIT", 170_000, "OPENING_SUSPENSE", "JE-TWM58JZTXB", 1_795_689_801_288],
  ["A8", "A", "CREDIT", 50_000, "OPENING_SUSPENSE", "JE-47HH8JCZ6K", 1_794_928_658_018],
  ["B1", "B", "DEBIT", 9_100_000, "THIRD_PARTY_FUNDS_HELD", null, 1_794_614_400_000],
  ["B2", "B", "CREDIT", 9_053_000, "THIRD_PARTY_FUNDS_HELD", null, 1_794_700_800_000],
  ["B3", "B", "DEBIT", 1_900_000, "LOANS_FROM_INDIVIDUALS", null, 1_795_305_600_000],
  ["B4", "B", "DEBIT", 250_000, "LOANS_FROM_INDIVIDUALS", null, 1_795_046_400_000],
  ["C1", "C", "DEBIT", 100_000, "SALES_CONSIDERATION_REDUCTIONS", "JE-N8CS8JYFAW", 1_795_651_200_000],
  ["C2", "C", "CREDIT", 200_000, "SALES_CONSIDERATION_REDUCTIONS", "JE-N8CS8JYFAW", 1_795_651_200_000],
];

describe("the production registry is the owner-approved table", () => {
  test("pinned organization, owners, opening date and currency", () => {
    expect(SCRUM1019_ORG_ID).toBe("pd7pw6zrrz9q9ke4sdv6xtw6tn8g8v5n");
    expect([...SCRUM1019_OWNER_IDS]).toEqual(["kd7rn190vv3nkaxps66w4fx8g98eec38", "kd7v4m3cethfff28gkt49rccq58g98nt"]);
    expect(SCRUM1019_OPENING_DATE_MS).toBe(1_794_268_800_000);
    expect(new Date(SCRUM1019_OPENING_DATE_MS).toISOString()).toBe("2026-11-10T00:00:00.000Z");
    expect(SCRUM1019_CURRENCY).toBe("JOD");
  });

  test("fourteen items with the pinned figures, accounts, sides, dates and journal numbers", () => {
    expect(SCRUM1019_ITEMS.map((item) => item.id)).toEqual(TABLE.map((row) => row[0]));
    for (const [id, group, cashSide, amount, other, journal, date] of TABLE) {
      const item = SCRUM1019_ITEMS.find((candidate) => candidate.id === id)!;
      expect(item.group, id).toBe(group);
      const cash = item.lines.find((line) => line.account === "CASH_ON_HAND")!;
      const counter = item.lines.find((line) => line.account !== "CASH_ON_HAND")!;
      expect([cash.side, cash.amountMinor, counter.account, counter.amountMinor], id).toEqual([cashSide, amount, other, amount]);
      expect(counter.side, id).toBe(cashSide === "DEBIT" ? "CREDIT" : "DEBIT");
      expect(item.accountingDateMs, id).toBe(date);
      expect(item.original?.journalNumber ?? item.forward?.journalNumber ?? null, id).toBe(journal);
      if (group === "A") {
        expect(item.original!.periodId, id).toBe(NOV_PERIOD);
        // The offset is on the opposite side of the original's cash line and not larger than it.
        expect(item.original!.cashSide, id).not.toBe(cashSide);
        expect(item.original!.cashAmountMinor, id).toBeGreaterThanOrEqual(amount);
        expect(item.original!.accountingDateMs, id).toBe(date);
        expect(date, id).toBeGreaterThanOrEqual(SCRUM1019_OPENING_DATE_MS);
      }
    }
  });

  test("each B item carries its own owner-supplied date (SCRUM-1019 comments 26376-26379), fixed in code", () => {
    const iso = (id: string) => new Date(SCRUM1019_ITEMS.find((item) => item.id === id)!.accountingDateMs).toISOString();
    expect(iso("B1")).toBe("2026-11-14T00:00:00.000Z");
    expect(iso("B2")).toBe("2026-11-15T00:00:00.000Z");
    expect(iso("B3")).toBe("2026-11-22T00:00:00.000Z");
    expect(iso("B4")).toBe("2026-11-19T00:00:00.000Z");
  });

  test("A7 offsets 170 of the 870 custody cash line; B2 requires B1; only C carries a finance company", () => {
    const a7 = SCRUM1019_ITEMS.find((item) => item.id === "A7")!;
    expect([a7.original!.cashAmountMinor, a7.lines[0].amountMinor]).toEqual([870_000, 170_000]);
    expect(SCRUM1019_ITEMS.filter((item) => item.requires !== undefined).map((item) => [item.id, item.requires])).toEqual([["B2", "B1"]]);
    const dims = SCRUM1019_ITEMS.filter((item) => item.lines.some((line) => line.financeCompanyId !== undefined)).map((item) => item.id);
    expect(dims).toEqual(["C1", "C2"]);
    expect(SCRUM1019_ITEMS.find((item) => item.id === "C1")!.financeCompanyId).toBe("r174ep5k9jw7mfbwxem7dc9h2s8hj0kj");
  });

  test("debits equal credits per item, no bank line, and the net cash effect of all fourteen is +8,507,000", () => {
    for (const item of SCRUM1019_ITEMS) {
      const debit = item.lines.filter((l) => l.side === "DEBIT").reduce((s, l) => s + l.amountMinor, 0);
      const credit = item.lines.filter((l) => l.side === "CREDIT").reduce((s, l) => s + l.amountMinor, 0);
      expect(debit, item.id).toBe(credit);
      expect(item.lines.some((l) => (l.account as string) === "BANK_ACCOUNT"), item.id).toBe(false);
    }
    const net = (group: string) => SCRUM1019_ITEMS.filter((i) => i.group === group).reduce((sum, item) => {
      const cash = item.lines.find((l) => l.account === "CASH_ON_HAND")!;
      return sum + (cash.side === "DEBIT" ? cash.amountMinor : -cash.amountMinor);
    }, 0);
    expect([net("A"), net("B"), net("C")]).toEqual([6_410_000, 2_197_000, -100_000]);
    expect(registrySelfCheck(SCRUM1019_ITEMS)).toEqual({ ok: true, problems: [], netCashMinor: 8_507_000 });
  });

  test("the self-check catches an unbalanced, duplicated or dangling registry", () => {
    const first = SCRUM1019_ITEMS[0];
    const broken = { ...first, lines: [{ ...first.lines[0], amountMinor: first.lines[0].amountMinor + 1 }, first.lines[1]] as typeof first.lines };
    expect(registrySelfCheck([broken]).ok).toBe(false);
    expect(registrySelfCheck([first, first]).problems.join()).toMatch(/duplicate/);
    expect(registrySelfCheck([{ ...first, requires: "ZZ" }]).problems.join()).toMatch(/unknown/);
  });

  test("the self-check refuses two items that share one original event id", () => {
    const [first, second] = SCRUM1019_ITEMS;
    const sharing = { ...second, original: { ...second.original!, accountingEventId: first.original!.accountingEventId } };
    expect(registrySelfCheck([first, sharing]).problems.join()).toMatch(/shares an original event/);
    expect(registrySelfCheck([first, second]).ok).toBe(true);
  });
});
