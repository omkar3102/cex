import { readFile } from "node:fs/promises";
import type { Server } from "socket.io";
import { clearQuotes, liquidity } from "./liquidity.js";

export type Mode = "auto" | "on" | "off";

export async function override(path = ".simulation.json"): Promise<Mode> {
    try {
        const { mode, until } = JSON.parse(await readFile(path, "utf8"));
        if (mode === "off" || mode === "auto") return mode;
        if (mode === "on") return until === null || until > Date.now() ? "on" : "auto";
        return "off";
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === "ENOENT" ? "auto" : "off";
    }
}

export function simulation(io: Server, options: {
    mode?: () => Promise<Mode>; idleMs?: number; intervalMs?: number; levels?: number;
} = {}) {
    const step = liquidity(options.levels);
    const mode = options.mode ?? override;
    let lastSeen = -Infinity;
    let next = 0;
    let running = false;
    let dirty = true; // recover resting quotes after a crash
    let stopped = false;
    let busy: Promise<void> | undefined;

    const status = (socket: import("socket.io").Socket) => {
        socket.emit("market:simulation", running);
    };
    io.on("connection", status);

    async function cycle() {
        const setting = await mode();
        const now = Date.now();
        const watching = [...io.sockets.adapter.rooms.keys()].some(name => name.startsWith("market:"));
        if (watching) lastSeen = now;
        if (setting === "off") lastSeen = -Infinity;
        const wanted = setting === "on" || (setting === "auto" &&
            (watching || now - lastSeen < (options.idleMs ?? 300000)));
        if (stopped || wanted === running) return;
        running = wanted;
        io.emit("market:simulation", running);
        console.log("Simulated liquidity " + (running ? "started" : "paused"));
        next = 0;
    }

    async function work() {
        if (!running) {
            if (dirty) {
                await clearQuotes();
                dirty = false;
            }
            return;
        }
        if (Date.now() < next) return;
        dirty = true;
        await step(() => running && !stopped);
        next = Date.now() + (options.intervalMs ?? 1200);
    }

    let checking = false;
    async function poll() {
        if (checking || stopped) return;
        checking = true;
        try {
            await cycle();
            if (!busy && !stopped && Date.now() >= next) {
                busy = work().catch(() => {
                    console.error("Simulation operation failed. Retrying in 10 seconds.");
                    next = Date.now() + 10000;
                }).finally(() => { busy = undefined; });
            }
        } finally { checking = false; }
    }
    const timer = setInterval(poll, 250);
    void poll();
    return async () => {
        if (stopped) return;
        stopped = true;
        io.off("connection", status);
        io.emit("market:simulation", false);
        clearInterval(timer);
        await busy;
        if (dirty) await clearQuotes();
    };
}
