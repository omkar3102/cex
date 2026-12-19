// After building frontend, run from backend with node --import tsx --test ../frontend/tests/markets.integration.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { startExchange } from "./exchange.mjs";
import { createTrader } from "../../backend/tests/fixtures.ts";
import * as service from "../src/services/markets.api.ts";

test("public markets through Next and Express", async t => {
  const { db, base, backend } = await startExchange(t);
  const { getPairs, getTicker, formatAmount, changeText } = service.default ?? service;
  const send = globalThis.fetch;
  let cookieSent = false;
  backend.on("request", request => { if (request.headers.cookie) cookieSent = true; });
  t.mock.method(globalThis, "fetch", (path, init) =>
    send(base + path, { ...init, headers: { cookie: "accessToken=fixture" } }));
  assert.deepEqual((await getPairs()).map(p => p.slug), ["BTC-ETH", "BTC-USDT", "ETH-USDT"]);
  assert.equal((await getTicker("BTC/ETH")).lastPrice, null);
  assert.equal(formatAmount("1e-18"), "0.000000000000000001");
  assert.equal(formatAmount("123456789012345678.12", 2), "123,456,789,012,345,678.12");
  assert.equal((await send(base + "/api/markets?symbol=../users/me")).status, 400);
  assert.equal((await send(base + "/api/markets?symbol=BAD%2FPAIR")).status, 404);
  assert.equal(cookieSent, false);

  const { creditWallet } = await import("../../backend/src/modules/ledger/ledger.repository.ts");
  const { placeOrder } = await import("../../backend/src/modules/order/order.service.ts");
  const { initializeSocket } = await import("../../backend/src/socket/socket.ts");
  const io = initializeSocket(backend);
  t.after(async () => { await io.close(); });
  const buyer = await createTrader(db, "ticker-buyer");
  const seller = await createTrader(db, "ticker-seller");
  await creditWallet(buyer.id, "USDT", "300", "buyer-funds");
  await creditWallet(seller.id, "BTC", "2", "seller-funds");
  for (const price of ["100", "110"]) {
    await placeOrder(seller.id, "BTC/USDT", "SELL", "LIMIT", price, "1", "ask-" + price);
    await placeOrder(buyer.id, "BTC/USDT", "BUY", "LIMIT", price, "1", "bid-" + price);
  }
  const ticker = await getTicker("BTC/USDT");
  assert.deepEqual(ticker, { symbol: "BTC/USDT", lastPrice: "110", priceChange: "10",
    priceChangePercent: "10", highPrice: "110", lowPrice: "100", volume: "2", quoteVolume: "210" });
  assert.equal(changeText(ticker, 2), "+10.00 (+10.00%)");
  await db.trade.updateMany({ data: { createdAt: new Date(Date.now() - 25 * 3600000) } });
  const old = await getTicker("BTC/USDT");
  assert.equal(old.lastPrice, "110");
  assert.equal(old.highPrice, null);
  assert.equal(old.volume, "0");
  assert.equal(changeText(old), "—");
  await db.tradingPair.update({ where: { symbol: "BTC/USDT" }, data: { isActive: false } });
  assert.deepEqual((await getPairs()).map(p => p.slug), ["BTC-ETH", "ETH-USDT"]);
  await assert.rejects(getTicker("BTC/USDT"));
  await db.asset.update({ where: { symbol: "ETH" }, data: { isActive: false } });
  assert.deepEqual(await getPairs(), []);
});
