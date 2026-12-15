// After building frontend, run from backend:
// node --import tsx --test ../frontend/tests/auth.integration.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { testDatabase } from "../../backend/tests/database.ts";
import { createMarkets } from "../../backend/tests/fixtures.ts";
import * as service from "../src/services/auth.api.ts";

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return "http://127.0.0.1:" + server.address().port;
}

test("VelocityX account flow through Next and Express", async t => {
  const db = await testDatabase(t);
  await createMarkets(db);
  process.env.JWT_SECRET = randomUUID();
  const { default: app } = await import("../../backend/src/app.ts");
  const backend = createServer(app);
  let reachedTestServer = false;
  backend.on("request", () => { reachedTestServer = true; });
  const origin = await listen(backend);
  t.after(() => backend.close());

  const probe = createServer();
  const base = await listen(probe);
  const port = String(probe.address().port);
  await new Promise(resolve => probe.close(resolve));
  const next = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", port], {
    cwd: "../frontend",
    env: { ...process.env, NODE_ENV: "production", BACKEND_ORIGIN: origin },
    stdio: "ignore",
  });
  t.after(() => { next.kill(); });
  const send = globalThis.fetch;
  for (let i = 0; i < 100; i++) {
    if (next.exitCode !== null) throw new Error("Next failed to start");
    try {
      const res = await send(base + "/api/users/me");
      assert.equal(res.status, 401);
      break;
    } catch (error) {
      if (i === 99 || error instanceof assert.AssertionError) throw error;
      await delay(150);
    }
  }
  assert.ok(reachedTestServer, "Next must use the disposable backend");
  assert.equal((await send(base + "/api/auth/logout", { method: "POST" })).status, 403);
  assert.equal((await send(base + "/api/wallets/me")).status, 404);

  // Emulate browser cookie paths without printing cookie values.
  const jar = new Map();
  let refreshes = 0;
  t.mock.method(globalThis, "fetch", async (path, init) => {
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
  await auth.logout();
  assert.equal(jar.size, 0);
  assert.equal(await auth.restoreSession(), null);
});
