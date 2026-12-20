import { findCandles, findTradesByTradingPair, findTradeByUser, findTickerDataByTradingPair } from "./trade.repository.js";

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
        trades: trades.map((trade) => {
        const isBuyer = trade.buyerId === userId;
    return {
        id: trade.id,
        symbol: trade.tradingPair.symbol,
        side: isBuyer ? "BUY" : "SELL",
        role: isBuyer ? trade.buyerRole : trade.sellerRole,
        price: trade.price.toString(),
        quantity: trade.quantity.toString(),
        quoteQuantity: trade.quoteQuantity.toString(),
        fee: {
            asset: isBuyer
                ? trade.tradingPair.baseAsset.symbol
                : trade.tradingPair.quoteAsset.symbol,
            amount: (
                isBuyer ? trade.buyerFee : trade.sellerFee
            )?.toString() ?? null,
        },
        createdAt: trade.createdAt,
    };
    }),
};
};

export async function getMarketTicker(symbol: string) {
    const { lastTradeAt: _time, ...ticker } = await getTimedTicker(symbol);
    return ticker;
}

export const getTimedTicker = async (
    symbol: string
) => {
    const normalizedSymbol = symbol.trim().toUpperCase();

    if(!normalizedSymbol) {
        throw new Error("Trading Pair symbol is required");
    }
    const tradingPair = await getActiveTradingPairBySymbol(
        normalizedSymbol
    );

    if(!tradingPair) {
        throw new Error("Trading pair not found");
    }

    const startTime = new Date(Date.now() - 24 * 60 * 60 * 1000);

    const {
        latestTrade,
        firstTrade,
        statistics,
    } = await findTickerDataByTradingPair(
        tradingPair.id,
        startTime
    );

    if(!latestTrade){
        return {
            symbol: tradingPair.symbol,
            lastPrice: null,
            lastTradeAt: null,
            priceChange: null,
            priceChangePercent: null,
            highPrice: null,
            lowPrice: null,
            volume: "0",
            quoteVolume: "0",
        };
    }

    const lastPrice = latestTrade.price;

    const priceChange = firstTrade ? lastPrice.sub(firstTrade.price) : null;

    const priceChangePercent = 
    firstTrade && !firstTrade.price.isZero() ? priceChange!.div(firstTrade.price).mul(100) : null;

    return {
        symbol: tradingPair.symbol,
        lastPrice: lastPrice.toString(),
        lastTradeAt: latestTrade.createdAt.toISOString(),
        priceChange: priceChange?.toString() ?? null,
        priceChangePercent: priceChangePercent?.toString() ?? null,
        highPrice: statistics?._max.price?.toString() ?? null,
        lowPrice: statistics?._min.price?.toString() ?? null,

        volume: statistics?._sum.quantity?.toString() ?? "0",
        quoteVolume: statistics?._sum.quoteQuantity?.toString() ?? "0",
    };
};
const candleSeconds = new Map([
    ["1m", 60], ["5m", 300], ["15m", 900], ["1H", 3600], ["4H", 14400], ["1D", 86400],
]);

export async function getCandles(symbol: string, interval: unknown, limit: unknown) {
    const seconds = typeof interval === "string" && candleSeconds.get(interval);
    if (!seconds || typeof limit !== "string" || !/^[1-9]\d{0,2}$/.test(limit) || Number(limit) > 500) {
        return { status: 400, message: "Use interval 1m, 5m, 15m, 1H, 4H or 1D and limit 1 to 500" };
    }
    const pair = await getActiveTradingPairBySymbol(symbol);
    if (!pair) return { status: 404, message: "Trading pair not found" };
    const candles = await findCandles(pair.id, seconds, Number(limit));
    return { status: 200, data: { symbol: pair.symbol, interval, candles } };
}
