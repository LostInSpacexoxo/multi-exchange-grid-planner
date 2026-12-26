import { test } from "node:test";
import assert from "node:assert/strict";
import { grid, roundStep } from "../src/grid.js";

export const instrument = {
  symbol: "BTC/USDT",
  id: "BTCUSDT",
  tick: "0.05",
  lot: "0.001",
  minSize: "0.001",
  minNotional: "1",
};
const book = { bid: "100", ask: "101" };
const input = {
  lower: "90",
  upper: "110",
  levels: 3,
  budgetUsd: "100",
  mode: "arithmetic" as const,
};

test("arithmetic, equal base size, two fees and spread", () => {
  const g = grid(input, instrument, book);
  assert.deepEqual(
    g.orders.map((o) => [o.side, o.price, o.size]),
    [
      ["buy", "90", "0.333"],
      ["buy", "100", "0.333"],
      ["sell", "110", "0.333"],
    ],
  );
  assert.equal(g.orders[0]?.profitUsd, "3.26673");
  assert.equal(g.totalUsd, "99.9");
  assert.equal(g.spreadBps, "99.5025");
});
test("geometric, neutral midpoint skipped, no binary rounding", () => {
  const g = grid(
    { ...input, lower: "50", upper: "200", mode: "geometric" },
    instrument,
    { bid: "99", ask: "101" },
  );
  assert.deepEqual(
    g.orders.map((o) => o.price),
    ["50", "200"],
  );
  assert.equal(roundStep("0.299999999999999999", "0.05").toString(), "0.25");
  assert.equal(
    roundStep("0.300000000000000001", "0.05", true).toString(),
    "0.35",
  );
});
test("warn about spread, fees, tick collisions, minimums and range", () => {
  const g = grid(
    { ...input, lower: "110.01", upper: "110.03", budgetUsd: "0.1" },
    instrument,
    book,
  );
  for (const word of ["spread", "fee", "tick", "minimum", "outside"])
    assert.match(g.warnings.join(" "), new RegExp(word));
});
test("reject bad book, range and unsupported quote", () => {
  assert.throws(() => grid(input, instrument, { bid: "101", ask: "100" }));
  assert.throws(() => grid({ ...input, lower: "110" }, instrument, book));
  assert.throws(() => grid(input, { ...instrument, symbol: "BTC/EUR" }, book));
});
