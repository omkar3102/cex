// From backend after building frontend: node --import tsx --test ../frontend/tests/orders.integration.mjs
import { io as connect } from "socket.io-client";
import { once } from "node:events";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { createRequire } from "node:module";
import { startExchange } from "./exchange.mjs";
import * as ordersApi from "../src/services/orders.api.ts";
import * as walletApi from "../src/services/wallet.api.ts";
import * as authApi from "../src/services/auth.api.ts";
import { reconcile } from "../../backend/src/db/reconciliation.ts";

test("two sessions trade, replay, cancel and reconcile through Next and Express", async t => {
  const { base, backend, db } = await startExchange(t);
  const { initializeSocket } = await import("../../backend/src/socket/socket.ts");
  const io = initializeSocket(backend);
  t.after(async () => { await io.close(); });
  const { placeOrder, cancelOrder, getOrders, getFills } = ordersApi.default ?? ordersApi;
  const { getWallets, fund } = walletApi.default ?? walletApi;
  const { login, register, logout } = authApi.default ?? authApi;
  const send = globalThis.fetch;
  const sessions = new AsyncLocalStorage();
  let drop;
  t.mock.method(globalThis, "fetch", async (path, init) => {
    const jar = sessions.getStore();
    const cookie = [...jar.values()].filter(c => path.startsWith(c.path)).map(c => c.pair).join("; ");
    const response = await send(base + path, { ...init, headers: { ...init.headers, cookie } });
    for (const raw of response.headers.getSetCookie()) {
      const pair = raw.split(";")[0];
      jar.set(pair.split("=")[0], { pair, path: /Path=([^;]+)/.exec(raw)[1] });
    }
    if (response.ok && drop && init.method === drop && path.startsWith("/api/orders")) {
      drop = undefined;
      throw new Error("Confirmation lost");
    }
    return response;
  });

  async function account(name, assetSymbol, amount) {
    const jar = new Map();
    const run = fn => sessions.run(jar, fn);
    const credentials = { email: name + "@example.invalid", password: randomUUID() };
    await run(() => register(credentials));
    const user = await run(() => login(credentials));
    async function grant(expected = user) {
      return run(() => fetch("/api/auth/stream", {
        method: "POST", headers: { "Content-Type": "application/json", "X-VelocityX": "1" },
        body: JSON.stringify({ user: expected }),
      }));
    }
    const { data } = await (await grant()).json();
    const events = [];
    const socket = stream(data.ticket);
    socket.on("account:update", event => events.push(event));
    await until(socket, "connect");
    await run(() => fund(user, { action: "deposit", assetSymbol, amount, key: randomUUID() }));
    return {
      user, run, grant, socket, events, used: data.ticket,
      place: (order, key = randomUUID()) => run(() => placeOrder(user, { symbol: "BTC/USDT", ...order }, key)),
      cancel: (id, key = randomUUID()) => run(() => cancelOrder(user, id, key)),
      open: async () => (await run(() => getOrders(user, true))).orders,
      fills: async () => (await run(() => getFills(user))).trades,
      async balance(asset, available, locked = "0") {
        const row = (await run(() => getWallets(user))).find(w => w.asset.symbol === asset);
        assert.deepEqual([row.availableBalance, row.lockedBalance], [available, locked]);
      },
    };
  }

  function stream(ticket) {
    const client = connect("http://127.0.0.1:" + backend.address().port + "/account", {
      transports: ["websocket"], forceNew: true, reconnection: false, auth: { ticket },
    });
    t.after(() => { client.disconnect(); });
    return client;
  }
  const until = (socket, event) => once(socket, event, { signal: AbortSignal.timeout(4000) });
  await until(stream(undefined), "connect_error");
  const buyer = await account("buyer", "USDT", "1000");
  const seller = await account("seller", "BTC", "5");
  await until(stream(buyer.used), "connect_error");
  assert.equal((await buyer.grant(seller.user)).status, 401);
  const ask = { type: "LIMIT", side: "SELL", price: "100", quantity: "2" };
  const askKey = randomUUID();
  drop = "POST";
  await assert.rejects(seller.place(ask, askKey), /Confirmation lost/);
  const replay = await seller.place(ask, askKey);
  assert.equal(replay.alreadyProcessed, true);
  assert.equal(await db.order.count(), 1);
  await seller.balance("BTC", "3", "2");
  await assert.rejects(buyer.cancel(replay.order.id), /not found/i);
  await assert.rejects(seller.place({ ...ask, quantity: "1" }, askKey), /already been used/);
  const bid = { type: "LIMIT", side: "BUY", price: "110", quantity: "1" };
  const result = await buyer.place(bid);
  assert.equal(result.order.status, "FILLED");
  await buyer.balance("USDT", "900");
  await buyer.balance("BTC", "0.999");
  const [partial] = await seller.open();
  assert.equal(partial.status, "PARTIALLY_FILLED");
  assert.equal(partial.filledQuantity, "1");
  await seller.balance("BTC", "3", "1");
  const cancelKey = randomUUID();
  drop = "DELETE";
  await assert.rejects(seller.cancel(partial.id, cancelKey), /Confirmation lost/);
  assert.equal((await seller.cancel(partial.id, cancelKey)).alreadyProcessed, true);
  await seller.balance("BTC", "4");

  const resting = await buyer.place({ ...bid, price: "80", quantity: "2" });
  await buyer.balance("USDT", "740", "160");
  const sold = await seller.place({ type: "MARKET", side: "SELL", quantity: "1.5" });
  assert.equal(sold.order.status, "FILLED");
  await buyer.balance("USDT", "740", "40");
  await buyer.cancel(resting.order.id);
  await buyer.balance("USDT", "780");
  await seller.place({ ...ask, quantity: "1" });
  const market = { type: "MARKET", side: "BUY", quoteAmount: "125" };
  const key = randomUUID();
  const purchases = await Promise.all([buyer.place(market, key), buyer.place(market, key)]);
  assert.equal(purchases.filter(p => p.alreadyProcessed).length, 1);
  assert.equal(purchases[0].order.status, "EXPIRED");
  assert.equal(purchases[0].order.filledQuantity, "1");
  await buyer.balance("USDT", "680");
  await buyer.balance("BTC", "3.4965");
  await seller.balance("BTC", "1.5");
  await seller.balance("USDT", "319.68");
  assert.deepEqual(await buyer.open(), []);
  assert.deepEqual(await seller.open(), []);
  assert.equal((await buyer.fills()).length, 3);
  assert.ok((await seller.fills()).every(fill => fill.side === "SELL"));
  await assert.rejects(buyer.place({ ...bid, quantity: "1000" }), /Insufficient/);
  // The buyer never sees the seller's open or cancellation events, even on replay.
  assert.deepEqual(buyer.events.map(e => e.kind), ["deposit", "order", "fill", "order", "fill", "order", "order", "fill"]);
  assert.deepEqual(seller.events.map(e => e.kind), ["deposit", "order", "fill", "order", "order", "fill", "order", "fill"]);
  for (const [account, asset, side] of [[buyer, "USDT", "BUY"], [seller, "BTC", "SELL"]]) {
    assert.deepEqual(account.events[0], { kind: "deposit", asset });
    assert.deepEqual(account.events.filter(e => e.kind === "fill").map(e => e.side), [side, side, side]);
    assert.equal(account.events.filter(e => e.status === "CANCELLED").length, 1);
  }
  const withdrawal = { action: "withdraw", assetSymbol: "USDT", amount: "10", key: randomUUID() };
  const delivered = until(buyer.socket, "account:update");
  await buyer.run(() => fund(buyer.user, withdrawal));
  assert.deepEqual(await delivered, [{ kind: "withdrawal", asset: "USDT" }]);
  await buyer.run(() => fund(buyer.user, withdrawal));
  await buyer.balance("USDT", "670");
  assert.equal(buyer.events.length, 9);
  assert.equal(seller.events.length, 8);
  const unused = (await (await seller.grant()).json()).data.ticket;
  const disconnected = until(seller.socket, "disconnect");
  await seller.run(logout);
  await disconnected;
  await until(stream(unused), "connect_error");
  assert.ok(buyer.socket.connected);
  const { Client } = createRequire(new URL("../../backend/package.json", import.meta.url))("pg");
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try { assert.deepEqual(await reconcile(client), []); } finally { await client.end(); }
});
