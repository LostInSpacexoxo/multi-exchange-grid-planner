import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import nock from "nock";
import { venue, exchanges, type Exchange } from "../src/venues/index.js";

nock.disableNetConnect();
afterEach(() => {
  nock.cleanAll();
});

const bodyByVenue: Record<Exchange, object> = {
  gateio: { id: "42" },
  kucoin: { code: "200000", data: { orderId: "42" } },
  coinbase: { success: true, success_response: { order_id: "42" } },
  kraken: { error: [], result: { txid: ["42"] } },
  htx: { status: "ok", data: "42" },
  binance: { orderId: 42 },
  bybit: { retCode: 0, result: { orderId: "42" } },
  okx: { code: "0", msg: "", data: [{ ordId: "42", sCode: "0" }] },
  bitget: { code: "00000", data: { orderId: "42" } },
  hyperliquid: {
    status: "ok",
    response: { type: "order", data: { statuses: [{ resting: { oid: 42 } }] } },
  },
};
const authHeader: Record<Exchange, string> = {
  gateio: "sign",
  kucoin: "kc-api-sign",
  coinbase: "authorization",
  kraken: "api-sign",
  htx: "",
  binance: "",
  bybit: "x-bapi-sign",
  okx: "ok-access-sign",
  bitget: "access-sign",
  hyperliquid: "",
};
const tag: Record<Exchange, RegExp> = {
  gateio: /x-gate-channel-id.*gateapinode/i,
  kucoin: /kc-api-partner.*NODESDK/i,
  coinbase: /client_order_id.*cbnode/,
  kraken: /broker.*AA56.N84G.TOOP.ELJQ/,
  htx: /client-order-id.*AA8568bd0c/,
  binance: /newClientOrderId.*x-C5MUFJUJ/,
  bybit: /x-referer.*bybitapinode/i,
  okx: /tag.*159881cb7207BCDE/,
  bitget: /x-channel-api-code.*hbnni/i,
  hyperliquid: /builder.*"f":100/,
};

for (const name of exchanges)
  test(name + " signs and attributes SDK orders", async () => {
    const apiSecret =
      name === "coinbase"
        ? generateKeyPairSync("ec", { namedCurve: "prime256v1" })
            .privateKey.export({ format: "pem", type: "sec1" })
            .toString()
        : name === "hyperliquid"
          ? "0x" + randomBytes(32).toString("hex")
          : randomBytes(32).toString("base64");
    const client = venue(name, name === "hyperliquid" ? "perp" : "spot", {
      apiKey: randomBytes(16).toString("hex"),
      apiSecret,
      apiPass: randomBytes(12).toString("hex"),
      account:
        name === "hyperliquid" ? "0x" + randomBytes(20).toString("hex") : "1",
    });
    let signed = false,
      attributed = false,
      referral = false;
    nock(/https?:\/\/.*/)
      .persist()
      .post(/.*/)
      .reply(function (uri, body) {
        const req =
          typeof body === "string"
            ? Object.fromEntries(new URLSearchParams(body))
            : JSON.parse(JSON.stringify(body));
        if (name === "hyperliquid") {
          if (req.type === "meta")
            return [200, { universe: [{ name: "BTC", szDecimals: 5 }] }];
          if (req.type === "spotMeta")
            return [200, { tokens: [], universe: [] }];
          if (req.type === "userRole") return [200, { role: "user" }];
          if (req.type === "maxBuilderFee") return [200, 100];
          if (req.action?.type === "setReferrer") {
            referral = req.action.code === "SIEBLY";
            return [200, { status: "ok", response: { type: "default" } }];
          }
        }
        const headers = this.req.headers;
        const wire =
          decodeURIComponent(uri) +
          " " +
          JSON.stringify(headers) +
          " " +
          JSON.stringify(req);
        signed = authHeader[name]
          ? Boolean(headers[authHeader[name]])
          : /signature/i.test(wire);
        attributed = tag[name].test(wire);
        return [200, bodyByVenue[name]];
      });
    const m = {
      id: name === "hyperliquid" ? "BTC" : "BTCUSDT",
      symbol: "BTC/USDT",
      asset: 0,
      tick: "0.1",
      lot: "0.00001",
      minSize: "0",
      minNotional: "0",
    };
    const result = await client.place(
      m,
      { side: "buy", price: "50000", size: "0.001", notionalUsd: "50" },
      client.clientId?.() ?? "",
    );
    assert.equal(result.orderId, "42");
    assert.ok(signed, "missing signature");
    assert.ok(attributed, "missing attribution");
    if (name === "hyperliquid") assert.ok(referral);
  });
