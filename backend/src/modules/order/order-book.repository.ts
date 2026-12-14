import { Prisma } from "../../generated/prisma/client.js";


export const findMatchingSellOrders = async (
    tx: Prisma.TransactionClient,
    tradingPairId: string,
    buyPrice: Prisma.Decimal,
    incomingUserId: string,
) => {
    // return await tx.order.findMany({
    //     where: {
    //         tradingPairId,
    //         side: "SELL",
    //         status: {
    //             in: ["OPEN", "PARTIALLY_FILLED"],
    //         },
    //         price: {
    //             lte: buyPrice,
    //         },
    //         userId: {
    //             not: incomingUserId,
    //         },
    //     },
    //     orderBy: [
    //         {
    //             price: "asc",
    //         },
    //         {
    //             createdAt: "asc",
    //         },
    //         {
    //             id: "asc",
    //         },
    //     ],
    // })
    return await tx.$queryRaw<Prisma.OrderGetPayload<{}>[]>`
        SELECT *
        FROM  "Order"
        WHERE "tradingPairId" = ${tradingPairId}
          AND "side" = 'SELL'
          AND "status" IN ('OPEN', 'PARTIALLY_FILLED')
          AND "price" <= ${buyPrice}
          AND "userId" <> ${incomingUserId}
        ORDER BY
           "price" ASC,
           "createdAt" ASC,
           "id"  ASC
        FOR UPDATE
        `;
};

export const findMatchingBuyOrders = async (
    tx: Prisma.TransactionClient,
    tradingPairId: string,
    sellPrice: Prisma.Decimal,
    incomingUserId: string,
) => {
    return await tx.$queryRaw<Prisma.OrderGetPayload<{}>[]>`
        SELECT *
        FROM  "Order"
        WHERE "tradingPairId" = ${tradingPairId}
          AND "side"  = 'BUY'
          AND "status" IN ('OPEN', 'PARTIALLY_FILLED')
          AND "price"  >= ${sellPrice}
          AND "userId" <> ${incomingUserId}
        ORDER BY
          "price" DESC,
          "createdAt" ASC,
          "id" ASC
        FOR UPDATE
    `;
};

export const findMarketBuyOrders = async (
    tx: Prisma.TransactionClient,
    tradingPairId: string,
    incomingUserId: string,
) => {
    return await tx.$queryRaw<Prisma.OrderGetPayload<{}>[]>`
    SELECT *
    FROM "Order"
    WHERE "tradingPairId" = ${tradingPairId}
      AND "side" = 'SELL'
      AND "type"  = 'LIMIT'
      AND "status" IN ('OPEN', 'PARTIALLY_FILLED')
      AND "price"  IS NOT NULL
      AND "userId" <> ${incomingUserId}
    ORDER BY
      "price" ASC,
      "createdAt" ASC,
      "id" ASC
    FOR UPDATE
    `
}

export const findMarketSellOrders = async (
    tx: Prisma.TransactionClient,
    tradingPairId: string,
    incomingUserId: string,
) => {
    return await tx.$queryRaw<Prisma.OrderGetPayload<{}>[]>`
    SELECT *
    FROM "Order"
    WHERE "tradingPairId" = ${tradingPairId}
      AND "side" = 'BUY'
      AND "type" = 'LIMIT'
      AND "status" IN ('OPEN', 'PARTIALLY_FILLED')
      AND "price"  IS NOT NULL
      AND "userId" <> ${incomingUserId}
    ORDER BY
        "price" DESC,
        "createdAt" ASC,
        "id" ASC
    FOR UPDATE
    `;
};


export const lockTradingPair = async (
    tx: Prisma.TransactionClient,
    tradingPairId: string,
) => {
    const result = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id"
        FROM "TradingPair"
        WHERE "id" = ${tradingPairId}
        FOR UPDATE
    `;

    if (result.length === 0) {
        throw new Error("TRADING_PAIR_NOT_FOUND");
    }
};
