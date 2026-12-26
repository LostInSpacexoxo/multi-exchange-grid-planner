import { createHash, randomUUID } from "node:crypto";
import {
  openSync,
  closeSync,
  readFileSync,
  writeFileSync,
  fsyncSync,
  renameSync,
  unlinkSync,
} from "node:fs";
import { z } from "zod";
import { check, D, PlannerError, positive, type Market } from "./grid.js";
import type { plan } from "./index.js";
import {
  exchanges,
  type Exchange,
  venue,
  credentials,
} from "./venues/index.js";
import type { Auth } from "./venues/common.js";

const identifier = z.string().regex(/^[A-Za-z0-9_@.-]{1,128}$/);
const entry = z
  .strictObject({
    exchange: z.enum(exchanges),
    market: z.enum(["spot", "perp"]),
    accountHash: z.string().regex(/^[a-f0-9]{64}$/),
    symbol: z.string().regex(/^[A-Z0-9_.-]+\/(USD|USDC|USDT)$/),
    id: z.string().regex(/^[A-Za-z0-9_@./-]{1,128}$/),
    asset: z.number().int().nonnegative().optional(),
    notionalUsd: z
      .string()
      .regex(/^\d+(\.\d+)?$/)
      .refine((v) => new D(v).gt(0)),
    clientOrderId: identifier,
    createdAt: z.iso.datetime(),
    side: z.enum(["buy", "sell"]),
    price: z.string().regex(/^\d+(\.\d+)?$/),
    size: z.string().regex(/^\d+(\.\d+)?$/),
    orderId: identifier.optional(),
    status: z.enum(["pending", "open", "cancelled"]),
  })
  .refine((r) => (r.status === "pending" ? !r.orderId : !!r.orderId));
const schema = z.strictObject({
  version: z.literal(1),
  orders: z.array(entry),
});
type Entry = z.infer<typeof entry>;
function load(file: string): Entry[] {
  try {
    return schema.parse(JSON.parse(readFileSync(file, "utf8"))).orders;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new PlannerError("Invalid or unreadable ownership journal");
  }
}
function write(file: string, orders: Entry[]) {
  const contents = JSON.stringify(
    schema.parse({ version: 1, orders }),
    null,
    2,
  );
  const tmp = file + "." + randomUUID();
  const fd = openSync(tmp, "wx", 0o600);
  try {
    writeFileSync(fd, contents);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, file);
}
async function withJournal<T>(
  file: string,
  live: boolean,
  fn: (rows: Entry[]) => Promise<T>,
) {
  if (!live) return fn(load(file));
  const lock = file + ".lock";
  let fd: number;
  try {
    fd = openSync(lock, "wx", 0o600);
  } catch {
    throw new PlannerError("Journal locked or unwritable");
  }
  try {
    return await fn(load(file));
  } finally {
    closeSync(fd);
    unlinkSync(lock);
  }
}

function accountHash(auth: Auth) {
  return createHash("sha256")
    .update(JSON.stringify([auth.apiKey, auth.account]))
    .digest("hex");
}
interface Options {
  file: string;
  live: boolean;
  env: NodeJS.ProcessEnv;
}
type Plan = Awaited<ReturnType<typeof plan>>;
export function deploy(
  g: Plan,
  opts: Options & { maxTotal: string; maxOpen: number },
) {
  const limit = positive(opts.maxTotal);
  check(
    limit.lte(250) &&
      Number.isInteger(opts.maxOpen) &&
      opts.maxOpen > 0 &&
      opts.maxOpen <= 20,
    "Maximum grid limits are $250 and 20 orders",
  );
  const auth = opts.live
    ? credentials(g.exchange, g.market, opts.env)
    : undefined;
  return withJournal(opts.file, opts.live, async (rows) => {
    const active = rows.filter((r) => r.status !== "cancelled");
    check(
      !active.some((r) => r.status === "pending"),
      "Reconcile pending orders before deploying",
    );
    check(
      active.length + g.orders.length <= opts.maxOpen,
      "Open order cap exceeded",
    );
    const outstanding = active.reduce(
      (s, r) => s.plus(r.notionalUsd),
      new D(0),
    );
    check(
      outstanding.plus(g.totalUsd).lte(limit),
      "Total notional cap exceeded",
    );
    check(
      g.orders.every((o) => new D(o.notionalUsd).lte(100)),
      "Per-order cap of $100 exceeded",
    );
    if (!auth) return { ...g, execution: "dry-run", submitted: [] };
    check(!g.warnings.length, "Deployment blocked: " + g.warnings.join(", "));
    const client = venue(g.exchange, g.market, auth);
    const { id, symbol, asset } = g.instrument;
    const submitted = [];
    for (const order of g.orders) {
      const clientOrderId = client.clientId();
      const row: Entry = {
        id,
        symbol,
        asset,
        exchange: g.exchange,
        market: g.market,
        accountHash: accountHash(auth),
        notionalUsd: order.notionalUsd,
        createdAt: new Date().toISOString(),
        side: order.side,
        price: order.price,
        size: order.size,
        clientOrderId,
        status: "pending",
      };
      rows.push(row);
      write(opts.file, rows);
      try {
        const result = await client.place(g.instrument, order, clientOrderId);
        row.orderId = result.orderId;
        row.clientOrderId = result.clientOrderId || clientOrderId;
        row.status = "open";
        write(opts.file, rows);
        submitted.push(result);
      } catch {
        throw new PlannerError(
          "Order outcome uncertain. Check the venue and reconcile the pending journal entry before retrying",
        );
      }
    }
    return { ...g, execution: "live", submitted };
  });
}

export function cancelOwned(
  exchange: Exchange,
  symbol: string | undefined,
  market: Market | undefined,
  opts: Options,
) {
  return withJournal(opts.file, opts.live, async (rows) => {
    const selected = rows.filter(
      (r) =>
        r.status === "open" &&
        r.exchange === exchange &&
        (!symbol || r.symbol === symbol) &&
        (!market || r.market === market),
    );
    const targets = selected.map(
      ({ market, symbol, orderId, clientOrderId }) => ({
        market,
        symbol,
        orderId,
        clientOrderId,
      }),
    );
    if (!opts.live) return { exchange, execution: "dry-run", targets };
    const markets = new Set(selected.map((r) => r.market));
    if (!markets.size) markets.add(market ?? "spot");
    const clients = new Map(
      [...markets].map((m) => {
        const auth = credentials(exchange, m, opts.env);
        check(
          selected.every(
            (r) => r.market !== m || r.accountHash === accountHash(auth),
          ),
          "Journal account mismatch",
        );
        return [m, venue(exchange, m, auth)] as const;
      }),
    );
    for (const r of selected) {
      try {
        await clients.get(r.market)!.cancel(r, r.orderId!);
      } catch {
        throw new PlannerError(
          "Cancellation unconfirmed. Remaining orders retained in journal",
        );
      }
      r.status = "cancelled";
      write(opts.file, rows);
    }
    return { exchange, execution: "live", targets };
  });
}
