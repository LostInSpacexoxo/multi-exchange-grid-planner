import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import nock from "nock";
import { plan, exchanges, type Exchange } from "../src/index.js";

nock.disableNetConnect();
afterEach(() => nock.cleanAll());
const depth = { bids: [["50000", "1"]], asks: [["50001", "1"]] };
const symbols = { symbol: "BTCUSDT", baseCoin: "BTC", quoteCoin: "USDT" };
const prices = { bids: [{ price: "50000" }], asks: [{ price: "50001" }] };
const spot: Record<Exchange, [object, object]> = {
  gateio: [
    [
      {
        id: "BTC_USDT",
        base: "BTC",
        quote: "USDT",
        trade_status: "tradable",
        precision: 1,
        amount_precision: 5,
      },
    ],
    depth,
  ],
  kucoin: [
    {
      code: "200000",
      data: [
        {
          symbol: "BTC-USDT",
          baseCurrency: "BTC",
          quoteCurrency: "USDT",
          priceIncrement: "0.1",
          baseIncrement: "0.00001",
          enableTrading: true,
        },
      ],
    },
    { code: "200000", data: depth },
  ],
  coinbase: [
    {
      products: [
        {
          product_type: "SPOT",
          product_id: "BTC-USD",
          base_currency_id: "BTC",
          quote_currency_id: "USD",
          price_increment: "0.1",
          base_increment: "0.00001",
        },
      ],
    },
    { pricebook: prices },
  ],
  kraken: [
    {
      error: [],
      result: {
        XXBTZUSD: {
          wsname: "XBT/USD",
          altname: "XBTUSD",
          status: "online",
          lot_decimals: 5,
          pair_decimals: 1,
        },
      },
    },
    { error: [], result: { XXBTZUSD: depth } },
  ],
  htx: [
    {
      status: "ok",
      data: [
        {
          symbol: "btcusdt",
          bc: "btc",
          qc: "usdt",
          pp: 1,
          ap: 5,
          state: "online",
        },
      ],
    },
    { status: "ok", tick: depth },
  ],
  binance: [
    {
      symbols: [
        {
          symbol: "BTCUSDT",
          status: "TRADING",
          baseAsset: "BTC",
          quoteAsset: "USDT",
          filters: [
            { filterType: "LOT_SIZE", stepSize: "0.00001" },
            { filterType: "PRICE_FILTER", tickSize: "0.1" },
          ],
        },
      ],
    },
    depth,
  ],
  bybit: [
    {
      retCode: 0,
      result: {
        list: [
          {
            ...symbols,
            status: "Trading",
            priceFilter: { tickSize: "0.1" },
            lotSizeFilter: { basePrecision: "0.00001" },
          },
        ],
      },
    },
    { retCode: 0, result: { b: depth.bids, a: depth.asks } },
  ],
  okx: [
    {
      code: "0",
      msg: "",
      data: [
        { state: "live", instId: "BTC-USDT", tickSz: "0.1", lotSz: "0.00001" },
      ],
    },
    { code: "0", msg: "", data: [depth] },
  ],
  bitget: [
    {
      code: "00000",
      data: [
        {
          ...symbols,
          status: "online",
          pricePrecision: "1",
          quantityPrecision: "5",
        },
      ],
    },
    { code: "00000", data: depth },
  ],
  hyperliquid: [
    {
      tokens: [
        { name: "UBTC", index: 1, szDecimals: 5 },
        { name: "USDC", index: 0, szDecimals: 8 },
      ],
      universe: [{ name: "@1", tokens: [1, 0], index: 1 }],
    },
    { levels: [[{ px: "50000" }], [{ px: "50001" }]] },
  ],
};
const input = {
  lower: "49000",
  upper: "51000",
  levels: 3,
  budgetUsd: "150",
  mode: "arithmetic" as const,
};
for (const exchange of exchanges)
  test(exchange + " normalizes keyless spot metadata and BBO", async () => {
    const hyper = exchange === "hyperliquid";
    const symbol = hyper
      ? "UBTC/USDC"
      : ["coinbase", "kraken"].includes(exchange)
        ? "BTC/USD"
        : "BTC/USDT";
    const api = nock(/https?:\/\/.*/);
    if (hyper) {
      api
        .post("/info", { type: "spotMeta" })
        .twice()
        .reply(200, spot.hyperliquid[0]);
      api
        .post("/info", { type: "allPerpMetas" })
        .reply(200, [{ universe: [] }]);
      api.post("/info", { type: "perpDexs" }).reply(200, [null]);
      api
        .post("/info", { type: "l2Book", coin: "@1" })
        .reply(200, spot.hyperliquid[1]);
    } else
      for (const response of spot[exchange]) api.get(/.*/).reply(200, response);
    const g = await plan(exchange, symbol, input);
    assert.equal(g.mid, "50000.5");
    assert.equal(g.instrument.lot, "0.00001");
    assert.equal(g.instrument.tick, hyper ? "0.001" : "0.1");
    assert.equal(g.totalUsd, "150");
    assert.ok(api.isDone());
  });
test("linear perpetual conversion from contracts to base lots and back", async () => {
  const api = nock(/https?:\/\/.*/);
  api
    .get(/.*/)
    .reply(200, {
      code: "0",
      msg: "",
      data: [
        {
          state: "live",
          instId: "BTC-USDT-SWAP",
          tickSz: "0.1",
          ctType: "linear",
          ctValCcy: "BTC",
          ctVal: "0.01",
          lotSz: "0.01",
          minSz: "0.02",
        },
      ],
    });
  api.get(/.*/).reply(200, { code: "0", msg: "", data: [depth] });
  const g = await plan("okx", "BTC/USDT", input, "perp");
  assert.equal(g.instrument.lot, "0.0001");
  assert.equal(g.instrument.minSize, "0.0002");
  assert.equal(g.orders[0]?.size, "0.001");
  const { quantity } = await import("../src/venues/common.js");
  assert.equal(quantity(g.instrument, g.orders[0]!), "0.1");
});
