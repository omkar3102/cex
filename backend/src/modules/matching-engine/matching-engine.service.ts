import { FinancialDecimal, calculateQuoteQuantity } from "./financial-decimal.js";
import { Prisma } from "../../generated/prisma/client.js";


type MatchableOrder = {
    id: string,
    userId: string,
    side: string,
    price: Prisma.Decimal | null;
    quantity: Prisma.Decimal;
    filledQuantity: Prisma.Decimal;
};

export type PlannedMatch = {
    buyOrderId: string;
    sellOrderId: string;
    buyerId: string;
    sellerId: string;
    price: Prisma.Decimal;
    quantity: Prisma.Decimal;
    quoteQuantity: Prisma.Decimal;
    makeOrderId: string;
    takeOrderId: string;
};


export const calculateMatches =  (
    incomingOrder: MatchableOrder,
    restingOrders: MatchableOrder[],
    quoteAssetDecimals: number,
): PlannedMatch[] => {

    if(!Number.isInteger(quoteAssetDecimals) ||
        quoteAssetDecimals < 0 ||
        quoteAssetDecimals > 18) {
            throw new Error("INVALID_QUOTE_ASSET_PRECISION");
        }
    
        if(
            incomingOrder.side !== "BUY" &&
            incomingOrder.side !== "SELL"
        ) {
            throw new Error("INVALID_ORDER_SIDE");
        }

    if(!incomingOrder.price) {
        throw new Error("LIMIT_ORDER_PRICE_REQUIRED");
    }
    

    const matches: PlannedMatch[] = [];

    let incomingRemaining = new FinancialDecimal(incomingOrder.quantity).sub(
        incomingOrder.filledQuantity
    );

    for(const restingOrder of restingOrders) {
        
        if (restingOrder.userId === incomingOrder.userId) {
            continue;
        }

        if (restingOrder.side === incomingOrder.side) {
            continue;
        }
        if (
            incomingOrder.side !== "BUY" &&
            incomingOrder.side !== "SELL"
        ) {
                throw new Error("INVALID_ORDER_SIDE");
        }   

        if(incomingRemaining.lte(0)) {
            break;
        }

        if(!restingOrder.price) {
            continue;
        }

        const restingRemaining = new FinancialDecimal(restingOrder.quantity).sub(
            restingOrder.filledQuantity,
        );

        if(restingRemaining.lte(0)) {
            continue;
        }

        //Defensive price-crossing validation
        const pricesCross =
              incomingOrder.side === "BUY"
              ? incomingOrder.price.gte(restingOrder.price)
              : incomingOrder.price.lte(restingOrder.price);;

        if(!pricesCross) {
            break;
        }

        //Calculate executable quantity
        const executedQuantity = FinancialDecimal.min(
            incomingRemaining,
            restingRemaining
        );

        //The resting order determines execution price
        const executionPrice = restingOrder.price;

        const quoteQuantity = calculateQuoteQuantity(executionPrice, executedQuantity, quoteAssetDecimals);
        if (quoteQuantity.lte(0)) continue;

        matches.push({
            buyOrderId: 
              incomingOrder.side === "BUY"
               ? incomingOrder.id
               : restingOrder.id,

            sellOrderId:
                incomingOrder.side === "SELL" 
                ? incomingOrder.id 
                : restingOrder.id,

            buyerId:
               incomingOrder.side === "BUY"
               ? incomingOrder.userId
               : restingOrder.userId,
            sellerId:
              incomingOrder.side === "SELL"
              ? incomingOrder.userId
              : restingOrder.userId, 

            price: executionPrice,
            quantity: executedQuantity,
            quoteQuantity,

            //Maker = resting order
            makeOrderId: restingOrder.id,

            //Taker = incoming order
            takeOrderId: incomingOrder.id,

        });

        incomingRemaining = incomingRemaining.sub(
            executedQuantity
        );
    }
    
    return matches;
}

export const calculateMarketMatches = (
    incomingOrder: MatchableOrder,
    restingOrders : MatchableOrder[],
    quoteAssetDecimals: number,
    quantityDecimals: number,
    quoteBudget?: Prisma.Decimal,
): PlannedMatch[] => {

    if(incomingOrder.side !== "BUY" && incomingOrder.side !== "SELL") {
        throw new Error("INVALID_ORDER_SIDE");
    }

    if(
        !Number.isInteger(quoteAssetDecimals) ||
        quoteAssetDecimals < 0 ||
        quoteAssetDecimals > 18
    ) {
        throw new Error("INVALID_QUOTE_ASSET_PRECISION");
    }

    if (
        !Number.isInteger(quantityDecimals) ||
        quantityDecimals < 0 ||
        quantityDecimals > 18
    ) {
        throw new Error("INVALID_QUANTITY_PRECISION");
    }

     if (incomingOrder.side === "BUY" && (!quoteBudget || quoteBudget.lte(0))) {
        throw new Error("INVALID_MARKET_BUY_QUOTE_BUDGET");
    }

    if (incomingOrder.side === "SELL" && quoteBudget !== undefined) {
        throw new Error("QUOTE_BUDGET_NOT_ALLOWED_FOR_MARKET_SELL");
    }

    const matches: PlannedMatch[] = [];

    let incomingRemaining = incomingOrder.side === "SELL"
        ? new FinancialDecimal(incomingOrder.quantity).sub(incomingOrder.filledQuantity)
        : new FinancialDecimal(0);

    let remainingBudget = new FinancialDecimal(quoteBudget ?? 0);

    for (const restingOrder of restingOrders){

        if (restingOrder.userId === incomingOrder.userId ) continue;
        if (restingOrder.side === incomingOrder.side ) continue;
        if (!restingOrder.price || restingOrder.price.lte(0)) continue;

        const restingRemaining = new FinancialDecimal(restingOrder.quantity).sub(
            restingOrder.filledQuantity
        )

        if (restingRemaining.lte(0)) continue;

        let executedQuantity: Prisma.Decimal;

        if (incomingOrder.side === "BUY") {

            const affordableQuantity = remainingBudget
            .div(restingOrder.price)
            .toDecimalPlaces(
                quantityDecimals, 
                Prisma.Decimal.ROUND_DOWN
            );

            executedQuantity = FinancialDecimal.min(
                restingRemaining,
                affordableQuantity
            );

        } else {

            executedQuantity =  FinancialDecimal.min(
                incomingRemaining,
                restingRemaining
            );
        }

        if(executedQuantity.lte(0)) break;

        const executionPrice = restingOrder.price;

        const quoteQuantity = calculateQuoteQuantity(executionPrice, executedQuantity, quoteAssetDecimals);
        
        if(quoteQuantity.lte(0)) continue;

        if(
            incomingOrder.side === "BUY" &&
            quoteQuantity.gt(remainingBudget)
        ) {
            throw new Error("MARKET_BUY_BUDGET_EXCEEDED");
        }

        matches.push({
            buyOrderId: incomingOrder.side === "BUY"
               ? incomingOrder.id
               : restingOrder.id,
            sellOrderId: incomingOrder.side === "SELL"
                ? incomingOrder.id
                : restingOrder.id,

            buyerId: incomingOrder.side === "BUY"
                ? incomingOrder.userId : restingOrder.userId,

            sellerId: incomingOrder.side === "SELL"
                   ? incomingOrder.userId
                   : restingOrder.userId,
            
            price: executionPrice,
            quantity: executedQuantity,
            quoteQuantity,

            makeOrderId: restingOrder.id,
            takeOrderId: incomingOrder.id,
        });

        if(incomingOrder.side === "BUY") {
            remainingBudget = remainingBudget.sub(quoteQuantity);
        } else {
            incomingRemaining = incomingRemaining.sub(executedQuantity);
        }
         if (
            incomingOrder.side === "BUY" &&
            remainingBudget.lte(0)
        ) {
            break;
        }

        if (
            incomingOrder.side === "SELL" &&
            incomingRemaining.lte(0)
        ) {
            break;
        }
    }

    return matches;

};

