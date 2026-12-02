// SCRUM-1083 door fixture: an organisation whose ledger, payroll, advances, commissions, partners and payable reproduce the pinned
// production baseline of 30/11/2026 (every pinned id is mapped to a fixture row; the production constants are never edited).
import { makeFunctionReference } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import { incrementAccountSnapshot } from "../convex/accounting/accountSnapshots";
import { netByCode, pnlBetween } from "../convex/utils/scrum1083DoorLedger";
import { SCRUM1083_DOOR_PRODUCTION, type DoorTargets } from "../convex/utils/scrum1083DoorTargets";
import {
  SCRUM1083_DECEMBER_DATE, SCRUM1083_PAID_AT, SCRUM1083_PARTNER_MOVEMENTS, SCRUM1083_PAYABLE_INCREASE, type PartnerMovementTarget,
} from "../convex/utils/scrum1083Targets";
import {
  DEC_START, NOV_START, seedCloseWorld, seedOpeningPayable, seedPartners, type CloseWorld, type PayableWorld,
} from "./scrum1083Fixture";

export const seedHookRef = makeFunctionReference<"mutation", { kind: string; args: Record<string, unknown> }, null>("__scrum1083WrappedHarness:seedHook");
export const applyRef = makeFunctionReference<"mutation", { actorId: Id<"users">; confirm: string; mode: "rehearse" | "apply" }, unknown>("scrum1083NovemberClose:applyScrum1083");
export const planRef = makeFunctionReference<"query", { confirm: string }, { problems: string[]; alreadyApplied: boolean }>("scrum1083NovemberClose:planScrum1083");

export interface DoorWorld extends CloseWorld {
  targets: DoorTargets;
  movements: ReadonlyArray<PartnerMovementTarget>;
  increase: typeof SCRUM1083_PAYABLE_INCREASE;
  payable: PayableWorld;
  /** production id -> fixture id */
  ids: Map<string, string>;
  users: Record<string, Id<"users">>;
}

const T = SCRUM1083_DOOR_PRODUCTION;
const at = (iso: string): number => Date.parse(iso);
/** [advance id, holder key, amount, recovered, status, date, method]. Facts of production, section E. */
const ADVANCES: ReadonlyArray<readonly [string, string, number, number, "OUTSTANDING" | "RECOVERED", string, string | undefined]> = [
  ["ps74k3dvmwatz23tbm4kf9tngd8j74qk", "amer", 20_000, 0, "OUTSTANDING", "2026-11-14T21:04:19.605Z", "CASH"],
  ["ps72cx2meek8j8s5z1a5634ct98j8pmh", "khleif", 170_000, 170_000, "RECOVERED", "2026-11-15T10:51:04.678Z", "CASH"],
  ["ps7a3xfrmbsm9jy9chy7za301s8j9tdm", "amer", 120_000, 0, "OUTSTANDING", "2026-11-15T11:13:29.117Z", "CASH"],
  ["ps76tbj7sa7z0zv2c2pvf1j9ax8j8vwy", "khleif", 50_000, 0, "OUTSTANDING", "2026-11-15T11:20:44.777Z", "CASH"],
  ["ps73fpj3xchqsz89sjebkjzvq98jg0p9", "amer", 20_000, 0, "OUTSTANDING", "2026-11-19T13:52:16.192Z", "CASH"],
  ["ps74pbzrbdqbamkdr32vt0hb8h8jvs5m", "barbari", 36_000, 0, "OUTSTANDING", "2026-11-24T12:53:19.165Z", "CASH"],
  ["ps79ffypatqavyh5qbaas9cgrs8jzdcn", "alaa", 50_000, 50_000, "RECOVERED", "2026-11-26T09:21:02.819Z", "CASH"],
  ["ps71dwq054g9tqcaazpwqfc4mh8jyb8b", "barbari", 14_000, 0, "OUTSTANDING", "2026-11-26T09:21:33.447Z", "CASH"],
  ["ps74mkczsp4e1a790mbrfsravn8jzwfz", "amer", 10_000, 0, "OUTSTANDING", "2026-11-26T09:21:44.627Z", "CASH"],
  ["ps7d6r134xz95hpgaw3w294dcx8jzqj6", "alaa", 100_000, 0, "OUTSTANDING", "2026-11-26T09:22:58.447Z", "CASH"],
  ["ps7adk85tx33n96hkxbk6m8sz58jyn2n", "baker", 10_000, 10_000, "RECOVERED", "2026-11-26T10:33:23.000Z", "CASH"],
  ["ps7697kxsz9z2ttkxbe31zxeas8k0kh8", "amer", 470_000, 0, "OUTSTANDING", "2026-11-27T22:52:08.024Z", undefined],
  ["ps76z5tqv3f2rfc479g8m7r18x8k0461", "thaer", 150_000, 150_000, "RECOVERED", "2026-11-27T23:04:47.178Z", "CASH"],
  ["ps755jfz9e96e53wmgq2tn10tn8k5ffj", "owner", 50_000, 0, "OUTSTANDING", "2026-11-29T18:30:00.829Z", "BANK_TRANSFER"],
  ["ps74hen40fzpgm8a04dvsxzqs18k70br", "amer", 15_000, 0, "OUTSTANDING", "2026-11-30T12:57:28.537Z", "CASH"],
  ["ps7c6550340c6sgw5n5hef03m18k7jx0", "amer", 40_000, 0, "OUTSTANDING", "2026-11-30T12:57:36.737Z", "CASH"],
  ["ps754433ej9353pe9k6pvz2wmx8k6spf", "khleif", 20_000, 0, "OUTSTANDING", "2026-11-30T13:29:35.970Z", "CASH"],
];
const USER_KEYS: Record<string, string> = {
  baker: T.payroll.payslips[0].userId, amer: T.payroll.payslips[1].userId, majali: T.payroll.payslips[2].userId, barbari: T.payroll.payslips[3].userId,
  khleif: T.payroll.payslips[4].userId, owner: T.ownerId, thaer: T.payroll.payslips[6].userId, alaa: T.directRecovery.userId,
};
const SALE_DATE = NOV_START + 20 * 86_400_000;

export async function journal(w: CloseWorld, spec: { number: string; date: number; periodId: Id<"accountingPeriods">; category: "SYSTEM" | "REVERSAL"; sourceType: string; sourceId: string; lines: Array<{ accountId: Id<"chartOfAccounts">; minor: number; currency?: string }>; bank?: { accountId: Id<"chartOfAccounts">; bankAccountId: Id<"bankAccounts"> } }): Promise<void> {
  await w.t.run(async (ctx) => {
    const eventId = await ctx.db.insert("accountingEvents", {
      orgId: w.orgId, eventType: "FIXTURE_BASELINE", sourceType: spec.sourceType, sourceId: spec.sourceId, eventVersion: 1, idempotencyKey: `fixture-${spec.number}`,
      occurredAt: spec.date, accountingDate: spec.date, currency: "JOD", payload: {}, status: "POSTED", createdBy: w.ownerId, createdAt: spec.date,
    });
    const journalId = await ctx.db.insert("journalEntries", {
      orgId: w.orgId, accountingEventId: eventId, journalNumber: spec.number, accountingDate: spec.date, periodId: spec.periodId, sourceType: spec.sourceType, sourceId: spec.sourceId,
      category: spec.category, memo: `baseline ${spec.number}`, status: "POSTED", currency: "JOD", postedBy: w.ownerId, postedAt: spec.date, createdAt: spec.date,
    });
    await ctx.db.patch(eventId, { journalEntryId: journalId });
    let n = 0;
    for (const line of spec.lines) {
      n += 1;
      const debitMinor = line.minor > 0 ? line.minor : 0;
      const creditMinor = line.minor < 0 ? -line.minor : 0;
      await ctx.db.insert("journalLines", { orgId: w.orgId, journalEntryId: journalId, lineNumber: n, accountId: line.accountId, debitMinor, creditMinor, currency: line.currency ?? "JOD", scale: 3, accountingDate: spec.date, reportPosted: true, description: "baseline", ...(spec.bank?.accountId === line.accountId ? { bankAccountId: spec.bank.bankAccountId } : {}) });
      await incrementAccountSnapshot(ctx as never, { orgId: w.orgId, accountId: line.accountId, currency: line.currency ?? "JOD", periodId: spec.periodId, debitMinor, creditMinor });
    }
  });
}

/** Rewrites every production id (and the one account code that differs) in a JSON-able value. */
export function remap<V>(value: V, ids: ReadonlyMap<string, string>): V {
  let text = JSON.stringify(value);
  for (const [from, to] of ids) text = text.split(from).join(to);
  return JSON.parse(text) as V;
}

export async function seedDoorWorld(modules: Record<string, () => Promise<unknown>>, suffix: string): Promise<DoorWorld> {
  const w = await seedCloseWorld(modules, suffix);
  const ids = new Map<string, string>([[T.ownerId, String(w.ownerId)], [T.periods.novId, String(w.novPeriodId)], [T.periods.decId, String(w.decPeriodId)]]);
  const users: Record<string, Id<"users">> = { owner: w.ownerId };
  const payable = await seedOpeningPayable(w, SCRUM1083_PAID_AT);
  ids.set(T.payable.payableId, String(payable.payableId));
  ids.set(SCRUM1083_PAYABLE_INCREASE.openingDraftId, String(payable.draftId));
  const partners = await seedPartners(w);
  ids.set(T.partners[0].partnerId, String(partners.thaer));
  ids.set(T.partners[1].partnerId, String(partners.alaa));
  ids.set(T.partners[2].partnerId, String(partners.haymon));
  for (const key of ["baker", "amer", "majali", "barbari", "khleif", "thaer", "alaa"]) {
    users[key] = await w.t.run((ctx) => ctx.db.insert("users", { clerkId: `s1083_${key}_${suffix}`, email: `${key}${suffix}@x.com`, name: key, ...(key === "khleif" ? { disabled: true } : {}) }));
    ids.set(USER_KEYS[key], String(users[key]));
  }
  const prior = await w.t.run((ctx) => ctx.db.insert("accountingPeriods", {
    orgId: w.orgId, startDate: Date.UTC(2026, 9, 1), endDate: NOV_START - 1, fiscalYear: 2026, periodNumber: 1, status: "CLOSED", createdAt: 1,
  }));
  ids.set(T.periods.priorId, String(prior));
  const banks = await w.t.run(async (ctx) => {
    const out: string[] = [];
    for (let i = 0; i < T.bankIds.length; i += 1) {
      out.push(await ctx.db.insert("bankAccounts", { orgId: w.orgId, name: "b", currency: "JOD", openingBalanceMinor: 0, openingBalanceDate: 1, isActive: true, isReconciliationTarget: false, createdBy: w.ownerId, createdAt: 1, updatedAt: 1 } as never));
    }
    return out;
  });
  T.bankIds.forEach((bank, i) => ids.set(bank, banks[i]));
  // Payroll, compensation, cancelled runs.
  await w.t.run(async (ctx) => {
    for (const slip of T.payroll.payslips) {
      await ctx.db.insert("employeeCompensation", { orgId: w.orgId, userId: ids.get(slip.userId) as Id<"users">, monthlySalaryMinor: slip.salaryMinor, currency: "JOD", effectiveFrom: at("2026-11-26T09:17:27.668Z"), active: true, createdAt: 1, updatedAt: 1 });
    }
    for (const runId of T.payroll.cancelledRunIds) {
      ids.set(runId, String(await ctx.db.insert("payrollRuns", { orgId: w.orgId, periodYear: 2026, periodMonth: 11, currency: "JOD", status: "CANCELLED", totalGrossMinor: 0, totalNetMinor: 0, createdAt: 1, updatedAt: 1 })));
    }
  });
  // Sales, commission lines, and their accrual events through the real hooks.
  const accrue = (kind: string, args: Record<string, unknown>) => w.t.mutation(seedHookRef, { kind, args });
  const created = await w.t.run(async (ctx) => {
    const customerId = await ctx.db.insert("customers", { orgId: w.orgId, firstName: "c", lastName: "c", createdAt: 1 });
    const vehicleId = await ctx.db.insert("vehicles", { orgId: w.orgId, make: "m", model: "m", year: 2020, mileage: 0, color: "w", fuelType: "p", transmission: "a", sellingPrice: 1000, status: "SOLD" } as never);
    const sale = async (salesperson: Id<"users">, commissionAmount: number, extra: Record<string, unknown> = {}): Promise<Id<"sales">> =>
      await ctx.db.insert("sales", { orgId: w.orgId, vehicleId, customerId, salespersonId: salesperson, salePrice: 1000, saleDate: SALE_DATE, status: "COMPLETED", commissionAmount, ...extra } as never);
    const out: Array<{ prod: string; id: Id<"sales">; user: Id<"users">; minor: number; seq: number }> = [];
    for (const slip of T.payroll.payslips) {
      for (const pin of slip.sales) {
        const user = ids.get(slip.userId) as Id<"users">;
        const barbariAdjusted = pin.saleId === "h57yedk2y595st1wd90m7at0e98jvrsh";
        out.push({ prod: pin.saleId, id: await sale(user, pin.minor / 1000, barbariAdjusted ? { commissionAdjustmentSeq: 1 } : {}), user, minor: barbariAdjusted ? 135_000 : pin.minor, seq: barbariAdjusted ? 1 : 0 });
      }
    }
    const waivedUser = ids.get(T.waivedSale.salespersonId) as Id<"users">;
    out.push({ prod: T.waivedSale.saleId, id: await sale(waivedUser, T.waivedSale.minor / 1000), user: waivedUser, minor: T.waivedSale.minor, seq: 0 });
    const carrier = await sale(w.ownerId, 0);
    const lines: Array<{ prod: string; id: Id<"dealCommissionLines">; user: Id<"users">; minor: number }> = [];
    for (const slip of T.payroll.payslips) {
      for (const pin of slip.lines) {
        const user = ids.get(slip.userId) as Id<"users">;
        lines.push({ prod: pin.lineId, id: await ctx.db.insert("dealCommissionLines", { orgId: w.orgId, saleId: carrier, kind: "SALE", employeeId: user, amountMinor: pin.minor, currency: "JOD", createdBy: w.ownerId }), user, minor: pin.minor });
      }
    }
    return { out, lines, carrier };
  });
  for (const s of created.out) {
    ids.set(s.prod, String(s.id));
    await accrue("saleAccrued", { orgId: w.orgId, saleId: s.id, salespersonId: s.user, amountMinor: s.minor, currency: "JOD", actorId: w.ownerId, occurredAt: SALE_DATE });
    if (s.seq === 1) await accrue("saleAdjusted", { orgId: w.orgId, saleId: s.id, salespersonId: s.user, sequence: 1, deltaMinor: -60_000, currency: "JOD", actorId: w.ownerId, occurredAt: SALE_DATE });
  }
  for (const l of created.lines) {
    ids.set(l.prod, String(l.id));
    await accrue("lineAccrued", { orgId: w.orgId, lineId: l.id, saleId: created.carrier, employeeId: l.user, amountMinor: l.minor, currency: "JOD", actorId: w.ownerId, occurredAt: SALE_DATE });
  }
  // Advances (17 rows), the four direct recoveries, and the issuance of every outstanding one through the real hook.
  for (const [prod, key, amountMinor, recoveredMinor, status, date, method] of ADVANCES) {
    const when = at(date);
    const id = await w.t.run((ctx) => ctx.db.insert("employeeAdvances", {
      orgId: w.orgId, userId: users[key], amountMinor, recoveredMinor, currency: "JOD", date: when, ...(method === undefined ? {} : { method: method as "CASH" | "BANK_TRANSFER" }),
      status, createdBy: w.ownerId, createdAt: when, updatedAt: when,
    }));
    ids.set(prod, String(id));
    if (recoveredMinor > 0) {
      await w.t.run((ctx) => ctx.db.insert("employeeAdvanceRecoveries", { orgId: w.orgId, advanceId: id, userId: users[key], amountMinor: recoveredMinor, currency: "JOD", method: "CASH", source: "DIRECT", recoveredAt: when + 1000, recoveredBy: w.ownerId }));
    } else {
      await accrue("advancePaid", { orgId: w.orgId, advanceId: id, userId: users[key], amountMinor, currency: "JOD", paymentMethod: "CASH", actorId: w.ownerId, occurredAt: when });
    }
  }
  const expenseId = await w.t.run((ctx) => ctx.db.insert("expenses", { orgId: w.orgId, title: "duplicate", amount: 65, date: SALE_DATE, category: "OTHER", isDeleted: true, reversedAt: SCRUM1083_DECEMBER_DATE } as never));
  ids.set(T.expenses.duplicateId, String(expenseId));
  // Account ids and codes of the pinned accounts.
  const accounts = await w.t.run((ctx) => ctx.db.query("chartOfAccounts").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).collect());
  const byKey = (key: string) => accounts.find((a) => a.systemKey === key);
  const pinnedAccounts = T.accounts.map((pin) => {
    const row = pin.code === "2500" ? byKey("ACCOUNTS_PAYABLE_SUPPLIERS") : accounts.find((a) => a.code === pin.code);
    if (!row) throw new Error(`fixture chart lacks ${pin.code}`);
    ids.set(pin.id, String(row._id));
    return { pin, row };
  });
  const apCode = pinnedAccounts.find((p) => p.pin.code === "2500")!.row.code;
  const mappedTargets = remap(T, ids);
  const targets: DoorTargets = {
    ...mappedTargets,
    accounts: mappedTargets.accounts.map((a) => (a.code === "2500" ? { ...a, code: apCode, systemKey: byKey("ACCOUNTS_PAYABLE_SUPPLIERS")?.systemKey } : a)),
    baseline: { ...mappedTargets.baseline, balances: mappedTargets.baseline.balances.map((b) => (b.code === "2500" ? { ...b, code: apCode } : b)) },
    closing: { ...mappedTargets.closing, at30: mappedTargets.closing.at30.map((b) => (b.code === "2500" ? { ...b, code: apCode } : b)) },
  };
  const codeToId = new Map(accounts.map((a) => [a.code, a._id] as const));
  const bank1110 = codeToId.get("1110") as Id<"chartOfAccounts">;
  const current = new Map(Object.entries(await w.t.run(async (ctx) => Object.fromEntries(await netByCode(ctx as never, w.orgId, SCRUM1083_PAID_AT)))));
  const lines = new Map<string, number>();
  for (const pin of targets.baseline.balances) {
    const diff = pin.minor - (current.get(pin.code) ?? 0);
    if (diff !== 0) lines.set(pin.code, diff);
  }
  const pinnedCodes = new Set(targets.baseline.balances.map((b) => b.code));
  const pnlCodes = [...lines.keys()].filter((c) => c >= "4");
  const pnlNow = pnlBetween(current, new Map()) + pnlCodes.reduce((sum, c) => sum + (lines.get(c) ?? 0), 0);
  const revenue = accounts.find((a) => a.code.startsWith("4") && !pinnedCodes.has(a.code))!;
  lines.set(revenue.code, targets.baseline.novemberPnlMinor - pnlNow);
  const asset = accounts.find((a) => a.code.startsWith("1") && !pinnedCodes.has(a.code) && a.code !== "1910")!;
  lines.set(asset.code, -[...lines.values()].reduce((sum, v) => sum + v, 0));
  await journal(w, {
    number: "PLUG-NOV", date: SALE_DATE + 86_400_000, periodId: w.novPeriodId, category: "SYSTEM", sourceType: "fixture", sourceId: "plug",
    lines: [...lines].map(([code, minor]) => ({ accountId: codeToId.get(code) as Id<"chartOfAccounts">, minor })), bank: { accountId: bank1110, bankAccountId: banks[0] as Id<"bankAccounts"> },
  });
  // December 1: the bank-to-cash transfer of the production books, and the December reversal JE-41GN8K8933 of the duplicate expense.
  const cash = codeToId.get("1100") as Id<"chartOfAccounts">;
  const bank = bank1110;
  const general = byKey("GENERAL_EXPENSE")!._id;
  await journal(w, { number: "PLUG-DEC1", date: DEC_START + 36_000_000, periodId: w.decPeriodId, category: "SYSTEM", sourceType: "fixture", sourceId: "transfer", lines: [{ accountId: cash, minor: 14_341_000 }, { accountId: bank, minor: -14_341_000 }], bank: { accountId: bank, bankAccountId: banks[0] as Id<"bankAccounts"> } });
  await journal(w, { number: T.expenses.reversalJournalNumber, date: SCRUM1083_DECEMBER_DATE, periodId: w.decPeriodId, category: "REVERSAL", sourceType: "expenses", sourceId: String(expenseId), lines: [{ accountId: cash, minor: 65_000 }, { accountId: general, minor: -65_000 }] });
  const movements = SCRUM1083_PARTNER_MOVEMENTS.map((m) => remap(m, ids));
  const increase = remap(SCRUM1083_PAYABLE_INCREASE, ids);
  return { ...w, targets, movements, increase, payable, ids, users };
}