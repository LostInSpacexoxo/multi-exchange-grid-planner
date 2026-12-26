import { parseArgs } from "node:util";
import { check, D, PlannerError, validate, type Input } from "./grid.js";
import { exchanges, markets, plan, type Exchange } from "./index.js";
import { cancelOwned, deploy } from "./journal.js";
import { credentials, notice } from "./venues/index.js";

export const help = `multi-exchange-grid-planner 0.1.0

  markets --exchange EX [--filter BTC]
  plan --exchange EX GRID
  compare --exchanges EX,EX GRID
  deploy --exchange EX GRID [--max-notional-usd 250] [--max-open-orders 20] [--journal FILE] [--live]
  cancel-owned --exchange EX [--symbol BTC/USDT] [--journal FILE] [--live]

GRID  --symbol BTC/USDT --lower P --upper P --levels N --budget-usd USD
      [--mode arithmetic|geometric] [--fee-bps 10]
All commands accept --market spot|perp and --format table|json.
Default spot, arithmetic, table. Hyperliquid defaults to 20 bps per side including builder allowance. Cleanup includes both markets unless specified.
Exchanges: ${exchanges.join(", ")}
Dry-run by default. Live requires venue credentials. Hard maximum $100/order, $250 total, 20 open orders.
${notice}`;

const options = {
  exchange: { type: "string" },
  exchanges: { type: "string" },
  market: { type: "string" },
  symbol: { type: "string" },
  format: { type: "string" },
  filter: { type: "string" },
  lower: { type: "string" },
  upper: { type: "string" },
  levels: { type: "string" },
  mode: { type: "string" },
  "budget-usd": { type: "string" },
  "fee-bps": { type: "string" },
  "max-notional-usd": { type: "string" },
  "max-open-orders": { type: "string" },
  journal: { type: "string" },
  live: { type: "boolean" },
} as const;
function exchange(value?: string) {
  check(
    exchanges.includes(value as Exchange),
    "Expected one of " + exchanges.join(", "),
  );
  return value as Exchange;
}
function parse(args: string[]) {
  try {
    return parseArgs({ args, options, tokens: true });
  } catch {
    throw new PlannerError("Invalid option or missing value. See --help");
  }
}
function table(rows: object[]) {
  if (!rows.length) return "(none)";
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const cells = [
    keys,
    ...rows.map((row) => keys.map((k) => String(Reflect.get(row, k) ?? "-"))),
  ];
  const widths = keys.map((_, i) =>
    Math.max(...cells.map((row) => row[i]!.length)),
  );
  return cells
    .map((row) =>
      row
        .map((v, i) => v.padEnd(widths[i]!))
        .join("  ")
        .trimEnd(),
    )
    .join("\n");
}
export function message(e: unknown) {
  return e instanceof PlannerError
    ? e.message
    : "Operation failed. Check venue availability, configuration and journal permissions";
}
export async function run(
  args: string[],
  env = process.env,
  warn = (s: string) => console.error(s),
) {
  if (!args.length || args.includes("--help") || args.includes("-h"))
    return help;
  const [cmd, ...rest] = args;
  check(
    cmd &&
      ["markets", "compare", "plan", "deploy", "cancel-owned"].includes(cmd),
    "Unknown command. See --help",
  );
  const { values: v, tokens } = parse(rest);
  const allowed = [
    "market",
    "format",
    cmd === "compare" ? "exchanges" : "exchange",
  ];
  if (cmd === "markets") allowed.push("filter");
  else allowed.push("symbol");
  if (["compare", "plan", "deploy"].includes(cmd))
    allowed.push("lower", "upper", "levels", "mode", "budget-usd", "fee-bps");
  if (["deploy", "cancel-owned"].includes(cmd)) allowed.push("live", "journal");
  if (cmd === "deploy") allowed.push("max-notional-usd", "max-open-orders");
  for (const t of tokens) {
    check(
      t.kind === "option" && allowed.includes(t.name),
      "Unexpected or repeated option. See --help",
    );
    allowed.splice(allowed.indexOf(t.name), 1);
  }
  const market = v.market ?? "spot";
  check(market === "spot" || market === "perp", "Expected spot or perp");
  check(
    !v.format || v.format === "table" || v.format === "json",
    "Invalid format",
  );
  const json = v.format === "json";
  const names =
    cmd === "compare"
      ? (v.exchanges ?? "").split(",").map(exchange)
      : [exchange(v.exchange)];
  const name = names[0]!;
  const opts = {
    env,
    live: v.live === true,
    file: v.journal ?? ".grid-orders.json",
  };
  if (opts.live && name === "hyperliquid") warn(notice);
  const symbol = v.symbol?.toUpperCase();
  if (v.symbol !== undefined)
    check(
      symbol && /^[A-Z0-9_.-]+\/[A-Z0-9_.-]+$/.test(symbol),
      "Expected BASE/QUOTE",
    );
  if (cmd === "cancel-owned") {
    const res = await cancelOwned(
      name,
      symbol,
      v.market ? market : undefined,
      opts,
    );
    return json
      ? JSON.stringify(res)
      : res.execution +
          " " +
          name +
          " cancellation targets\n" +
          table(res.targets);
  }
  if (cmd === "markets") {
    const rows = (await markets(name, market)).filter((m) =>
      m.symbol.includes(v.filter?.toUpperCase() ?? ""),
    );
    return json ? JSON.stringify(rows) : table(rows);
  }
  check(symbol, "Missing --symbol");
  const mode = v.mode ?? "arithmetic";
  check(mode === "arithmetic" || mode === "geometric", "Invalid mode");
  const input: Input = {
    lower: v.lower ?? "",
    upper: v.upper ?? "",
    levels: Number(v.levels),
    mode,
    budgetUsd: v["budget-usd"] ?? "",
    feeBps: v["fee-bps"],
  };
  validate(input);
  if (cmd === "compare") {
    const rows = await Promise.all(
      names.map(async (exchange) => {
        try {
          const g = await plan(exchange, symbol, input, market);
          const intervals = g.orders.filter((o) => o.spacingBps !== undefined);
          return {
            exchange,
            market,
            symbol,
            mid: g.mid,
            spreadBps: g.spreadBps,
            feeBps: g.feeBps,
            minSpacingBps: intervals.length
              ? D.min(...intervals.map((o) => o.spacingBps!)).toString()
              : "-",
            minEdgeBps: intervals.length
              ? D.min(...intervals.map((o) => o.edgeBps!)).toString()
              : "-",
            warnings: g.warnings.join(", "),
          };
        } catch (e) {
          return { exchange, error: message(e) };
        }
      }),
    );
    return json ? JSON.stringify(rows) : table(rows);
  }
  if (opts.live) credentials(name, market, env);
  const g = await plan(name, symbol, input, market);
  const res =
    cmd === "deploy"
      ? await deploy(g, {
          ...opts,
          maxTotal: v["max-notional-usd"] ?? "250",
          maxOpen: Number(v["max-open-orders"] ?? 20),
        })
      : { ...g, execution: "plan", submitted: [] };
  if (json) return JSON.stringify(res);
  return [
    `${res.execution} ${name} ${market} ${symbol}  bid ${g.bid}  ask ${g.ask}  mid ${g.mid}  spread ${g.spreadBps} bps`,
    `tick ${g.instrument.tick}  lot ${g.instrument.lot}  fee ${g.feeBps} bps/side  total $${g.totalUsd}`,
    table(g.orders),
    ...(g.rounded ? ["Prices rounded to tick"] : []),
    ...g.warnings.map((w) => "Warning: " + w),
    ...(res.submitted.length ? [table(res.submitted)] : []),
  ].join("\n");
}
