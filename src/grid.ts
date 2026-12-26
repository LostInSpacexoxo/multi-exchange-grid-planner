import { Decimal } from "decimal.js";

export const D = Decimal.clone({
  precision: 90,
  toExpNeg: -100,
  toExpPos: 100,
});
export class PlannerError extends Error {}
export function check(
  value: unknown,
  message = "Unexpected exchange response",
): asserts value {
  if (!value) throw new PlannerError(message);
}
export type Market = "spot" | "perp";
export interface Instrument {
  symbol: string;
  id: string;
  tick: string;
  lot: string;
  minSize: string;
  minNotional: string;
  // All sizes in base units. Contract venues require conversion at submission.
  contract?: string;
  significantDigits?: number;
  asset?: number;
}
export interface Book {
  bid: string;
  ask: string;
}
export interface Input {
  lower: string;
  upper: string;
  levels: number;
  budgetUsd: string;
  mode: "arithmetic" | "geometric";
  feeBps?: string;
}
export interface Order {
  side: "buy" | "sell";
  price: string;
  size: string;
  notionalUsd: string;
  spacingBps?: string;
  edgeBps?: string;
  profitUsd?: string;
}

export function positive(value: string, zero = false) {
  check(
    typeof value === "string" &&
      /^\d{1,18}(\.\d{1,18})?$/.test(value) &&
      (zero || new D(value).gt(0)),
    "Expected a positive decimal (up to 18 digits either side)",
  );
  return new D(value);
}
export function roundStep(
  value: Decimal.Value,
  step: Decimal.Value,
  up = false,
) {
  const ratio = new D(value).div(step);
  return (up ? ratio.ceil() : ratio.floor()).mul(step);
}
export function validate(input: Input) {
  check(
    positive(input.lower).lt(positive(input.upper)),
    "Lower must be below upper",
  );
  positive(input.budgetUsd);
  check(
    Number.isInteger(input.levels) && input.levels >= 2 && input.levels <= 1000,
    "Levels must be an integer from 2 to 1000",
  );
  check(["arithmetic", "geometric"].includes(input.mode), "Invalid mode");
  check(positive(input.feeBps ?? "10", true).lte(10000), "Invalid fee");
}
const bps = (v: Decimal) => v.mul(10000).toDecimalPlaces(4).toString();

export function grid(input: Input, instrument: Instrument, book: Book) {
  validate(input);
  check(
    /\/(USD|USDC|USDT)$/.test(instrument.symbol),
    "A USD, USDC or USDT quote is required",
  );
  const bid = positive(book.bid),
    ask = positive(book.ask);
  check(ask.gt(bid), "Invalid or crossed book");
  const mid = bid.plus(ask).div(2),
    spread = ask.minus(bid).div(mid);
  const lower = new D(input.lower),
    upper = new D(input.upper);
  const feeBps = input.feeBps ?? "10",
    fee = new D(feeBps).div(10000);
  const tick = positive(instrument.tick),
    lot = positive(instrument.lot);
  const minSize = positive(instrument.minSize, true),
    minCost = positive(instrument.minNotional, true);
  const warnings = new Set<string>();
  if (mid.lt(lower) || mid.gt(upper)) warnings.add("Mid outside grid range");
  const points: { price: Decimal; side: Order["side"] }[] = [];
  let rounded = false;
  for (let i = 0; i < input.levels; i++) {
    const fraction = new D(i).div(input.levels - 1);
    const raw =
      i === 0
        ? lower
        : i === input.levels - 1
          ? upper
          : input.mode === "arithmetic"
            ? lower.plus(
                upper
                  .minus(lower)
                  .mul(i)
                  .div(input.levels - 1),
              )
            : lower.mul(upper.div(lower).pow(fraction)).toSignificantDigits(60);
    if (raw.eq(mid)) continue;
    const sell = raw.gt(mid);
    // Hyperliquid accepts arbitrary integers and at most five significant figures for fractional prices.
    const step = instrument.significantDigits
      ? D.max(
          tick,
          D.min(1, new D(10).pow(raw.e + 1 - instrument.significantDigits)),
        )
      : tick;
    const price = roundStep(raw, step, sell);
    if (!price.eq(raw)) rounded = true;
    if (price.lt(lower) || price.gt(upper))
      warnings.add("Rounding to tick leaves range");
    if (price.lte(0) || points.at(-1)?.price.eq(price))
      warnings.add("Invalid or duplicate tick");
    points.push({ price, side: sell ? "sell" : "buy" });
  }
  const sum = points.reduce((s, p) => s.plus(p.price), new D(0));
  const size = sum.gt(0)
    ? roundStep(new D(input.budgetUsd).div(sum), lot)
    : new D(0);
  const orders = points.map(({ price, side }, i): Order => {
    const cost = size.mul(price);
    if (size.isZero() || size.lt(minSize) || cost.lt(minCost))
      warnings.add("Below minimum size or notional");
    const order: Order = {
      side,
      price: price.toString(),
      size: size.toString(),
      notionalUsd: cost.toString(),
    };
    const next = points[i + 1]?.price;
    if (!next || price.isZero()) return order;
    const spacing = next.minus(price).div(price);
    const profit = next.minus(price).minus(next.plus(price).mul(fee));
    if (spacing.lte(spread)) warnings.add("Spacing does not exceed spread");
    if (profit.lte(0)) warnings.add("Non-positive edge after fees");
    return {
      ...order,
      spacingBps: bps(spacing),
      edgeBps: bps(profit.div(price)),
      profitUsd: profit.mul(size).toString(),
    };
  });
  return {
    instrument,
    ...book,
    mid: mid.toString(),
    spreadBps: bps(spread),
    feeBps,
    rounded,
    totalUsd: size.mul(sum).toString(),
    orders,
    warnings: [...warnings],
  };
}
