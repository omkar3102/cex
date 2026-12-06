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

    let incomingRemaining = incomingOrder.quantity.sub(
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

        const restingRemaining = restingOrder.quantity.sub(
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
        const executedQuantity = Prisma.Decimal.min(
            incomingRemaining,
            restingRemaining
        );

        //The resting order determines execution price
        const executionPrice = restingOrder.price;

        const quoteQuantity = executedQuantity.mul(
            executionPrice
        )
        .toDecimalPlaces(
            quoteAssetDecimals,
            Prisma.Decimal.ROUND_DOWN
        );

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

