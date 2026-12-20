import { attachOverview } from "./overview.js";
import { browserOrigin, budget } from "../runtime.js";
import { attachAccounts } from "./account.js";
import { Server } from "socket.io";
import type {Server as HttpServer } from 'node:http'
import { getActiveTradingPairBySymbol } from "../modules/trading-pair/trading-pair-service.js";
import { getOrderBook } from "../modules/order/order-book.service.js";
import { getMarketTicker } from "../modules/trade/trade.service.js";

let io: Server;
export let broadcastTicker: ReturnType<typeof attachOverview>;

export const initializeSocket = (httpServer: HttpServer, overviewIntervalMs?: number) => {
    const origin = browserOrigin(process.env);
    const connections = budget(120);
    io = new Server(httpServer, {
        maxHttpBufferSize: 16384,
        allowRequest(req, done) {
            const allowed = !req.headers.origin || !origin || req.headers.origin === origin;
            done(null, allowed && !connections(req.socket.remoteAddress ?? "unknown"));
        },
        cors: {
            origin,
            credentials: true
        },
    });

    attachAccounts(io);
    broadcastTicker = attachOverview(io, overviewIntervalMs);
    io.on('connection', (socket) => {

        const subscriptions = budget(60);
        socket.on('market:subscribe', async (symbol: string, ack) => {
            const callback = typeof ack === "function" ? ack : undefined;
            if (subscriptions("market")) {
                return callback?.({ success: false, message: "Too many market requests" });
            }

            try {
                if (typeof symbol !== 'string' || !symbol.trim()) {
                    return callback?.({
                        success: false,
                        message: 'Trading pair symbol is required',
                    });
                }

                const normalizedSymbol = symbol.trim().toUpperCase();

                const tradingPair = await getActiveTradingPairBySymbol(normalizedSymbol);

                if(!tradingPair) {
                    return callback?.({
                        success: false,
                        message: 'Trading Pair not found or inactive',
                    })
                }

                const room = `market:${tradingPair.symbol}`;

                await socket.join(room);

                const orderBook = await getOrderBook(tradingPair.symbol);

                socket.emit("market:orderbook", orderBook);

                //Send initial ticker snapshot
                const ticker = await getMarketTicker(tradingPair.symbol);

                socket.emit("market:ticker", {
                    symbol: tradingPair.symbol,
                    ticker,
                });

                callback?.({
                    success: true,
                    message: `Subscribed to ${tradingPair.symbol}`,
                    data: {
                        symbol: tradingPair.symbol,
                        room,
                    }
                });

            } catch (error) {
                console.error("Market subscription error:", error);

                callback?.({
                    success: false,
                    message: "Unable to subscribe to market",
                });
            }
        });

        socket.on('market:unsubscribe', async (symbol: string, ack) => {
            const callback = typeof ack === "function" ? ack : undefined;
            if (subscriptions("market")) {
                return callback?.({ success: false, message: "Too many market requests" });
            }
            try {
                if(typeof symbol !== 'string' || !symbol.trim()) {
                    return callback?.({
                        success: false,
                        message: "Trading pair symbol is required",
                    });
                }

                const normalizedSymbol = symbol.trim().toUpperCase();
                const room = `market:${normalizedSymbol}`

                await socket.leave(room)

                callback?.({
                    success: true,
                    message: `Unsubscribed from ${normalizedSymbol}`,
                });

            } catch (error) {
                console.error("Market unsubscription error:", error);

                callback?.({
                    success: false,
                    message: "Unable to unsubscribe from market",
                })
            }
        });

    });
    return io;
};

export const getIO = () => {
    if(!io) {
        throw new Error('Socket.IO has not been initialized')
    }

    return io
}
