import { D, check, type Book, type Instrument, type Order } from "../grid.js";

export interface Auth {
  apiKey: string;
  apiSecret: string;
  apiPass?: string;
  account?: string;
}
export interface Receipt {
  orderId: string;
  clientOrderId?: string;
}
export interface Target {
  id: string;
  asset?: number;
}
export interface Client {
  markets(): Promise<Instrument[]>;
  book(id: string): Promise<Book>;
  clientId(): string;
  place(m: Instrument, o: Order, clientId: string): Promise<Receipt>;
  cancel(m: Target, orderId: string): Promise<void>;
}

export function exact(value: string) {
  const n = Number(value);
  check(
    Number.isFinite(n) && new D(value).eq(n),
    "SDK cannot represent this decimal",
  );
  return n;
}
export function numericId(id: string) {
  check(
    Number.isSafeInteger(Number(id)) &&
      String(Number(id)) === id &&
      Number(id) > 0,
  );
  return Number(id);
}
export function receipt(id: unknown, clientOrderId?: string): Receipt {
  check(
    (typeof id === "string" && id.length > 0) ||
      (typeof id === "number" && Number.isSafeInteger(id) && id > 0),
    "Missing or unsafe order ID",
  );
  return { orderId: String(id), clientOrderId: clientOrderId || undefined };
}
type Scalar = string | number | undefined;
export function dec(value: Scalar) {
  check(value != null);
  return new D(value).toString();
}
export function unit(places: Scalar) {
  check(
    places != null &&
      Number.isInteger(Number(places)) &&
      Math.abs(Number(places)) <= 18,
  );
  return new D(10).pow(-Number(places)).toString();
}
export function rules(
  id: string,
  symbol: string,
  tick: Scalar,
  lot: Scalar,
  minSize: Scalar = lot,
  minNotional: Scalar = 0,
  contract?: Scalar,
): Instrument {
  const multiplier = dec(contract ?? 1);
  return {
    id,
    symbol: symbol.toUpperCase().replace(/^XBT\//, "BTC/"),
    tick: dec(tick),
    lot: new D(dec(lot)).mul(multiplier).toString(),
    minSize: new D(dec(minSize ?? lot)).mul(multiplier).toString(),
    minNotional: dec(minNotional ?? 0),
    contract: contract == null ? undefined : multiplier,
  };
}
export function quantity(m: Instrument, o: Order) {
  return new D(o.size).div(m.contract ?? 1).toString();
}
export function top(bid: Scalar, ask: Scalar) {
  return { bid: dec(bid), ask: dec(ask) };
}
export function depth(b: { bids: Scalar[][]; asks: Scalar[][] }) {
  return top(b.bids[0]?.[0], b.asks[0]?.[0]);
}
