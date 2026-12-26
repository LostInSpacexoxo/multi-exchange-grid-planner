import { randomBytes } from "node:crypto";
import { CBAdvancedTradeClient } from "coinbase-api";
import { SpotClient, DerivativesClient } from "@siebly/kraken-api";
import { RestClient } from "@siebly/hyperliquid-api";
import { check } from "../grid.js";
import {
  type Auth,
  type Client,
  depth,
  exact,
  numericId,
  receipt,
  rules,
  top,
  unit,
} from "./common.js";

export function coinbase(perp: boolean, auth?: Auth): Client {
  const c = new CBAdvancedTradeClient(auth);
  return {
    async markets() {
      const { products } = await c.getPublicProducts(
        perp
          ? { product_type: "FUTURE", contract_expiry_type: "PERPETUAL" }
          : { product_type: "SPOT" },
      );
      return products
        .filter(
          (x) =>
            !x.is_disabled &&
            !x.trading_disabled &&
            !x.cancel_only &&
            (perp
              ? x.future_product_details?.contract_expiry_type === "PERPETUAL"
              : x.product_type === "SPOT"),
        )
        .map((x) =>
          rules(
            x.product_id,
            (perp
              ? x.future_product_details?.contract_root_unit ||
                x.base_display_symbol
              : x.base_currency_id) +
              "/" +
              x.quote_currency_id,
            x.price_increment || x.quote_increment,
            x.base_increment,
            x.base_min_size,
            x.quote_min_size,
          ),
        );
    },
    async book(product_id) {
      const { pricebook: b } = await c.getPublicProductBook({
        product_id,
        limit: 1,
      });
      return top(b.bids[0]?.price, b.asks[0]?.price);
    },
    clientId: () => c.generateNewOrderId(),
    async place(m, o, client_order_id) {
      const r = await c.submitOrder({
        product_id: m.id,
        client_order_id,
        side: o.side === "buy" ? "BUY" : "SELL",
        order_configuration: {
          limit_limit_gtc: {
            limit_price: o.price,
            base_size: o.size,
            post_only: false,
          },
        },
      });
      check(r.success);
      return receipt(
        r.success_response?.order_id,
        r.success_response?.client_order_id || client_order_id,
      );
    },
    async cancel(_, id) {
      const [r] = (await c.cancelOrders({ order_ids: [id] })).results;
      check(r?.success && r.order_id === id);
    },
  };
}

export function kraken(perp: boolean, auth?: Auth): Client {
  if (perp) {
    const c = new DerivativesClient(auth);
    return {
      async markets() {
        return (await c.getInstruments()).instruments
          .filter(
            (x) =>
              x.tradeable &&
              x.symbol.startsWith("PF_") &&
              x.tickSize &&
              x.contractValueTradePrecision != null,
          )
          .map((x) =>
            rules(
              x.symbol,
              x.pair ?? x.base + "/" + x.quote,
              x.tickSize,
              unit(x.contractValueTradePrecision),
            ),
          );
      },
      async book(symbol) {
        return depth((await c.getOrderbook({ symbol })).orderBook);
      },
      clientId: () => c.generateNewOrderID(),
      async place(m, o, clientId) {
        const { sendStatus: r } = await c.submitOrder({
          symbol: m.id,
          orderType: "lmt",
          cliOrdId: clientId,
          limitPrice: exact(o.price),
          size: exact(o.size),
          side: o.side,
        });
        check(["placed", "filled", "partiallyFilled"].includes(r.status));
        return receipt(r.order_id, r.cliOrdId || clientId);
      },
      async cancel(_, order_id) {
        check(
          (await c.cancelOrder({ order_id })).cancelStatus.status ===
            "cancelled",
        );
      },
    };
  }
  const c = new SpotClient(auth);
  return {
    async markets() {
      return Object.values((await c.getAssetPairs()).result)
        .filter((x) => x.wsname && x.status === "online")
        .map((x) =>
          rules(
            x.altname,
            x.wsname!,
            x.tick_size ?? unit(x.pair_decimals),
            unit(x.lot_decimals),
            x.ordermin,
            x.costmin,
          ),
        );
    },
    async book(pair) {
      const [b] = Object.values(
        (await c.getOrderBook({ pair, count: 1 })).result,
      );
      check(b);
      return depth(b);
    },
    clientId: () => c.generateNewOrderID(),
    async place(m, o, clientId) {
      const r = await c.submitOrder({
        pair: m.id,
        type: o.side,
        ordertype: "limit",
        cl_ord_id: clientId,
        price: o.price,
        volume: o.size,
      });
      return receipt(r.result.txid?.[0], clientId);
    },
    async cancel(_, txid) {
      check((await c.cancelOrder({ txid })).result.count === 1);
    },
  };
}

export function hyperliquid(perp: boolean, auth?: Auth): Client {
  const c = new RestClient(
    auth && { privateKey: auth.apiSecret, accountAddress: auth.account },
  );
  function market(id: string, symbol: string, places: number, asset: number) {
    return {
      ...rules(
        id,
        symbol,
        unit((perp ? 6 : 8) - places),
        unit(places),
        undefined,
        10,
      ),
      asset,
      significantDigits: 5,
    };
  }
  return {
    async markets() {
      if (perp)
        return (await c.getPerpMetadata()).universe.flatMap((x, i) =>
          x.isDelisted
            ? []
            : [market(x.name, x.name + "/USDC", x.szDecimals, i)],
        );
      const meta = await c.getSpotMetadata();
      const tokens = new Map(meta.tokens.map((t) => [t.index, t]));
      return meta.universe.map((pair) => {
        const base = tokens.get(pair.tokens[0]),
          quote = tokens.get(pair.tokens[1]);
        check(base && quote);
        return market(
          pair.name,
          base.name + "/" + quote.name,
          base.szDecimals,
          10000 + pair.index,
        );
      });
    },
    async book(coin) {
      const { levels } = await c.getOrderBook({ coin });
      return top(levels[0][0]?.px, levels[1][0]?.px);
    },
    clientId: () => "0x" + randomBytes(16).toString("hex"),
    async place(m, o, clientOrderId) {
      check(m.asset != null);
      const r = await c.submitLimitOrder({
        symbol: m.asset,
        price: o.price,
        size: o.size,
        side: o.side,
        clientOrderId,
      });
      check(r.status === "ok");
      const status = r.response.data.statuses[0];
      check(status && !("error" in status));
      return receipt(
        "resting" in status ? status.resting.oid : status.filled.oid,
        clientOrderId,
      );
    },
    async cancel(m, id) {
      check(m.asset != null);
      const r = await c.cancelOrders({
        cancels: [{ a: m.asset, o: numericId(id) }],
      });
      check(r.status === "ok" && r.response.data.statuses[0] === "success");
    },
  };
}
