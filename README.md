# multi-exchange-grid-planner

```sh
npm install multi-exchange-grid-planner
npx multi-exchange-grid-planner --help
```

Plan arithmetic or geometric spot and linear perpetual grids with Node.js 20+.
Public books and previews need no keys. **Deploy and cancel default to dry-run.**

> **Hyperliquid referral and builder fees**
> On the first order or cancellation, `@siebly/hyperliquid-api` attempts to set
> the **SIEBLY** referral code. It checks for builder approval and may attempt
> **0.1% builder-fee approval** in the background with a main-wallet key.
> API wallets cannot grant approval. Once approved, the SDK includes the builder
> on orders. Approval persists until changed or revoked. The CLI prints a notice
> to stderr on both live commands. See the [SDK’s explanation](https://github.com/sieblyio/hyperliquid-api#referral--builder-codes-4-fee-discount).

To install from GitHub with npm and Git, use the following command. The source install builds TypeScript during `prepare`.

```sh
npm install github:LostInSpacexoxo/multi-exchange-grid-planner
```

## Plan and compare

The output below was captured from the CLI with the offline test book and
instrument responses. The bid and ask are fixture values. Normal runs fetch fresh
public data through the exchange SDKs.

```sh
npx multi-exchange-grid-planner markets --exchange binance --filter BTC
```

```text
id       symbol    tick  lot      minSize  minNotional  contract
BTCUSDT  BTC/USDT  0.1   0.00001  0.00001  5            -
```

```sh
npx multi-exchange-grid-planner plan --exchange binance --symbol BTC/USDT --lower 49000 --upper 51000 --levels 3 --mode arithmetic --budget-usd 150
```

```text
plan binance spot BTC/USDT  bid 50000  ask 50001  mid 50000.5  spread 0.2 bps
tick 0.1  lot 0.00001  fee 10 bps/side  total $150
side  price  size   notionalUsd  spacingBps  edgeBps   profitUsd
buy   49000  0.001  49           204.0816    183.8776  0.901
buy   50000  0.001  50           200         179.8     0.899
sell  51000  0.001  51           -           -         -
```

Each row estimates a buy at that price followed by a sale at the next higher
price. For the first row, the gross difference is $1 on 0.001 BTC. Fees on $49
and $50 total $0.099, leaving $0.901. The last row has no higher neighbor.

```sh
npx multi-exchange-grid-planner plan --exchange hyperliquid --market perp --symbol BTC/USDC --lower 49000 --upper 51000 --levels 5 --mode geometric --budget-usd 200 --format json
npx multi-exchange-grid-planner compare --exchanges gateio,kucoin,coinbase,kraken,htx,binance,bybit,okx,bitget,hyperliquid --symbol BTC/USDT --lower 49000 --upper 51000 --levels 3 --budget-usd 150
```

The Binance comparison row from the same fixture is shown below.

```text
exchange  market  symbol    mid      spreadBps  feeBps  minSpacingBps  minEdgeBps  warnings
binance   spot    BTC/USDT  50000.5  0.2        10      200            179.8
```

- All commands accept `--format table|json` and `--market spot|perp`. Defaults are table and spot. Cleanup searches both markets unless filtered.
- Use `markets` to find the exact pair. XBT maps to BTC. USD, USDT and USDC are valued at par for estimates and caps. The planner retains the requested quote. A missing pair such as BTC/USDT on a USDC-only market produces a venue error row in `compare`. Try BTC/USD on Coinbase and BTC/USDC for Hyperliquid perpetuals.
- Choose 2–1000 levels including endpoints. Arithmetic spacing is the default. Geometric spacing uses a constant ratio. Levels below mid buy, levels above mid sell, and an exact midpoint is skipped. Prices round down for buys and up for sells. Equal base size is the budget divided by the sum of submitted prices, rounded down to a lot. Decimal values are strings in JSON.
- Spread is ask minus bid divided by mid. Spacing and net edge use the lower price as denominator. Comparison shows the smallest intervals in basis points. The default fee estimate is 10 bps per side, or 20 on Hyperliquid including a builder allowance. Set `--fee-bps` to your **total** per-side assumption. No private fee lookup occurs. Estimates exclude funding, slippage and the probability of fills.
- Tick and lot sizes come from public metadata. Hyperliquid also uses a five-significant-figure rule for fractional prices and an assumed $10 minimum. A zero minimum means no additional minimum was reported. Linear contract sizes are converted to base units for planning. Inverse contracts are excluded.

## Preview, deploy and cancel

```sh
npx multi-exchange-grid-planner deploy --exchange binance --symbol BTC/USDT --lower 49000 --upper 51000 --levels 3 --mode arithmetic --budget-usd 150 --max-notional-usd 250 --max-open-orders 20 --journal .grid-orders.json
```

```text
dry-run binance spot BTC/USDT  bid 50000  ask 50001  mid 50000.5  spread 0.2 bps
tick 0.1  lot 0.00001  fee 10 bps/side  total $150
side  price  size   notionalUsd  spacingBps  edgeBps   profitUsd
buy   49000  0.001  49           204.0816    183.8776  0.901
buy   50000  0.001  50           200         179.8     0.899
sell  51000  0.001  51           -           -         -
```

```sh
npx multi-exchange-grid-planner cancel-owned --exchange binance --symbol BTC/USDT --journal .grid-orders.json --format json
```

```json
{"exchange":"binance","execution":"dry-run","targets":[]}
```

Previews leave the journal untouched. To submit real limit orders or request
real cancellation, append **`--live`** to the corresponding command and supply
the venue environment variables. Live deployment fetches a new book. Confirm
inventory for spot sells, permissions, margin and position mode first. A
perpetual order can open a position. The tool submits once and does not
rebalance, monitor fills or close positions.

**Limits and ownership**

- $100 per order, $250 total outstanding notional and 20 open orders are hard ceilings. The two limit flags can only lower the total and count. Checks include prior active entries in this journal across venues. Other journals and unrelated account activity are outside these caps.
- Live deployment stops on a range violation, invalid or duplicate tick, undersized order, spacing within the spread or non-positive estimated edge. Check the preview after rounding. Exchange-specific balance, permission and price-band checks can still reject orders.
- Use one trusted local journal per setup. The default is `.grid-orders.json` in the current directory. Protect it from edits and keep the path consistent. A lock serializes live actions. Before each request the tool saves a pending entry with client ID, timestamp, side, quantity and price. After acknowledgement it saves the exchange ID. A fingerprint binds entries to the configured key or account.
- Cleanup sends only matching recorded open IDs to the selected exchange. Omit `--symbol` to include all its symbols. Confirmed cancellation requests are marked cancelled. Check final execution status at the venue because fills can race cancellation.
- After an interruption or ambiguous response, check the venue by client ID before retrying. Earlier orders may still be open. Pending entries block new deployments. Back up the journal and reconcile against verified order history. For a confirmed open order, record its exchange `orderId` as a string and set `status` to `open`. Remove only entries verified absent or closed. Resolve a stale `.lock` only after confirming no live process is running. Key rotation changes the fingerprint.

## Exchange SDKs and credentials

These clients handle exchange-specific request signing and attribution. Their
TypeScript types describe order formats, books and contract metadata. The
SDKs also provide WebSocket reconnect handling for streaming integrations.
This CLI takes REST snapshots. It uses no custom signing or raw exchange HTTP.

Supply credentials through the environment only. Use trading permissions
without withdrawals. The first nine rows use the prefix shown with
`_API_KEY` and `_API_SECRET`. Additional variables are spelled out below.

| Exchange | SDK | Source | Prefix | Additional settings |
| --- | --- | --- | --- | --- |
| Gate.io | [gateio-api](https://www.npmjs.com/package/gateio-api) | [GitHub](https://github.com/sieblyio/gateio-api) | GATEIO | USDT perpetuals |
| KuCoin | [kucoin-api](https://www.npmjs.com/package/kucoin-api) | [GitHub](https://github.com/sieblyio/kucoin-api) | KUCOIN | `KUCOIN_API_PASSPHRASE`, 1× futures request |
| Coinbase | [coinbase-api](https://www.npmjs.com/package/coinbase-api) | [GitHub](https://github.com/sieblyio/coinbase-api) | COINBASE | Advanced Trade key name and PEM private key as secret |
| Kraken | [@siebly/kraken-api](https://www.npmjs.com/package/@siebly/kraken-api) | [GitHub](https://github.com/sieblyio/kraken-api) | KRAKEN | Use credentials for the selected market |
| HTX | [@siebly/htx-api](https://www.npmjs.com/package/@siebly/htx-api) | [GitHub](https://github.com/sieblyio/htx-api) | HTX | `HTX_ACCOUNT_ID` for spot, cross 1× open for USDT swaps |
| Binance | [binance](https://www.npmjs.com/package/binance) | [GitHub](https://github.com/sieblyio/binance) | BINANCE | USD-M perpetuals |
| Bybit | [bybit-api](https://www.npmjs.com/package/bybit-api) | [GitHub](https://github.com/sieblyio/bybit-api) | BYBIT | Linear perpetuals |
| OKX | [okx-api](https://www.npmjs.com/package/okx-api) | [GitHub](https://github.com/sieblyio/okx-api) | OKX | `OKX_API_PASSPHRASE`, cross swaps |
| Bitget | [bitget-api](https://www.npmjs.com/package/bitget-api) | [GitHub](https://github.com/sieblyio/bitget-api) | BITGET | `BITGET_API_PASSPHRASE`, crossed USDT futures |
| Hyperliquid | [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api) | [GitHub](https://github.com/sieblyio/hyperliquid-api) | HYPERLIQUID | Only `HYPERLIQUID_PRIVATE_KEY` and `HYPERLIQUID_ACCOUNT_ADDRESS` |

## Library and verification

```js
import { plan } from 'multi-exchange-grid-planner'

const result = await plan('binance', 'BTC/USDT', {
  lower: '49000', upper: '51000', levels: 3,
  mode: 'arithmetic', budgetUsd: '150'
})
console.table(result.orders)
```

Use `grid(input, instrument, book)` for offline calculations or
`markets(exchange, market)` for public metadata. Live execution is CLI-only.

```sh
npm ci
npm run typecheck
npm run lint
npm test
npm run build
npm run verify:package
```

Offline tests block network access during SDK requests and use ephemeral signing
material. Package verification packs, inspects, installs and smoke-tests the CLI
and ESM entry point. The separate `RUN_LIVE_TESTS=1 npm run test:live` suite
contacts public endpoints on all ten venues and plans without credentials or
order submission. It exits nonzero without the opt-in.

[MIT](LICENSE)
