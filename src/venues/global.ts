import { randomBytes } from "node:crypto";
import { MainClient, USDMClient } from "binance";
import { RestClientV5 } from "bybit-api";
import { RestClient } from "okx-api";
import { RestClientV2 } from "bitget-api";
import { check, D, type Instrument } from "../grid.js";
import {
  type Auth,
  type Client,
  depth,
  exact,
  quantity,
  receipt,
  rules,
  top,
  unit,
} from "./common.js";

export function binance(perp: boolean, auth?: Auth): Client {
  const opts = auth && { api_key: auth.apiKey, api_secret: auth.apiSecret };
  const c = perp ? new USDMClient(opts) : new MainClient(opts);
  return {
    async markets() {
      const { symbols } = await c.getExchangeInfo();
      return symbols.flatMap((x) => {
        if (
          x.status !== "TRADING" ||
          ("contractType" in x && x.contractType !== "PERPETUAL")
        )
          return [];
        const tick = x.filters.find((f) => f.filterType === "PRICE_FILTER");
        const lot = x.filters.find((f) => f.filterType === "LOT_SIZE");
        const min = x.filters.find(
          (f) => f.filterType === "NOTIONAL" || f.filterType === "MIN_NOTIONAL",
        );
        if (!tick || !("tickSize" in tick) || !lot || !("stepSize" in lot))
          return [];
        return [
          rules(
            x.symbol,
            x.baseAsset + "/" + x.quoteAsset,
            tick.tickSize,
            lot.stepSize,
            lot.minQty,
            min &&
              ("minNotional" in min
                ? min.minNotional
                : "notional" in min
                  ? min.notional
                  : 0),
          ),
        ];
      });
    },
    async book(symbol) {
      return depth(await c.getOrderBook({ symbol, limit: 5 }));
    },
    clientId: () => c.generateNewOrderId(),
    async place(m, o, newClientOrderId) {
      const common = {
        symbol: m.id,
        type: "LIMIT",
        side: o.side === "buy" ? "BUY" : "SELL",
        timeInForce: "GTC",
        newClientOrderId,
      } as const;
      const r =
        c instanceof USDMClient
          ? await c.submitNewOrder({
              ...common,
              quantity: exact(o.size),
              price: exact(o.price),
            })
          : await c.submitNewOrder({
              ...common,
              quantity: o.size,
              price: o.price,
            });
      return receipt(r.orderId, r.clientOrderId || newClientOrderId);
    },
    async cancel(m, orderId) {
      check(
        String((await c.cancelOrder({ symbol: m.id, orderId })).orderId) ===
          orderId,
      );
    },
  };
}
export function bybit(perp: boolean, auth?: Auth): Client {
  const c = new RestClientV5(
    auth && { key: auth.apiKey, secret: auth.apiSecret },
  );
  const category = perp ? "linear" : "spot";
  return {
    async markets() {
      const out: Instrument[] = [];
      let cursor: string | undefined;
      do {
        const r = await c.getInstrumentsInfo({ category, cursor });
        check(r.retCode === 0);
        for (const x of r.result.list) {
          if (
            x.status !== "Trading" ||
            ("contractType" in x && x.contractType !== "LinearPerpetual")
          )
            continue;
          const lot = x.lotSizeFilter;
          out.push(
            rules(
              x.symbol,
              x.baseCoin + "/" + x.quoteCoin,
              x.priceFilter.tickSize,
              "qtyStep" in lot ? lot.qtyStep : lot.basePrecision,
              lot.minOrderQty,
              "minOrderAmt" in lot ? lot.minOrderAmt : lot.minNotionalValue,
            ),
          );
        }
        cursor = perp ? r.result.nextPageCursor : undefined;
      } while (cursor);
      return out;
    },
    async book(symbol) {
      const { result: b } = await c.getOrderbook({
        category,
        symbol,
        limit: 1,
      });
      return top(b.b[0]?.[0], b.a[0]?.[0]);
    },
    clientId: () => randomBytes(16).toString("hex"),
    async place(m, o, orderLinkId) {
      const r = await c.submitOrder({
        orderLinkId,
        category,
        symbol: m.id,
        side: o.side === "buy" ? "Buy" : "Sell",
        orderType: "Limit",
        qty: o.size,
        price: o.price,
      });
      check(r.retCode === 0);
      return receipt(r.result.orderId, r.result.orderLinkId || orderLinkId);
    },
    async cancel(m, orderId) {
      const r = await c.cancelOrder({ category, symbol: m.id, orderId });
      check(r.retCode === 0 && r.result.orderId === orderId);
    },
  };
}
export function okx(perp: boolean, auth?: Auth): Client {
  const c = new RestClient(auth);
  return {
    async markets() {
      const list = await c.getInstruments({ instType: perp ? "SWAP" : "SPOT" });
      return list
        .filter(
          (x) =>
            x.state === "live" &&
            (!perp ||
              (x.ctType === "linear" && x.ctValCcy === x.instId.split("-")[0])),
        )
        .map((x) =>
          rules(
            x.instId,
            x.instId.replace(/-SWAP$/, "").replace("-", "/"),
            x.tickSz,
            x.lotSz,
            x.minSz,
            0,
            perp ? x.ctVal : undefined,
          ),
        );
    },
    async book(instId) {
      const [b] = await c.getOrderBook({ instId, sz: "1" });
      check(b);
      return depth(b);
    },
    clientId: () => randomBytes(16).toString("hex"),
    async place(m, o, clOrdId) {
      const [r] = await c.submitOrder({
        clOrdId,
        instId: m.id,
        tdMode: perp ? "cross" : "cash",
        side: o.side,
        ordType: "limit",
        sz: quantity(m, o),
        px: o.price,
      });
      check(r?.sCode === "0");
      return receipt(r.ordId, r.clOrdId || clOrdId);
    },
    async cancel(m, ordId) {
      const [r] = await c.cancelOrder({ instId: m.id, ordId });
      check(r?.sCode === "0" && r.ordId === ordId);
    },
  };
}
export function bitget(perp: boolean, auth?: Auth): Client {
  const c = new RestClientV2(auth);
  const productType = "USDT-FUTURES";
  return {
    async markets() {
      if (perp)
        return (await c.getFuturesContractConfig({ productType })).data
          .filter(
            (x) => x.symbolStatus === "normal" && x.symbolType === "perpetual",
          )
          .map((x) =>
            rules(
              x.symbol,
              x.baseCoin + "/" + x.quoteCoin,
              new D(unit(x.pricePlace)).mul(x.priceEndStep).toString(),
              x.sizeMultiplier,
              x.minTradeNum,
              x.minTradeUSDT,
            ),
          );
      return (await c.getSpotSymbolInfo()).data
        .filter((x) => x.status === "online")
        .map((x) =>
          rules(
            x.symbol,
            x.baseCoin + "/" + x.quoteCoin,
            unit(x.pricePrecision),
            unit(x.quantityPrecision),
            x.minTradeAmount,
            x.minTradeUSDT,
          ),
        );
    },
    async book(symbol) {
      return depth(
        perp
          ? (await c.getFuturesMergeDepth({ symbol, productType, limit: "5" }))
              .data
          : (await c.getSpotOrderBookDepth({ symbol, limit: "5" })).data,
      );
    },
    clientId: () => randomBytes(16).toString("hex"),
    async place(m, o, clientOid) {
      const common = {
        symbol: m.id,
        orderType: "limit",
        side: o.side,
        size: o.size,
        price: o.price,
        clientOid,
        force: "gtc",
      } as const;
      const r = perp
        ? await c.futuresSubmitOrder({
            ...common,
            productType,
            marginCoin: "USDT",
            marginMode: "crossed",
          })
        : await c.spotSubmitOrder(common);
      check(r.code === "00000");
      return receipt(r.data.orderId, r.data.clientOid || clientOid);
    },
    async cancel(m, orderId) {
      const r = perp
        ? await c.futuresCancelOrder({ productType, symbol: m.id, orderId })
        : await c.spotCancelOrder({ symbol: m.id, orderId });
      check(r.code === "00000" && r.data.orderId === orderId);
    },
  };
}
