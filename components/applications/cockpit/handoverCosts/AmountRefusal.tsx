import { parseTypedAmount } from "@/lib/moneyDisplay";
import { parseMajor } from "./parseMajor";

/** Why a typed amount is refused, in place: more decimals than the currency holds, or not an amount. */
export function AmountRefusal({
  amount,
  scale,
  t,
}: {
  amount: string;
  scale: number;
  t: (key: string) => string;
}) {
  if (amount.trim() === "" || parseMajor(amount, scale) !== null) return null;
  return (
    <p role="alert" className="text-xs font-medium text-destructive">
      {t(
        parseTypedAmount(amount, scale).tooPrecise
          ? "AmountTooPrecise"
          : "CostAmountRequired",
      )}
    </p>
  );
}
