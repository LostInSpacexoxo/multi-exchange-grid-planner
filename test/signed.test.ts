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
const cancelByVenue: Record<Exchange, object> = {
  ...bodyByVenue,
  coinbase: { results: [{ success: true, order_id: "42" }] },
  kraken: { error: [], result: { count: 1 } },
  hyperliquid: {
    status: "ok",
    response: { type: "cancel", data: { statuses: ["success"] } },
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

const perpOrders = {
  ...bodyByVenue,
  kraken: {
    result: "success",
    sendStatus: { status: "placed", order_id: "42" },
  },
  htx: { status: "ok", data: { order_id_str: "42" } },
};
const perpCancels = {
  ...cancelByVenue,
  kraken: { result: "success", cancelStatus: { status: "cancelled" } },
  htx: { status: "ok", data: { successes: "42" } },
  kucoin: { code: "200000", data: { cancelledOrderIds: ["42"] } },
};
const perpTags = {
  ...tag,
  htx: /channel_code.*AA8568bd0c/,
  binance: /newClientOrderId.*x-AmC1cKnh/,
  kucoin: /kc-api-partner.*NODESDKFUTURES/i,
};
for (const name of exchanges)
  for (const market of ["spot", "perp"] as const)
    test(
      name + " " + market + " signs, attributes and cancels an order",
      async () => {
        const perp = market === "perp";
        const header = perp && name === "kraken" ? "authent" : authHeader[name];
        const apiSecret =
          name === "coinbase"
            ? generateKeyPairSync("ec", { namedCurve: "prime256v1" })
                .privateKey.export({ format: "pem", type: "sec1" })
                .toString()
            : name === "hyperliquid"
              ? "0x" + randomBytes(32).toString("hex")
              : randomBytes(32).toString("base64");
        const client = venue(name, market, {
          apiKey: randomBytes(16).toString("hex"),
          apiSecret,
          apiPass: randomBytes(12).toString("hex"),
          account:
            name === "hyperliquid"
              ? "0x" + randomBytes(20).toString("hex")
              : "1",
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
            signed = header
              ? Boolean(headers[header])
              : /signature/i.test(wire);
            attributed =
              (perp ? perpTags : tag)[name].test(wire) &&
              wire.includes(clientId);
            return [200, (perp ? perpOrders : bodyByVenue)[name]];
          });
        const m = {
          id: name === "hyperliquid" ? "BTC" : "BTCUSDT",
          symbol: "BTC/USDT",
          asset: perp ? 0 : 10001,
          contract:
            perp && ["gateio", "kucoin", "htx", "okx"].includes(name)
              ? "0.001"
              : undefined,
          tick: "0.1",
          lot: "0.00001",
          minSize: "0",
          minNotional: "0",
        };
        const clientId = client.clientId();
        const result = await client.place(
          m,
          { side: "buy", price: "50000", size: "0.001", notionalUsd: "50" },
          clientId,
        );
        assert.equal(result.orderId, "42");
        assert.equal(result.clientOrderId, clientId);
        assert.ok(signed, "missing signature");
        assert.ok(attributed, "missing attribution");
        if (name === "hyperliquid") assert.ok(referral);
        nock.cleanAll();
        const api = nock(/https?:\/\/.*/);
        const route = ["gateio", "binance", "kucoin"].includes(name)
          ? api.delete(/.*/)
          : api.post(/.*/);
        let targeted = false;
        signed = false;
        route.reply(function (uri, body) {
          const wire = decodeURIComponent(uri) + " " + JSON.stringify(body);
          targeted = /(?:^|[^0-9])42(?:[^0-9]|$)/.test(wire);
          signed = header
            ? Boolean(this.req.headers[header])
            : /signature/i.test(wire);
          return [200, (perp ? perpCancels : cancelByVenue)[name]];
        });
        await client.cancel(m, result.orderId);
        assert.ok(signed && targeted, "expected signed single-ID cancellation");
      },
    );
