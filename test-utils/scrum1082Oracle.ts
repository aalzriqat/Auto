// SCRUM-1082: the physical-car oracle. The car is judged by what stood on the lot, never by what the code wrote: ONE physical E-Star was
// counted on 10 Nov (row A, opening stock), bought again on 14 Nov (row B, the same car) and sold on 26 Nov. The books must show that car
// once while it stood and not at all after it left. `estarGlCount` reads 1400 as of a date from the period snapshots; the fixture's only
// stock is this car, so the 1400 balance divided by its cost is the number of E-Stars the books hold.
import { getCumulativeBalancesAsOf } from "../convex/accounting/accountSnapshots";
import { SYSTEM_KEYS } from "../convex/utils/defaultChart";
import { OPENING_AT, PRICE, SOLD_AT, type EstarWorld } from "./scrum1082Fixture";

/** How many E-Stars stood in stock at the end of the instant: one from the opening count until the sale, none after. */
export function physicalEstarCount(asOf: number): number {
  return asOf >= OPENING_AT && asOf < SOLD_AT ? 1 : 0;
}

/** How many E-Stars the ledger holds in Vehicle Inventory (1400) as of a date. */
export async function estarGlCount(w: EstarWorld, asOf: number): Promise<number> {
  const net = await w.t.run(async (ctx) => {
    const inventory = (await ctx.db.query("chartOfAccounts").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).take(500)).find((a) => a.systemKey === SYSTEM_KEYS.VEHICLE_INVENTORY)!;
    const balance = (await getCumulativeBalancesAsOf(ctx, w.orgId, asOf)).find((b) => b.accountId === inventory._id);
    return (balance?.debitMinor ?? 0) - (balance?.creditMinor ?? 0);
  });
  return net / (PRICE * 1000);
}
