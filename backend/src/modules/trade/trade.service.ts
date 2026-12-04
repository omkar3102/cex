import { findTradesByTradingPair, findTradeByUser } from "./trade.repository.js";

import {
    getActiveTradingPairBySymbol
} from "../trading-pair/trading-pair-service.js";

export const getTradeHistory  = async (
    symbol: string,
    limit: number = 50
) => {
    const normalizedSymbol = symbol.trim().toUpperCase();

    if(!normalizedSymbol) {
        throw new Error("Trading Pair symbol is required");
    }
    if(!Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new Error("Limit must be between 1 and 100");
    }

    const tradingPair = await getActiveTradingPairBySymbol(
        normalizedSymbol
    );

    if(!tradingPair) {
        throw new Error("Trading Pair not found");
    }

    const trades = await findTradesByTradingPair(
        tradingPair.id,
        limit
    );

    return {
        symbol: tradingPair.symbol,
        trades
    };
}

export const getUserTradeHistory = async (
    userId: string,
    limit: number = 50
) => {
    if(!userId) {
        throw new Error("User ID is required");
    }

    if(!Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new Error("Limit must between 1 and 100")
    }

    const trades = await findTradeByUser(userId, limit);

    return {
        trades: trades.map((trade) => ({
            id: trade.id,
            symbol: trade.tradingPair.symbol,
            side: trade.buyerId === userId ? "BUY" : "SELL",
            price: trade.price.toString(),
            quantity: trade.quantity.toString(),
            quoteQuantity: trade.quoteQuantity.toString(),
            createdAt: trade.createdAt,
        })),
    }
}