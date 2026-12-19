import type { Prisma } from "../../generated/prisma/client.js";
import { FinancialDecimal } from "../matching-engine/financial-decimal.js";

import {
    findActiveOrdersForOrderBook
} from "./order.repository.js";

import {
    getActiveTradingPairBySymbol
} from "../trading-pair/trading-pair-service.js";


export const getOrderBook = async (
    symbol: string,
    depth: number = 20
) => {
    const tradingPair = await getActiveTradingPairBySymbol(symbol);

    if(!tradingPair) {
        throw new Error("Trading pair not found");
    }

    const bids = new Map<string, Prisma.Decimal>();
    const asks = new Map<string, Prisma.Decimal>();
    
    const orders = await findActiveOrdersForOrderBook(
        tradingPair.id
    );

    for(const order of orders) {
        if(!order.price) continue;

        const remainingQuantity = new FinancialDecimal(order.quantity).minus(
            order.filledQuantity
        );

        if(remainingQuantity.lte(0)) continue;

        const price = order.price.toFixed(
            tradingPair.priceDecimals
        );

        const targetMap = order.side === "BUY" ? bids : asks;

        const existingQuantity = targetMap.get(price) ?? new FinancialDecimal(0);

        targetMap.set(
            price,
            existingQuantity.plus(remainingQuantity)
        );
    }

    const formatLevels = (
        levels: Map<string, Prisma.Decimal>,
        descending: boolean
    ) => {
        return Array.from(levels.entries())
               .map(([price, quantity]) => ({
                price,
                quantity: quantity.toFixed(
                    tradingPair.quantityDecimal
                )
               }))
               .sort((a, b) => {
                const priceA = new FinancialDecimal(a.price);
                const priceB = new FinancialDecimal(b.price);

                return descending 
                       ? priceB.comparedTo(priceA)
                       : priceA.comparedTo(priceB);
               })
               .slice(0, depth);

    };

    return {
        symbol: tradingPair.symbol,
        bids: formatLevels(bids, true),
        asks: formatLevels(asks, false)
    }
}