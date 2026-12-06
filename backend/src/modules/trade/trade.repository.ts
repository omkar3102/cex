import { prisma } from "../../db/prisma.js";

export const findTradesByTradingPair = async (
    tradingPairId: string,
    limit: number = 50
) => {
    return prisma.trade.findMany({
        where: {
            tradingPairId,
        },
        orderBy: [
            {
                createdAt: "desc",
            },
            {
                id: "desc",
            },
        ],
        take: limit,
        select: {
            id: true,
            price: true,
            quantity: true,
            quoteQuantity: true,
            createdAt: true,
        },
    })
}

export const findTradeByUser = async (
    userId: string,
    limit: number = 50
) => {
    return prisma.trade.findMany({
        where: {
            OR:[
                { buyerId: userId },
                { sellerId: userId },
            ]
        },
        orderBy: [
            {
                createdAt: "desc",
            },
            {
                id: "desc"
            },
        ],
        take: limit,
        select: {
            id: true,
            buyerId: true,
            sellerId: true,
            price: true,
            quantity: true,
            quoteQuantity: true,
            createdAt: true,
            tradingPair: {
                select: {
                    symbol: true,
                    baseAsset: {
                        select: {
                            symbol: true,
                        }
                    },
                    quoteAsset: {
                        select: {
                            symbol: true,
                        }
                    }
                }
            },
            buyerRole: true,
            sellerRole: true,
            buyerFee: true,
            sellerFee: true,
        }
    })
}

export const findTickerDataByTradingPair = async (
    tradingPairId: string,
    startTime: Date,
) => {
    const [latestTrade, firstTrade, statistics] = await Promise.all([

        //Latest executed trade
        prisma.trade.findFirst({
            where: {
                tradingPairId,
            },
            orderBy: [
                { createdAt: "desc" },
                {id: "desc"},
            ],
            select: {
                price: true,
                createdAt: true,
            },
        }),

        //Earliest trade within the last 24 hours
        prisma.trade.findFirst({
            where: {
                tradingPairId,
                createdAt: {
                    gte: startTime,
                }
            },
            orderBy: [
                { createdAt: "asc" },
                {id: "asc"},
            ],
            select: {
                price: true,
            },
        }),

        //24 hour market statistics
        prisma.trade.aggregate({
            where: {
                tradingPairId,
                createdAt: {
                    gte: startTime,
                }
            },
            _sum: {
                quantity: true,
                quoteQuantity: true,
            },
            _max: {
                price: true,
            },
            _min: {
                price: true,
            },
        }),
    ]);

    return {
        latestTrade,
        firstTrade,
        statistics,
    }
}