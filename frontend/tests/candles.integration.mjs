// From backend after building frontend: node --import tsx --test ../frontend/tests/candles.integration.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { createTrader } from "../../backend/tests/fixtures.ts";
import { startExchange } from "./exchange.mjs";
import * as api from "../src/services/candles.ts";

test("OHLCV uses UTC boundaries, exact amounts and execution order through Next and Express", async t => {
  const { db, base, backend } = await startExchange(t);
  const { getCandles, periods } = api.default ?? api;
  const { initializeSocket } = await import("../../backend/src/socket/socket.ts");
  const { creditWallet } = await import("../../backend/src/modules/ledger/ledger.repository.ts");
  const { placeOrder } = await import("../../backend/src/modules/order/order.service.ts");
  const io = initializeSocket(backend);
  t.after(async () => { await io.close(); });
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (path, init) => send(base + path, init));
  const signal = new AbortController().signal;
  const endpoint = "/api/markets?view=ohlcv&symbol=BTC%2FUSDT";
  for (const query of ["interval=2m", "interval=constructor", "limit=0", "limit=501", "limit=1.5"]) {
    assert.equal((await fetch(endpoint + "&" + query)).status, 400);
  }
  assert.deepEqual(await getCandles("BTC/USDT", "1m", signal), []);
  const buyer = await createTrader(db, "candle-buyer");
  const seller = await createTrader(db, "candle-seller");
  await creditWallet(seller.id, "BTC", "10", "supply");
  await creditWallet(buyer.id, "USDT", "1000", "fund");
  const midnight = Date.UTC(2026, 0, 2);
  const trades = [
    ["90", "1", -1], ["100", "0.1", 0], ["125", "0.2", 0],
    ["99.99", "0.00000003", 0], ["110", "0.3", 0], ["120", "1", 60000],
  ];
  for (const [i, [price, quantity, offset]] of trades.entries()) {
    await placeOrder(seller.id, "BTC/USDT", "SELL", "LIMIT", price, quantity, "ask-" + i);
    const fill = await placeOrder(buyer.id, "BTC/USDT", "BUY", "LIMIT", price, quantity, "bid-" + i);
    await db.trade.update({ where: { id: fill.trades[0].id }, data: { createdAt: new Date(midnight + offset) } });
  }
  const minute = await getCandles("BTC/USDT", "1m", signal);
  assert.deepEqual(minute.map(bar => bar.time), [-60, 0, 60].map(delta => midnight / 1000 + delta));
  assert.deepEqual(minute[1], { time: midnight / 1000, open: "100", high: "125",
    low: "99.99", close: "110", volume: "0.60000003" });
  for (const period of periods.slice(1)) {
    const bars = await getCandles("BTC/USDT", period, signal);
    assert.equal(bars.length, 2);
    assert.deepEqual(bars[1], { ...minute[1], close: "120", volume: "1.60000003" });
  }
  const limited = await (await fetch(endpoint + "&interval=1m&limit=2")).json();
  assert.deepEqual(limited.candles, minute.slice(1));
  assert.deepEqual(await getCandles("ETH/USDT", "1m", signal), []);
  await db.tradingPair.update({ where: { symbol: "BTC/USDT" }, data: { isActive: false } });
  assert.equal((await fetch(endpoint)).status, 404);
});
