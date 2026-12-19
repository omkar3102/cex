// Run from backend after building frontend.
import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { createTrader } from "../../backend/tests/fixtures.ts";
import { startExchange } from "./exchange.mjs";
import * as candles from "../src/services/candles.ts";
import * as service from "../src/services/market-stream.ts";

test("live market snapshots, fills, reconnect and room cleanup", async t => {
  const { db, base, backend } = await startExchange(t);
  const { initializeSocket } = await import("../../backend/src/socket/socket.ts");
  const { creditWallet } = await import("../../backend/src/modules/ledger/ledger.repository.ts");
  const { placeOrder, cancelOrder } = await import("../../backend/src/modules/order/order.service.ts");
  const io = initializeSocket(backend);
  const { watchMarket } = service.default ?? service;
  const send = globalThis.fetch;
  let reads = 0;
  let interruptHistory = false;
  t.mock.method(globalThis, "fetch", (path, init) => {
    if (path.includes("view=trades")) {
      reads++;
      if (interruptHistory) return Promise.resolve(new Response(null, { status: 502 }));
    }
    return send(base + path, init);
  });
  let latest;
  let bars;
  const watcher = (candles.default ?? candles).watchCandles("BTC/USDT", "1m", rows => { bars = rows; });
  t.after(() => watcher.close());
  let stop = watchMarket("BTC/USDT", state => {
    if (state.trades !== latest?.trades || state.status !== latest?.status) watcher.refresh();
    latest = state;
  });
  t.after(async () => { stop(); await io.close(); });

  async function until(check, description) {
    for (let i = 0; i < 200; i++) {
      if (check()) return;
      await wait(50);
    }
    assert.fail(description + " / " + JSON.stringify(latest));
  }

  await until(() => latest?.status === "Live" && latest.trades && latest.book && reads >= 2, "initial snapshots");
  assert.deepEqual(latest.book.bids, []);
  assert.deepEqual(latest.trades, []);
  assert.equal(latest.ticker.lastPrice, null);
  const buyer = await createTrader(db, "stream-buyer");
  const seller = await createTrader(db, "stream-seller");
  await creditWallet(seller.id, "BTC", "3", "seller-credit");
  await creditWallet(buyer.id, "USDT", "500", "buyer-credit");
  const ask = await placeOrder(seller.id, "BTC/USDT", "SELL", "LIMIT", "100", "2", "ask");
  await until(() => latest.book.asks[0]?.quantity === "2.00000000", "resting sell");
  await placeOrder(buyer.id, "BTC/USDT", "BUY", "LIMIT", "100", "1", "buy");
  await until(() => latest.trades.length === 1 && latest.ticker.lastPrice === "100" &&
    latest.book.asks[0]?.quantity === "1.00000000", "partial fill");
  await until(() => bars?.at(-1)?.close === "100", "initial candle");
  const first = latest.trades[0];
  io.emit("market:trade", { symbol: "BTC/USDT", trade: { ...first, executedAt: first.createdAt } });
  io.emit("market:orderbook", { symbol: "ETH/USDT", bids: [], asks: [] });
  await wait(100);
  assert.equal(latest.trades.length, 1);
  assert.equal(latest.book.asks.length, 1);
  await cancelOrder(seller.id, ask.order.id, "cancel");
  await until(() => latest.book.asks.length === 0, "cancellation");

  // Force server-side disconnect and a REST outage before the new subscription.
  interruptHistory = true;
  io.disconnectSockets(true);
  await until(() => latest.status === "Reconnecting", "disconnect status");
  await until(() => latest.stale, "failed fallback marked stale");
  assert.equal(latest.trades[0].id, first.id);
  const before = reads;
  await placeOrder(seller.id, "BTC/USDT", "SELL", "LIMIT", "105", "1", "second-ask");
  await placeOrder(buyer.id, "BTC/USDT", "BUY", "LIMIT", "105", "1", "second-buy");
  interruptHistory = false;
  await until(() => !latest.stale && latest.status === "Live" && latest.trades.length === 2 && reads > before, "recovery");
  assert.deepEqual(latest.trades.map(t => t.price), ["105", "100"]);
  assert.equal(latest.ticker.lastPrice, "105");
  await until(() => bars?.at(-1)?.close === "105", "reconnected chart");
  assert.equal(bars.reduce((sum, bar) => sum + Number(bar.volume), 0), 2);
  stop();
  stop = watchMarket("ETH/USDT", state => { latest = state; });
  await until(() => latest.symbol === "ETH/USDT" && latest.status === "Live" && latest.trades, "pair switch");
  assert.equal(io.sockets.adapter.rooms.has("market:BTC/USDT"), false);
  assert.deepEqual(latest.trades, []);
  assert.equal(latest.ticker.lastPrice, null);
  stop();
  await until(() => io.sockets.sockets.size === 0, "socket cleanup");
});
