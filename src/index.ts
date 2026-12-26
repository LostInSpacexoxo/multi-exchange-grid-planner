import { check, grid, validate, type Input, type Market } from "./grid.js";
import { venue, type Exchange } from "./venues/index.js";

export {
  grid,
  roundStep,
  type Input,
  type Book,
  type Instrument,
  type Market,
  type Order,
} from "./grid.js";
export { exchanges, type Exchange } from "./venues/index.js";
export function markets(exchange: Exchange, market: Market = "spot") {
  return venue(exchange, market).markets();
}
export async function plan(
  exchange: Exchange,
  symbol: string,
  input: Input,
  market: Market = "spot",
) {
  validate(input);
  const client = venue(exchange, market);
  const matches = (await client.markets()).filter(
    (m) => m.symbol === symbol.toUpperCase(),
  );
  const [instrument] = matches;
  check(
    instrument && matches.length === 1,
    "Symbol unavailable or ambiguous. Check markets for this venue and market",
  );
  const book = await client.book(instrument.id);
  return {
    exchange,
    market,
    ...grid(
      {
        ...input,
        feeBps: input.feeBps ?? (exchange === "hyperliquid" ? "20" : "10"),
      },
      instrument,
      book,
    ),
  };
}
