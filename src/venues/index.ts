import { check, type Market } from "../grid.js";
import { gateio, htx, kucoin } from "./asia.js";
import { binance, bitget, bybit, okx } from "./global.js";
import { coinbase, hyperliquid, kraken } from "./us.js";
import type { Auth } from "./common.js";

const factories = {
  gateio,
  kucoin,
  coinbase,
  kraken,
  htx,
  binance,
  bybit,
  okx,
  bitget,
  hyperliquid,
};
export type Exchange = keyof typeof factories;
export const exchanges = Object.keys(factories) as Exchange[];
export function venue(name: Exchange, market: Market, auth?: Auth) {
  check(exchanges.includes(name), "Unknown exchange");
  check(market === "spot" || market === "perp", "Unknown market");
  return factories[name](market === "perp", auth);
}
export const notice =
  "Hyperliquid SDK may set referral code SIEBLY and attempt 0.1% builder-fee approval with a main wallet. Approved orders include the builder fee.";
export function credentials(
  name: Exchange,
  market: Market,
  env: NodeJS.ProcessEnv,
): Auth {
  check(
    !["KRAKEN", "BYBIT", "HTX", "GATE", "KUCOIN", "CB", "BITGET"].some(
      (prefix) => process.env[prefix + "TRACE"],
    ),
    "Disable SDK tracing before live use",
  );
  function read(key: string) {
    const variable = name.toUpperCase() + "_" + key;
    const value = env[variable];
    check(value?.trim(), "Missing " + variable);
    return value!;
  }
  if (name === "hyperliquid")
    return {
      apiKey: "",
      apiSecret: read("PRIVATE_KEY"),
      account: read("ACCOUNT_ADDRESS"),
    };
  return {
    apiKey: read("API_KEY"),
    apiSecret: read("API_SECRET").replaceAll("\\n", "\n"),
    apiPass: ["kucoin", "okx", "bitget"].includes(name)
      ? read("API_PASSPHRASE")
      : undefined,
    account:
      name === "htx" && market === "spot" ? read("ACCOUNT_ID") : undefined,
  };
}
