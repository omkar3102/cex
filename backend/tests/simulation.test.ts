import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { mkdtempSync, rmSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { Client } from "pg";
import { testDatabase } from "./database.js";
import { createMarkets, createTrader } from "./fixtures.js";
import { reconcile } from "../src/db/reconciliation.js";

async function until(check: () => boolean | Promise<boolean>) {
    for (let i = 0; i < 250; i++) {
        if (await check()) return;
        await wait(80);
    }
    assert.fail("Simulation condition timed out: " + check.toString());
}

test("visitors, manual modes, cleanup, restart and ledger integrity", async t => {
    const db = await testDatabase(t);
    await createMarkets(db);
    const { simulation, override } = await import("../src/simulation.js");
    const { initializeSocket } = await import("../src/socket/socket.js");
    const { depositToWallet } = await import("../src/modules/ledger/ledger.service.js");
    const { placeOrder } = await import("../src/modules/order/order.service.js");
    const dir = mkdtempSync(join(tmpdir(), "vx-override-"));
    const path = join(dir, ".simulation.json");
    const command = (arg: string) => execFileSync(process.execPath, [resolve("simulate.mjs"), arg], { cwd: dir });
    const http = createServer();
    const io = initializeSocket(http);
    http.listen(0, "127.0.0.1");
    await once(http, "listening");
    const address = http.address();
    assert.ok(address && typeof address === "object");
    const url = "ws://127.0.0.1:" + address.port + "/socket.io/?EIO=4&transport=websocket";
    const visitor = await createTrader(db, "visitor");
    await depositToWallet(visitor.id, "USDT", "5000", "visitor-funds");
    const personal = await placeOrder(visitor.id, "BTC/USDT", "BUY", "LIMIT", "1", "1", "visitor-order");
    const start = () => simulation(io, { mode: () => override(path), idleMs: 850, intervalMs: 70, levels: 2 });
    let stop = start();
    const sockets: WebSocket[] = [];
    async function close() {
        for (const ws of sockets) ws.close();
        try { await stop(); } finally { await io.close(); }
        rmSync(path, { force: true });
        rmdirSync(dir);
    }
    async function subscribe() {
        const ws = new WebSocket(url);
        sockets.push(ws);
        const events: string[] = [];
        ws.onmessage = ({ data }) => {
            const packet = String(data);
            if (packet.startsWith("0")) ws.send("40");
            if (packet.startsWith("40")) ws.send('421["market:subscribe","BTC/USDT"]');
            events.push(packet);
        };
        await until(() => events.some(p => p.startsWith("431")));
        return { ws, events };
    }
    try {
        const count = () => db.trade.count();
        const open = () => db.order.count({ where: { userId: { not: visitor.id }, status: { in: ["OPEN", "PARTIALLY_FILLED"] } } });
        await wait(400);
        assert.equal(await db.user.count(), 1);
        const first = await subscribe();
        const second = await subscribe();
        await until(async () => (await db.trade.groupBy({ by: ["tradingPairId"] })).length === 3);
        assert.ok(first.events.some(p => p.includes("market:trade")));
        assert.equal(await db.user.count(), 3);
        first.ws.close();
        const before = await count();
        await wait(1300);
        assert.ok(await count() > before);
        second.ws.close();
        await wait(350);
        assert.ok(await open() > 0);
        await until(async () => await open() === 0);
        const paused = await count();
        await wait(500);
        assert.equal(await count(), paused);
        command("on");
        await until(async () => await count() > paused);
        command("off");
        await until(async () => await open() === 0);
        await subscribe();
        await wait(600);
        assert.equal(await open(), 0);
        command("auto");
        await until(async () => await open() > 0);
        await stop();
        const restarts = await count();
        stop = start();
        await until(async () => await count() > restarts);
        await stop();
        assert.equal(await open(), 0);
        assert.equal(await db.user.count(), 3);
        assert.equal(await db.ledgerEntry.count({ where: { idempotencyKey: { startsWith: "simulation-" } } }), 6);
        assert.equal((await db.order.findUniqueOrThrow({ where: { id: personal.order.id } })).status, "OPEN");
        command("--duration=0.02");
        assert.equal(await override(path), "on");
        await wait(1300);
        assert.equal(await override(path), "auto");
        const client = new Client({ connectionString: process.env.DATABASE_URL });
        await client.connect();
        try { assert.deepEqual(await reconcile(client), []); } finally { await client.end(); }
    } finally { await close(); }
});
