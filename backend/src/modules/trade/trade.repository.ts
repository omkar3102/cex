import { prisma } from "../../db/prisma.js";

export const findTradesByTradingPair = async (
    tradingPairId: string,
    limit: number = 50
) => {
    return prisma.trade.findMany({
        where: {
            tradingPairId,
        },
        orderBy: { executionSequence: "desc" },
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
        orderBy: { executionSequence: "desc" },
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
            orderBy: { executionSequence: "desc" },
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
            orderBy: { executionSequence: "asc" },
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
type Candle = {
    time: number;
    open: string;
    high: string;
    low: string;
    close: string;
    volume: string;
};

export function findCandles(pairId: string, seconds: number, limit: number) {
    // createdAt is UTC timestamp(3). Sequence decides execution order within each bucket.
    return prisma.$queryRaw<Candle[]>`
        WITH buckets AS (
            SELECT date_bin(${seconds}::int * interval '1 second', "createdAt",
                            timestamp '1970-01-01') AS bucket,
                   min("executionSequence") AS first_seq, max("executionSequence") AS last_seq,
                   max(price) AS high, min(price) AS low, sum(quantity) AS volume
            FROM "Trade"
            WHERE "tradingPairId" = ${pairId}
            GROUP BY 1
            ORDER BY 1 DESC
            LIMIT ${limit}
        )
        SELECT extract(epoch FROM b.bucket)::float8 AS time,
               trim_scale(first_fill.price)::text AS open,
               trim_scale(b.high)::text AS high, trim_scale(b.low)::text AS low,
               trim_scale(last_fill.price)::text AS close,
               trim_scale(b.volume)::text AS volume
        FROM buckets b
        JOIN "Trade" first_fill ON first_fill."executionSequence" = b.first_seq
        JOIN "Trade" last_fill ON last_fill."executionSequence" = b.last_seq
        ORDER BY b.bucket
    `;
}
