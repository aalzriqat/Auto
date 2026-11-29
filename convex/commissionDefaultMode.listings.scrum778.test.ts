/**
 * SCRUM-778 part 3 of 3: the commission listing reads resolve an unset mode as MANUAL.
 */
import { describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";

import { makeSeedDealer } from "../test-utils/commissionDefaultModeFixture";

vi.mock("./rateLimit", () => ({
  rateLimiter: {
    limit: vi.fn().mockResolvedValue({ ok: true }),
    check: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
  },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

const seedDealer = makeSeedDealer(import.meta.glob("./**/*.*s"));
/**
 * The two commission listing reads must resolve an unset mode as MANUAL.
 * A completed sale with no computed commission is the discriminator: an
 * automatic mode flags it for recalculation, MANUAL lists it as undecided work.
 */
describe("SCRUM-778: the commission listings read an unset mode as MANUAL", () => {
  async function uncomputedSale(suffix: string, mode?: "MANUAL" | "AUTO_MEMBER") {
    const d = await seedDealer(suffix, mode);
    const saleId = await d.completeSale();
    // Strip any computed commission: a COMPLETED sale whose commission was never computed.
    await d.t.run((ctx) => ctx.db.patch(saleId, { commissionAmount: undefined }));
    return { d, saleId };
  }

  test("commissionPage (listCommissionsPaginated): an unset org gets the manual work queue", async () => {
    const { d, saleId } = await uncomputedSale("list_pg_unset");
    const res = await d.as.query(api.sales.listCommissionsPaginated, {
      orgId: d.orgId, paginationOpts: { numItems: 20, cursor: null },
    });
    const row = res.page.find((r) => r._id === saleId);
    expect(row?.needsRecalculation).toBe(false);
    expect(row?.canSetAmount).toBe(true);

    const { d: m, saleId: mSale } = await uncomputedSale("list_pg_manual", "MANUAL");
    const mRes = await m.as.query(api.sales.listCommissionsPaginated, {
      orgId: m.orgId, paginationOpts: { numItems: 20, cursor: null },
    });
    const mRow = mRes.page.find((r) => r._id === mSale);
    expect(mRow?.needsRecalculation).toBe(false);
    expect(mRow?.canSetAmount).toBe(true);
  });

  test("listCommissions (deprecated unpaginated read): an unset org gets the manual work queue", async () => {
    const { d, saleId } = await uncomputedSale("list_legacy_unset");
    const rows = await d.as.query(api.sales.listCommissions, { orgId: d.orgId });
    expect(rows.find((r) => r._id === saleId)).toBeUndefined();

    const { d: m, saleId: mSale } = await uncomputedSale("list_legacy_manual", "MANUAL");
    const mRows = await m.as.query(api.sales.listCommissions, { orgId: m.orgId });
    expect(mRows.find((r) => r._id === mSale)).toBeUndefined();

    // Control: an organisation that stored AUTO_MEMBER explicitly still lists the uncomputed completed sale.
    const { d: a, saleId: aSale } = await uncomputedSale("list_legacy_auto", "AUTO_MEMBER");
    const aRows = await a.as.query(api.sales.listCommissions, { orgId: a.orgId });
    expect(aRows.find((r) => r._id === aSale)).toBeDefined();
  });
});
