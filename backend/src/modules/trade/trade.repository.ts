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
                    symbol: true
                },
            },
        }
    })
}