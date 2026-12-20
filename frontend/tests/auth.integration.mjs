// After building frontend, run from backend:
// node --import tsx --test ../frontend/tests/auth.integration.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { startExchange } from "./exchange.mjs";
import * as walletService from "../src/services/wallet.api.ts";
import { reconcileWallet } from "../../backend/tests/fixtures.ts";
import * as service from "../src/services/auth.api.ts";

test("VelocityX account flow through Next and Express", async t => {
  const { base, db, backend } = await startExchange(t);
  const { initializeSocket } = await import("../../backend/src/socket/socket.ts");
  const io = initializeSocket(backend);
  t.after(async () => { await io.close(); });
  const send = globalThis.fetch;
  assert.equal((await send(base + "/api/auth/logout", { method: "POST" })).status, 403);
  assert.equal((await send(base + "/api/wallets/me")).status, 404);

  // Emulate browser cookie paths without printing cookie values.
  const jar = new Map();
  let refreshes = 0;
  let failLogin = false;
  let loseConfirmation = false;
  t.mock.method(globalThis, "fetch", async (path, init) => {
    if (failLogin && path === "/api/auth/login") throw new Error("Sign-in unavailable");
    if (path === "/api/auth/refresh") refreshes++;
    const cookie = [...jar.values()].filter(entry => path.startsWith(entry.path))
      .map(entry => entry.pair).join("; ");
    const response = await send(base + path, { ...init, headers: { ...init.headers, cookie } });
    for (const raw of response.headers.getSetCookie()) {
      assert.ok(raw.includes("HttpOnly"));
      const pair = raw.split(";")[0];
      const name = pair.split("=")[0];
      if (pair.endsWith("=")) jar.delete(name);
      else jar.set(name, { pair, path: /Path=([^;]+)/.exec(raw)[1] });
    }
    if (loseConfirmation && path.startsWith("/api/wallet?action=") && response.ok) {
      loseConfirmation = false;
      throw new Error("Simulated response loss");
    }
    return response;
  });

  const auth = service.default ?? service;
  const credentials = { email: "trader@example.invalid", password: randomUUID() };
  assert.equal(await auth.restoreSession(), null);
  await auth.register(credentials);
  assert.equal(jar.size, 0);
  await assert.rejects(auth.register(credentials), /already registered/);
  await assert.rejects(auth.login({ ...credentials, password: randomUUID() }), /Invalid email or password/);
  const id = await auth.login(credentials);
  await t.test("existing accounts can set their own name only", async () => {
    assert.equal((await auth.restoreProfile()).displayName, null);
    await assert.rejects(auth.saveDisplayName(randomUUID(), "Wrong account"), /Account changed/);
    await assert.rejects(auth.saveDisplayName(id, "   "), /Enter a name/);
    await assert.rejects(auth.saveDisplayName(id, "x".repeat(61)), /Enter a name/);
    assert.equal(await auth.saveDisplayName(id, "  Sam   Lee  "), "Sam Lee");
    assert.deepEqual(await auth.restoreProfile(), { userId:id, displayName:"Sam Lee" });
  });
  assert.ok(id);
  assert.equal(jar.size, 2);
  assert.equal(jar.get("refreshToken").path, "/api/auth");
  assert.equal(await auth.restoreSession(), id);
  jar.delete("accessToken");
  refreshes = 0;
  const before = jar.get("refreshToken").pair;
  const ids = await Promise.all(Array.from({ length: 8 }, () => auth.restoreSession()));
  assert.ok(ids.every(value => value === id));
  assert.equal(refreshes, 1);
  assert.ok(before !== jar.get("refreshToken").pair);
  await t.test("wallet funding, retries, private balances and paginated history", async () => {
    const { getWallets, fund, getHistory, plain } = walletService.default ?? walletService;
    const deposit = { action: "deposit", assetSymbol: "USDT", amount: "100", key: randomUUID() };
    const withdrawal = { action: "withdraw", assetSymbol: "USDT", amount: "15.25", key: randomUUID() };
    assert.equal((await getWallets(id)).length, 3);
    assert.deepEqual((await getHistory(id)).transactions, []);
    assert.equal((await send(base + "/api/wallet?action=deposit", { method: "POST" })).status, 403);
    await assert.rejects(fund(randomUUID(), deposit), /Session changed/);
    assert.equal(await db.ledgerEntry.count(), 0);
    const results = await Promise.all([fund(id, deposit), fund(id, deposit)]);
    assert.equal(results[0].ledgerEntry.id, results[1].ledgerEntry.id);
    assert.equal(results.filter(r => r.alreadyProcessed).length, 1);
    await assert.rejects(fund(id, { ...deposit, amount: "101" }), /already been used/);
    await assert.rejects(fund(id, { ...withdrawal, amount: "101" }), /Insufficient/);
    jar.delete("accessToken");
    await fund(id, withdrawal);
    assert.equal((await fund(id, withdrawal)).alreadyProcessed, true);
    assert.equal(refreshes, 2);
    const eth = { ...deposit, assetSymbol: "ETH", amount: "0.000000000000000001", key: randomUUID() };
    loseConfirmation = true;
    await assert.rejects(fund(id, eth), /response loss/);
    assert.equal((await fund(id, eth)).alreadyProcessed, true);
    for (let i = 0; i < 9; i++) await fund(id, { ...deposit, assetSymbol: "BTC", amount: "0.01", key: randomUUID() });
    const { placeOrder } = await import("../../backend/src/modules/order/order.service.ts");
    await placeOrder(id, "BTC/USDT", "BUY", "LIMIT", "10", "1", "wallet-test-lock");
    const rows = await getWallets(id);
    const usdt = rows.find(row => row.asset.symbol === "USDT");
    assert.equal(usdt.availableBalance, "74.75");
    assert.equal(usdt.lockedBalance, "10");
    assert.equal(plain(rows.find(row => row.asset.symbol === "ETH").availableBalance), eth.amount);
    for (const row of rows) await reconcileWallet(db, row.id);
    await db.ledgerEntry.updateMany({ data: { createdAt: new Date("2026-01-01") } });
    const first = await getHistory(id);
    assert.equal(first.transactions.length, 10);
    const second = await getHistory(id, first.nextCursor);
    assert.equal(second.nextCursor, null);
    const events = [...first.transactions, ...second.transactions];
    assert.equal(new Set(events.map(event => event.id)).size, 13);
    assert.ok(events.some(event => event.type === "WITHDRAWAL" && event.availableDelta === "-15.25"));
    assert.ok(events.some(event => event.type === "LOCK" && event.lockedDelta === "10"));
  });
  await auth.logout();
  assert.equal(jar.size, 0);
  assert.equal(await auth.restoreSession(), null);
  await t.test("signup starts a session and requires an explicit simulated deposit", async () => {
    const signup = { email: "signup@example.invalid", password: randomUUID() };
    const user = await auth.registerAndLogin(signup);
    assert.equal(await auth.restoreSession(), user);
    const { getWallets, fund } = walletService.default ?? walletService;
    assert.ok((await getWallets(user)).every(row => row.availableBalance === "0"));
    await fund(user, { action: "deposit", assetSymbol: "USDT", amount: "1000", key: randomUUID() });
    assert.equal((await getWallets(user)).find(row => row.asset.symbol === "USDT").availableBalance, "1000");
    await auth.logout();
    await assert.rejects(auth.registerAndLogin(signup), /already registered/);
    assert.equal(await auth.restoreSession(), null);
  });
  await t.test("account remains usable after an automatic login failure", async () => {
    const signup = { email: "retry@example.invalid", password: randomUUID() };
    failLogin = true;
    await assert.rejects(auth.registerAndLogin(signup), auth.SignInAfterRegistrationError);
    failLogin = false;
    assert.equal(await auth.restoreSession(), null);
    const id = await auth.login(signup);
    assert.equal(await auth.restoreSession(), id);
    await auth.logout();
  });
});
