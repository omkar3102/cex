import { Server } from "socket.io";
import type {Server as HttpServer } from 'node:http'
import { getActiveTradingPairBySymbol } from "../modules/trading-pair/trading-pair-service.js";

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
