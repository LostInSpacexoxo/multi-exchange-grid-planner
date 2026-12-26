import assert from "node:assert/strict";
import { exchanges, plan } from "../src/index.js";
import { message } from "../src/command.js";

if (process.env.RUN_LIVE_TESTS !== "1") {
  console.error("Public network tests require RUN_LIVE_TESTS=1");
  process.exit(1);
}
// The public planning API never builds a signed client or calls deploy.
for (const exchange of exchanges) {
  const market = exchange === "hyperliquid" ? "perp" : "spot";
  const symbol =
    exchange === "hyperliquid"
      ? "BTC/USDC"
      : exchange === "coinbase"
        ? "BTC/USD"
        : "BTC/USDT";
  try {
    const result = await plan(
      exchange,
      symbol,
      {
        lower: "10000",
        upper: "250000",
        levels: 5,
        mode: "geometric",
        budgetUsd: "200",
      },
      market,
    );
    assert.ok(
      result.orders.length >= 4 &&
        Number(result.mid) > 0 &&
        Number(result.instrument.tick) > 0 &&
        Number(result.instrument.lot) > 0,
    );
    console.log(
      exchange,
      market,
      symbol,
      result.mid,
      result.orders.length,
      "planned",
    );
  } catch (error) {
    console.error(exchange, message(error));
    process.exitCode = 1;
  }
}
