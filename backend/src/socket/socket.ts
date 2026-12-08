import { Server } from "socket.io";
import type {Server as HttpServer } from 'node:http'
import { getActiveTradingPairBySymbol } from "../modules/trading-pair/trading-pair-service.js";
import { getOrderBook } from "../modules/order/order-book.service.js";
import { getMarketTicker } from "../modules/trade/trade.service.js";

let io: Server;

export const initializeSocket = (httpServer: HttpServer) => {
    io = new Server(httpServer, {
        cors: {
            origin: process.env.FRONTEND_URL,
            credentials: true
        },
    });

    io.on('connection', (socket) => {
        console.log(`Socket connected: ${socket.id}`);

        socket.on('market:subscribe', async (symbol: string, callback) => {
            console.log("market:subscribe event received");
            console.log("Received symbol:", symbol);

            try {
                if (typeof symbol !== 'string' || !symbol.trim()) {
                    return callback?.({
                        success: false,
                        message: 'Trading pair symbol is required',
                    });
                }

                const normalizedSymbol = symbol.trim().toUpperCase();

                console.log("Normalized symbol:", normalizedSymbol);

                const tradingPair = await getActiveTradingPairBySymbol(normalizedSymbol);

                console.log("Trading pair found:", !!tradingPair);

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
                console.log(`Initial order book snapshot sent to ${socket.id}`
                );

                //Send initial ticker snapshot
                const ticker = await getMarketTicker(tradingPair.symbol);

                socket.emit("market:ticker", {
                    symbol: tradingPair.symbol,
                    ticker,
                });
                
                console.log(`Initial ticker snapshot sent to ${socket.id}`)
                console.log(
                    "Room members after subscription:",
                    io.sockets.adapter.rooms.get(room)?.size ?? 0
                );

                console.log("Socket joined room:", room);
                console.log("Socket rooms:", [...socket.rooms]);


                callback?.({
                    success: true,
                    message: `Subscribed to ${tradingPair.symbol}`,
                    data: {
                        symbol: tradingPair.symbol,
                        room,
                    }
                });

                console.log(`${socket.id} subscribed to ${room}`);

            } catch (error) {
                console.error("Market subscription error:", error);

                callback?.({
                    success: false,
                    message: "Unable to subscribe to market",
                });
            }
        });

        socket.on('market:unsubscribe', async (symbol: string, callback) => {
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

                        console.log(`${socket.id} unsubscribed from ${room}`);
                    } catch (error) {
                        console.error("Market unsubscription error:", error);

                        callback?.({
                            success: false,
                            message: "Unable to unsubscribe from market",
                        })
                    }
                });

                socket.on('disconnect', () => {
                    console.log(`Socket disconnected: ${socket.id}`);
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
