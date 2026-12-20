import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { testDatabase } from "../../backend/tests/database.ts";
import { createMarkets } from "../../backend/tests/fixtures.ts";


async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return "http://127.0.0.1:" + server.address().port;
}

export async function startExchange(t) {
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
    env: { ...process.env, NODE_ENV: "production", BACKEND_ORIGIN: origin, PUBLIC_SOCKET_ORIGIN: origin },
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
  return { db, base, backend };
}
