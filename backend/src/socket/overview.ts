import type { Server } from "socket.io";
import { getTimedTicker } from "../modules/trade/trade.service.js";
import { getActiveTradingPairs } from "../modules/trading-pair/trading-pair-service.js";

// A separate namespace cannot join the default namespace's market:* rooms.
export function attachOverview(io: Server, intervalMs = 60_000) {
    const overview = io.of("/overview");
    const versions = new Map<string, number>();
    let timer: ReturnType<typeof setInterval> | undefined;
    let refreshing = false;

    async function publish(symbol: string, trade: boolean) {
        const version = (versions.get(symbol) ?? 0) + 1;
        versions.set(symbol, version);
        const { lastTradeAt, ...ticker } = await getTimedTicker(symbol);
        if (trade) io.to("market:" + symbol).emit("market:ticker", { symbol, ticker });
        // Ignore slower reads overtaken by a newer trade or rolling refresh.
        if (overview.sockets.size && versions.get(symbol) === version) {
            overview.emit("overview:ticker", { ...ticker, lastTradeAt });
        }
    }

    async function rollWindow() {
        if (refreshing || !overview.sockets.size) return;
        refreshing = true;
        try {
            const pairs = await getActiveTradingPairs();
            for (const { symbol } of pairs) {
                if (!overview.sockets.size) break;
                await publish(symbol, false);
            }
        } catch {
            console.error("Overview refresh failed");
            overview.emit("overview:stale");
        } finally {
            refreshing = false;
        }
    }

    overview.on("connection", socket => {
        if (!timer) {
            timer = setInterval(rollWindow, intervalMs);
            timer.unref();
        }
        socket.on("disconnect", () => {
            if (overview.sockets.size === 0) {
                clearInterval(timer);
                timer = undefined;
            }
        });
    });
    return (symbol: string) => publish(symbol, true);
}
