import { randomBytes, randomInt } from "node:crypto";
import { RestClient as Gate } from "gateio-api";
import { FuturesClient as KuFutures, SpotClient as KuSpot } from "kucoin-api";
import {
  FuturesClient as HtxFutures,
  SpotClient as HtxSpot,
} from "@siebly/htx-api";
import { check } from "../grid.js";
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

export function gateio(perp: boolean, auth?: Auth): Client {
  const c = new Gate(auth);
  const settle = "usdt";
  if (perp)
    return {
      async markets() {
        return (await c.getFuturesContracts({ settle }))
          .filter(
            (x) =>
              x.type === "direct" &&
              !x.in_delisting &&
              x.name &&
              x.quanto_multiplier &&
              x.order_price_round,
          )
          .map((x) =>
            rules(
              x.name!,
              x.name!.replace("_", "/"),
              x.order_price_round,
              1,
              x.order_size_min,
              0,
              x.quanto_multiplier,
            ),
          );
      },
      async book(contract) {
        const b = await c.getFuturesOrderBook({ settle, contract, limit: 5 });
        return top(b.bids[0]?.p, b.asks[0]?.p);
      },
      clientId: () => "t-" + randomBytes(12).toString("hex"),
      async place(m, o, text) {
        const r = await c.submitFuturesOrder({
          text,
          settle,
          contract: m.id,
          price: o.price,
          size: exact(quantity(m, o)) * (o.side === "buy" ? 1 : -1),
          tif: "gtc",
        });
        return receipt(r.id, r.text || text);
      },
      async cancel(_, order_id) {
        check(
          String((await c.cancelFuturesOrder({ settle, order_id })).id) ===
            order_id,
        );
      },
    };
  return {
    async markets() {
      return (await c.getSpotCurrencyPairs())
        .filter((x) => x.trade_status === "tradable" && x.id)
        .map((x) =>
          rules(
            x.id!,
            x.base + "/" + x.quote,
            unit(x.precision),
            unit(x.amount_precision),
            x.min_base_amount,
            x.min_quote_amount,
          ),
        );
    },
    async book(currency_pair) {
      return depth(await c.getSpotOrderBook({ currency_pair, limit: 5 }));
    },
    clientId: () => "t-" + randomBytes(12).toString("hex"),
    async place(m, o, text) {
      const r = await c.submitSpotOrder({
        text,
        currency_pair: m.id,
        type: "limit",
        side: o.side,
        amount: o.size,
        price: o.price,
      });
      return receipt(r.id, r.text || text);
    },
    async cancel(m, order_id) {
      check(
        (await c.cancelSpotOrder({ currency_pair: m.id, order_id })).id ===
          order_id,
      );
    },
  };
}

export function kucoin(perp: boolean, auth?: Auth): Client {
  const opts = auth && { ...auth, apiPassphrase: auth.apiPass };
  if (perp) {
    const c = new KuFutures(opts);
    return {
      async markets() {
        return (await c.getSymbols()).data
          .filter(
            (x) =>
              x.status === "Open" &&
              !x.isInverse &&
              !x.expireDate &&
              x.multiplier > 0,
          )
          .map((x) =>
            rules(
              x.symbol,
              x.baseCurrency + "/" + x.quoteCurrency,
              x.tickSize,
              x.lotSize,
              x.lotSize,
              0,
              x.multiplier,
            ),
          );
      },
      async book(symbol) {
        return depth((await c.getPartOrderBookLevel2Depth20({ symbol })).data);
      },
      clientId: () => c.generateNewOrderID(),
      async place(m, o, clientOid) {
        const r = await c.submitOrder({
          symbol: m.id,
          type: "limit",
          side: o.side,
          price: o.price,
          size: exact(quantity(m, o)),
          leverage: 1,
          clientOid,
        });
        return receipt(r.data.orderId, clientOid);
      },
      async cancel(_, orderId) {
        check(
          (
            await c.cancelOrderById({ orderId })
          ).data.cancelledOrderIds.includes(orderId),
        );
      },
    };
  }
  const c = new KuSpot(opts);
  return {
    async markets() {
      return (await c.getSymbols()).data
        .filter((x) => x.enableTrading)
        .map((x) =>
          rules(
            x.symbol,
            x.baseCurrency + "/" + x.quoteCurrency,
            x.priceIncrement,
            x.baseIncrement,
            x.baseMinSize,
            x.minFunds,
          ),
        );
    },
    async book(symbol) {
      return depth((await c.getOrderBookLevel20({ symbol })).data);
    },
    clientId: () => c.generateNewOrderID(),
    async place(m, o, clientOid) {
      const r = await c.submitHFOrder({
        symbol: m.id,
        type: "limit",
        side: o.side,
        price: o.price,
        size: o.size,
        clientOid,
      });
      return receipt(r.data.orderId, clientOid);
    },
    async cancel(m, orderId) {
      check(
        (await c.cancelHFOrder({ symbol: m.id, orderId })).data.orderId ===
          orderId,
      );
    },
  };
}
export function htx(perp: boolean, auth?: Auth): Client {
  if (perp) {
    const c = new HtxFutures(auth);
    return {
      async markets() {
        return (await c.getLinearSwapContractInfo()).data
          .filter(
            (x) => x.contract_status === 1 && x.contract_code.endsWith("-USDT"),
          )
          .map((x) =>
            rules(
              x.contract_code,
              x.contract_code.replace("-", "/"),
              x.price_tick,
              1,
              1,
              0,
              x.contract_size,
            ),
          );
      },
      async book(contract_code) {
        return depth(
          (await c.getLinearSwapMarketDepth({ contract_code, type: "step0" }))
            .tick,
        );
      },
      clientId: () => String(randomInt(1, 1e14)),
      async place(m, o, clientId) {
        const r = await c.submitLinearSwapCrossOrder({
          client_order_id: Number(clientId),
          contract_code: m.id,
          direction: o.side,
          price: o.price,
          volume: exact(quantity(m, o)),
          offset: "open",
          lever_rate: 1,
          order_price_type: "limit",
        });
        return receipt(r.data.order_id_str ?? r.data.order_id, clientId);
      },
      async cancel(m, order_id) {
        check(
          (
            await c.cancelLinearSwapCrossOrder({
              contract_code: m.id,
              order_id,
            })
          ).data.successes === order_id,
        );
      },
    };
  }
  const c = new HtxSpot(auth);
  return {
    async markets() {
      return (await c.getMarketSymbolsSettings({ symbols: "NA" })).data
        .filter(
          (x) =>
            x.state === "online" &&
            x.bc &&
            x.qc &&
            x.pp != null &&
            x.ap != null,
        )
        .map((x) =>
          rules(
            x.symbol,
            x.bc + "/" + x.qc,
            unit(x.pp),
            unit(x.ap),
            x.lominoa,
            x.minov,
          ),
        );
    },
    async book(symbol) {
      return depth((await c.getMarketDepth({ symbol, type: "step0" })).tick);
    },
    clientId: () => c.generateNewOrderID(),
    async place(m, o, clientId) {
      check(auth?.account);
      const r = await c.submitOrder({
        "account-id": auth.account,
        symbol: m.id,
        type: o.side === "buy" ? "buy-limit" : "sell-limit",
        price: o.price,
        amount: o.size,
        "client-order-id": clientId,
      });
      return receipt(r.data, clientId);
    },
    async cancel(m, orderId) {
      check(
        (await c.cancelOrderById({ symbol: m.id, orderId })).data === orderId,
      );
    },
  };
}
