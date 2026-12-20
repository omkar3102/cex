// From backend, after building frontend: node --import tsx --test ../frontend/tests/overview.integration.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { createTrader } from "../../backend/tests/fixtures.ts";
import { startExchange } from "./exchange.mjs";
import * as service from "../src/services/overview-stream.ts";
import { io as connect } from "socket.io-client";

async function until(check, label) {
  for (let i = 0; i < 300; i++) {
    if (await check()) return;
    await wait(60);
  }
  assert.fail(label);
}

test("overview receives shared fills and reconnects without starting or sustaining simulation", async t => {
  const { db, base, backend } = await startExchange(t);
  const { initializeSocket } = await import("../../backend/src/socket/socket.ts");
  const { simulation } = await import("../../backend/src/simulation.ts");
  const { creditWallet } = await import("../../backend/src/modules/ledger/ledger.repository.ts");
  const { placeOrder } = await import("../../backend/src/modules/order/order.service.ts");
  const io = initializeSocket(backend, 1200);
  const overview = io.of("/overview");
  const stop = simulation(io, { mode: async () => "auto", idleMs: 500, levels: 2, intervalMs: 100 });
  const { watchOverview } = service.default ?? service;
  const send = globalThis.fetch;
  let requests = 0;
  t.mock.method(globalThis, "fetch", (path, init) => {
    requests++;
    return send(base + path, init);
  });
  let first, second, terminal;
  const a = watchOverview(true, state => { first = state; });
  const b = watchOverview(true, state => { second = state; });
  t.after(async () => { a.close(); b.close(); terminal?.disconnect(); await stop(); await io.close(); });
  const btc = state => state?.rows?.find(r => r.symbol === "BTC/USDT");
  await until(() => first?.status === "Live" && second?.status === "Live", "two overview connections");
  assert.equal(overview.sockets.size, 2);
  assert.equal(io.sockets.sockets.size, 0);
  assert.equal(btc(first).ticker.lastPrice, null);
  const stamp = first.time;
  const before = requests;
  await until(() => first.time > stamp, "rolling refresh with no trades");
  assert.equal(await db.user.count(), 0);
  const buyer = await createTrader(db, "overview-buyer");
  const seller = await createTrader(db, "overview-seller");
  await creditWallet(seller.id, "BTC", "3", "seller-credit");
  await creditWallet(buyer.id, "USDT", "500", "buyer-credit");
  async function fill(price) {
    await placeOrder(seller.id, "BTC/USDT", "SELL", "LIMIT", price, "1", "ask-"+price);
    await placeOrder(buyer.id, "BTC/USDT", "BUY", "LIMIT", price, "1", "buy-"+price);
  }
  await fill("100");
  await until(() => [first,second].every(s => btc(s).ticker.lastPrice === "100"), "shared push");
  await fill("105");
  await until(() => [first,second].every(s => btc(s).trend.at(-1)?.close === "105"), "sparkline");
  assert.equal(btc(first).ticker.volume, "2");
  assert.equal(btc(first).flash.direction, "up");
  assert.equal(requests, before, "no browser polls or refetch per fill");
  assert.equal(await db.user.count(), 2);
  overview.disconnectSockets(true);
  await until(() => first.status === "Reconnecting", "offline indicator");
  await fill("103");
  await until(() => first.status === "Live" && btc(first).ticker.lastPrice === "103", "missed fill restored");
  assert.equal(btc(first).trend.at(-1).close, "103");
  assert.equal(await db.trade.count(), 3);

  terminal = connect("http://127.0.0.1:"+backend.address().port, { transports:["websocket"] });
  terminal.emit("market:subscribe","BTC/USDT");
  await until(async () => await db.trade.count() > 3, "terminal starts simulator");
  await until(() => btc(first).ticker.lastPrice !== "103", "simulator fill in overview");
  terminal.disconnect();
  await until(async () => io.sockets.sockets.size === 0 &&
    await db.order.count({where:{status:{in:["OPEN","PARTIALLY_FILLED"]}}}) === 0, "idle cleanup");
  const count = await db.trade.count();
  await wait(1200);
  assert.equal(await db.trade.count(), count);
  assert.equal(overview.sockets.size, 2);
  a.close(); b.close();
  await until(() => overview.sockets.size === 0, "overview cleanup");
});
