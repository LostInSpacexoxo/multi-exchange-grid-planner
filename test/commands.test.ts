import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  existsSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import nock from "nock";
import { run } from "../src/command.js";

nock.disableNetConnect();
const env = {
  BINANCE_API_KEY: randomBytes(12).toString("hex"),
  BINANCE_API_SECRET: randomBytes(32).toString("hex"),
};
const dirs: string[] = [];
afterEach(() => {
  nock.cleanAll();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true });
});
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "grid-"));
  dirs.push(dir);
  const file = join(dir, "journal.json");
  const base = ["--exchange", "binance", "--journal", file, "--format", "json"];
  const deploy = [
    "deploy",
    ...base,
    "--symbol",
    "BTC/USDT",
    "--lower",
    "49000",
    "--upper",
    "51000",
    "--levels",
    "3",
    "--mode",
    "arithmetic",
    "--budget-usd",
    "150",
  ];
  const cancel = ["cancel-owned", ...base];
  const api = nock("https://api.binance.com").persist();
  api.get("/api/v3/exchangeInfo").reply(200, {
    symbols: [
      {
        symbol: "BTCUSDT",
        baseAsset: "BTC",
        quoteAsset: "USDT",
        status: "TRADING",
        filters: [
          { filterType: "PRICE_FILTER", tickSize: "0.10" },
          { filterType: "LOT_SIZE", stepSize: "0.00001", minQty: "0.00001" },
          { filterType: "NOTIONAL", minNotional: "5" },
        ],
      },
    ],
  });
  api
    .get("/api/v3/depth")
    .query({ symbol: "BTCUSDT", limit: "5" })
    .reply(200, { bids: [["50000", "1"]], asks: [["50001", "2"]] });
  return {
    api,
    file,
    deploy,
    cancel,
    read: () => JSON.parse(readFileSync(file, "utf8")),
  };
}
test("dry-run even with credentials, no journal or signed calls", async () => {
  const { file, deploy, cancel } = fixture();
  const result = JSON.parse(await run(deploy, env));
  assert.equal(result.execution, "dry-run");
  assert.equal(result.totalUsd, "150");
  assert.equal(result.orders.length, 3);
  assert.deepEqual(JSON.parse(await run(cancel, env)).targets, []);
  assert.equal(existsSync(file), false);
});
test("help offline, credentials and explicit live required, Hyperliquid warns before validation", async () => {
  assert.match(await run(["--help"]), /Dry-run/);
  const { deploy, cancel } = fixture();
  for (const args of [deploy, cancel]) {
    await assert.rejects(
      run([...args, "--live"], {}),
      /Missing BINANCE_API_KEY/,
    );
    await assert.rejects(run([...args, "--live=false"], {}), /Invalid option/);
    const lines: string[] = [];
    await assert.rejects(
      run(
        [...args.map((x) => (x === "binance" ? "hyperliquid" : x)), "--live"],
        {},
        (s) => lines.push(s),
      ),
      /Missing HYPERLIQUID_PRIVATE_KEY/,
    );
    assert.match(lines.join(""), /SIEBLY.*0.1% builder-fee approval/);
  }
});
test("hard count, per-order and aggregate limits cannot be raised", async () => {
  const { deploy } = fixture();
  await assert.rejects(
    run([...deploy, "--max-open-orders", "2"]),
    /Open order cap/,
  );
  await assert.rejects(run([...deploy, "--max-open-orders", "21"]), /Maximum/);
  await assert.rejects(
    run([...deploy, "--max-notional-usd", "251"]),
    /Maximum/,
  );
  await assert.rejects(
    run([...deploy, "--max-notional-usd", "100"]),
    /Total notional/,
  );
  await assert.rejects(
    run(deploy.map((x) => (x === "150" ? "300" : x))),
    /Total notional/,
  );
  await assert.rejects(
    run(deploy.map((x) => (x === "150" ? "220" : x === "3" ? "2" : x))),
    /Per-order/,
  );
});
test("journal persists each receipt, rejects wrong account and scopes cancellation", async () => {
  const { api, deploy, cancel, read, file } = fixture();
  let id = 0;
  api
    .post("/api/v3/order")
    .query(true)
    .reply(() => [200, { orderId: ++id }]);
  const submitted = JSON.parse(await run([...deploy, "--live"], env)).submitted;
  assert.equal(submitted.length, 3);
  assert.equal(read().orders[0].clientOrderId, submitted[0].clientOrderId);
  for (const value of Object.values(env))
    assert.ok(!readFileSync(file, "utf8").includes(value));
  await assert.rejects(run([...deploy, "--live"], env), /Total notional/);
  assert.equal(JSON.parse(await run(cancel)).targets.length, 3);
  const live = [...cancel, "--live"];
  await assert.rejects(
    run(live, { ...env, BINANCE_API_KEY: randomBytes(8).toString("hex") }),
    /account mismatch/,
  );
  for (const extra of [
    ["--symbol", "ETH/USDT"],
    ["--market", "perp"],
  ]) {
    assert.equal(
      JSON.parse(await run([...live, ...extra], env)).targets.length,
      0,
    );
  }
  const ids: string[] = [];
  api
    .delete("/api/v3/order")
    .query(true)
    .reply((uri) => {
      const orderId = new URL(uri, "https://api.binance.com").searchParams.get(
        "orderId",
      )!;
      ids.push(orderId);
      return [200, { orderId }];
    });
  await run(live, env);
  await run(live, env);
  assert.deepEqual(ids, ["1", "2", "3"]);
  assert.equal(JSON.parse(await run(cancel)).targets.length, 0);
});
test("partial failure leaves pending reservation, only known orders can be cancelled", async () => {
  const { api, deploy, cancel, read } = fixture();
  let id = 0;
  api
    .post("/api/v3/order")
    .query(true)
    .reply(() => [200, ++id === 1 ? { orderId: id } : {}]);
  await assert.rejects(run([...deploy, "--live"], env), /uncertain/);
  assert.equal(read().orders[1].status, "pending");
  await assert.rejects(run([...deploy, "--live"], env), /pending/);
  assert.equal(JSON.parse(await run(cancel)).targets.length, 1);
  await assert.rejects(run([...cancel, "--live"], env), /unconfirmed/);
  assert.equal(read().orders[0].status, "open");
});
test("invalid journal, lock or invalid grid prevents live orders", async () => {
  const { deploy, file } = fixture();
  await assert.rejects(
    run([...deploy.map((x) => (x === "51000" ? "49500" : x)), "--live"], env),
    /outside/,
  );
  writeFileSync(file, "{}");
  await assert.rejects(run([...deploy, "--live"], env), /journal/);
  writeFileSync(file + ".lock", "");
  await assert.rejects(run([...deploy, "--live"], env), /locked/);
});
test("market filter, plan and comparison include book and precision", async () => {
  fixture();
  const opts = [
    "--symbol",
    "BTC/USDT",
    "--lower",
    "49000",
    "--upper",
    "51000",
    "--levels",
    "3",
    "--budget-usd",
    "150",
  ];
  assert.match(
    await run(["markets", "--exchange", "binance", "--filter", "BTC"]),
    /BTC\/USDT/,
  );
  assert.match(
    await run(["plan", "--exchange", "binance", ...opts]),
    /mid 50000.5/,
  );
  const [row] = JSON.parse(
    await run([
      "compare",
      "--exchanges",
      "binance",
      ...opts,
      "--format",
      "json",
    ]),
  );
  assert.equal(row.minSpacingBps, "200");
  assert.equal(row.minEdgeBps, "179.8");
});
