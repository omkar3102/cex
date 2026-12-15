import { FinancialDecimal, calculateQuoteQuantity } from "./financial-decimal.js";
import { Prisma } from "../../generated/prisma/client.js";
import type { PlannedMatch } from "./matching-engine.service.js"
import { settleTrade } from "./settlement.repository.js";

export const executePlannedMatches = async (
    tx: Prisma.TransactionClient,
    plannedMatches: PlannedMatch[],
    quoteAssetDecimals: number
) => {
    const executedTrades = []

    for(const match of plannedMatches) {

        //1. Retrieve both orders
        const buyOrder = await tx.order.findUnique({
            where: {
                id: match.buyOrderId,
            },
        });

        const sellOrder = await tx.order.findUnique({
            where: {
                id: match.sellOrderId,
            }
        });

        if(!buyOrder || !sellOrder) {
            throw new Error("MATCH_ORDER_NOT_FOUND");
        }

        //2. Validate order relationships
        if (
            buyOrder.side !== "BUY" ||
            sellOrder.side !== "SELL" ||
            buyOrder.userId !== match.buyerId ||
            sellOrder.userId !== match.sellerId ||
            buyOrder.userId === sellOrder.userId ||
            buyOrder.tradingPairId !== sellOrder.tradingPairId
        ) {
            throw new Error("INVALID_MATCH_ORDERS");
        }

        if(
            !["OPEN", "PARTIALLY_FILLED"].includes(buyOrder.status) ||
            !["OPEN", "PARTIALLY_FILLED"].includes(sellOrder.status)
        ) {
            throw new Error("ORDER_NOT_EXECUTABLE");
        }

        //Validate maker and taker order identification
        const validateMakerTakerPair = 
        (
            match.makeOrderId === buyOrder.id &&
            match.takeOrderId === sellOrder.id
        ) ||
        (
            match.makeOrderId === sellOrder.id &&
            match.takeOrderId === buyOrder.id
        );

        if(!validateMakerTakerPair) {
            throw new Error("INVALID_MAKER_TAKER_ORDERS");
        }

        const buyerRole = 
              match.makeOrderId === buyOrder.id ? "MAKER" : "TAKER";

        const sellerRole = 
              match.makeOrderId === sellOrder.id ? "MAKER" : "TAKER"
        //3. Validate execution values
        if(
            match.quantity.lte(0) ||
            match.price.lte(0) ||
            match.quoteQuantity.lte(0) ||
            !match.quoteQuantity.eq(calculateQuoteQuantity(match.price, match.quantity, quoteAssetDecimals))
        ) {
            throw new Error("INVALID_TRADE_VALUES");
        }

        // if(
        //     !buyOrder.price ||
        //     !sellOrder.price ||
        //     buyOrder.price.lt(match.price) ||
        //     sellOrder.price.gt(match.price)
        // ) {
        //     throw new Error("TRADE_PRICE_OUT_OF_RANGE")
        // }
        if(
            !["LIMIT", "MARKET"].includes(buyOrder.type) ||
            !["LIMIT", "MARKET"].includes(sellOrder.type)
        ) {
            throw new Error("INVALID_ORDER_TYPE");
        }

        //Both orders cannot be MARKET orders
        //Market orders must consume resting LIMIT orders.
        if(
            buyOrder.type === "MARKET" &&
            sellOrder.type === "MARKET"
        ) {
            throw new Error("MARKET_TO_MARKET_MATCH_NOT_ALLOWED");
        }

        //LIMIT orders must have a price.
        //MARKET orders must not have a limit price
        if(
            (buyOrder.type === "LIMIT" && !buyOrder.price) ||
            (sellOrder.type === "LIMIT" && !sellOrder.price) ||
            (buyOrder.type === "MARKET" && buyOrder.price !== null) ||
            (sellOrder.type === "MARKET" && sellOrder.price !== null) ){
                throw new Error("INVALID_ORDER_PRICE");
            }

        if(
            (buyOrder.type === "LIMIT" &&
                (!buyOrder.price || buyOrder.price.lt(match.price))) || 
            (sellOrder.type === "LIMIT" && 
                (!sellOrder.price || sellOrder.price.gt(match.price)))
            ) {
                throw new Error("TRADE_PRICE_OUT_OF_RANGE");
            }

        //4. Calculate remaining quantities
        const buyRemaining = new FinancialDecimal(buyOrder.quantity).sub(
            buyOrder.filledQuantity
        );

        const sellRemaining = new FinancialDecimal(sellOrder.quantity).sub(
            sellOrder.filledQuantity
        );

        if(
            match.quantity.gt(buyRemaining) ||
            match.quantity.gt(sellRemaining)
        ) {
            throw new Error("TRADE_EXECUTES_REMAINING_QUANTITY");
        }

        //5. Calculate new filled quantities
        const newBuyFilled = new FinancialDecimal(buyOrder.filledQuantity).add(
            match.quantity
        )
         const newSellFilled = new FinancialDecimal(sellOrder.filledQuantity).add(
            match.quantity
        );

        // 6. Determine new order statuses
        const buyStatus = newBuyFilled.eq(buyOrder.quantity)
            ? "FILLED"
            : "PARTIALLY_FILLED";

        const sellStatus = newSellFilled.eq(sellOrder.quantity)
            ? "FILLED"
            : "PARTIALLY_FILLED";

        //7. Update BUY order conditionally
        const updatedBuy = await tx.order.updateMany({
            where: {
                id: buyOrder.id,
                status: {
                    in: ["OPEN", "PARTIALLY_FILLED"],
                },
                filledQuantity: buyOrder.filledQuantity
            },
            data: {
                filledQuantity: newBuyFilled,
                status: buyStatus,
            }
        });

        if(updatedBuy.count !== 1) {
            throw new Error("BUY_ORDER_UPDATE_FAILED");
        }

        //8. Update sell order conditionally
        const updatedSell = await tx.order.updateMany({
            where: {
                id: sellOrder.id,
                status: {
                    in: ["OPEN", "PARTIALLY_FILLED"],
                },
                filledQuantity: sellOrder.filledQuantity,
            },
            data: {
                filledQuantity: newSellFilled,
                status: sellStatus,
            },
        });

        if(updatedSell.count !== 1) {
            throw new Error("SELL_ORDER_UPDATE_FAILED");
        }

        //Create trade record
        const trade = await tx.trade.create({
            data: {
                tradingPairId: buyOrder.tradingPairId,
                buyOrderId: buyOrder.id,
                sellOrderId: sellOrder.id,
                buyerId: buyOrder.userId,
                sellerId: sellOrder.userId,
                price: match.price,
                quantity: match.quantity,
                quoteQuantity: match.quoteQuantity
            }
        });

        //Settle the trade within the same transaction
        await settleTrade(
            tx,
            trade.id,
            buyerRole,
            sellerRole
        );

        executedTrades.push(trade);
    }

    return executedTrades
}

