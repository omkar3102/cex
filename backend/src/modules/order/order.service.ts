import { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../db/prisma.js";

import { getActiveTradingPairBySymbol } from "../trading-pair/trading-pair-service.js";

import { lockFunds, unlockFunds } from "../ledger/ledger.repository.js";

import { createOrder, findOrderByIdempotencyKey, findOrderById, findUserOrders, markOrderCancelled } from "./order.repository.js";

import { findMatchingBuyOrders, findMatchingSellOrders, lockTradingPair } from "./order-book.repository.js";

import { calculateMatches } from "../matching-engine/matching-engine.service.js";

import { executePlannedMatches } from "../matching-engine/trade-execution.repository.js";

import { getIO } from "../../socket/socket.js";
import { getOrderBook } from "./order-book.service.js";
import { getMarketTicker } from "../trade/trade.service.js";

export class OrderError extends Error {
    constructor(
        message: string,
        public statusCode: number
    ) {
        super(message);
        this.name = "OrderError";
    }
}

const normalizeOrderAmount = (
    amount : unknown,
    maxDecimals: number,
    fieldName: string
): string  => {

    if(typeof amount !== "string") {
        throw new OrderError(
            `${fieldName} must be provided as a decimal string`,
            400
        );
    }

    const trimmedAmount = amount.trim();

    if(!/^\d+(\.\d+)?$/.test(trimmedAmount)){
        throw new OrderError(
            `Invalid ${fieldName}`,
            400
        );
    }

    const [integerPart = "", fractionalPart = ""] =
        trimmedAmount.split(".")

    const integer = integerPart.replace(/^0+(?=\d)/, "");
    const fraction = fractionalPart.replace(/0+$/, "");

    if(integer === "0" && fraction.length === 0) {
        throw new OrderError(
            `${fieldName} must be greater than zero`, 
             400
        )
    }

    if(integer.length > 18 || fraction.length > 18) {
        throw new OrderError(
            `${fieldName} exceeds supported precision`,
            400
        );
    }

    if(fraction.length > maxDecimals) {
        throw new OrderError(
            `Maximum decimal places allowed for ${fieldName}: ${maxDecimals}`,
             400
        )
    }

    return fraction.length > 0
        ? `${integer}.${fraction}` 
        : integer;
};

//place order
export const placeOrder = async (
    userId: string,
    symbol: unknown,
    side: unknown,
    type: unknown,
    price: unknown,
    quantity: unknown,
    idempotencyKey: unknown,
) => {
    //1. Validate authenticated user
    if(!userId) {
        throw new OrderError("Authentication required", 401);
    }

    //2. Validate and normalize trading pair symbol
    if(
        typeof symbol !== "string" ||
        !symbol.trim()
    ) {
        throw new OrderError("Trading pair symbol is required", 400);

    }

    const normalizedSymbol = symbol.trim().toUpperCase();

    //3. Validate order side
    if (typeof side !== "string" || !["BUY", "SELL"].includes(side.trim().toUpperCase())) {
        throw new OrderError("Invalid order side", 400);
    }

    const normalizedSide = side.trim().toUpperCase();

    //4. Validate order type
    if(
        typeof type !== "string" ||
        type.trim().toUpperCase() !== "LIMIT"
    ) {
        throw new OrderError("Only LIMIT orders are currently supported",
        400
        );
    };

    const normalizedType = "LIMIT";

    //5.Validate idempotency key
    if(typeof idempotencyKey !== "string" ||
        !/^[\x21-\x7E]{1,128}$/.test(idempotencyKey.trim())
    ) {
        throw new OrderError(
        "A valid Idempotency-Key header is required",
        400
        );
    }

    const normalizedKey = idempotencyKey.trim();

    //6.Find active trading pair
    const tradingPair = await getActiveTradingPairBySymbol(
        normalizedSymbol
    );

    if(!tradingPair) {
        throw new OrderError(
            "Trading pair not found or inactive",
            404        
        );
    }

    //Normalize price and quantity
    const normalizedPrice = normalizeOrderAmount(
        price,
        tradingPair.priceDecimals,
        "Price"
    );

    const normalizedQuantity = normalizeOrderAmount(
        quantity,
        tradingPair.quantityDecimal,
        "Quantity"
    )

    const assetToLock =
          normalizedSide === "BUY"
               ? tradingPair.quoteAsset.symbol
               : tradingPair.baseAsset.symbol;

    //BUY: Lock quote asset (price * quantity)
    //SELL: Lock base asset (quantity)

    let requiredAmount: string;

    if(normalizedSide === "BUY") {

        const calculatedAmount = new Prisma.Decimal(normalizedPrice)
            .mul(new Prisma.Decimal(normalizedQuantity));

        //Round up to quote asset precision to avoid under-locking
        requiredAmount = calculatedAmount.toDecimalPlaces(
            tradingPair.quoteAsset.decimals,
            Prisma.Decimal.ROUND_UP
        )
        .toFixed(tradingPair.quoteAsset.decimals);
    } else {
        requiredAmount = normalizedQuantity
    }

//9. Execute order creation and fund locking atomically
 // 9. Execute order creation and fund locking atomically
    try {

        const result = await prisma.$transaction(async (tx) => {


            //Serialize order processing for this trading pair
            await lockTradingPair(tx, tradingPair.id);

            // Check for an existing request
            const existingOrder = await findOrderByIdempotencyKey(
                tx,
                normalizedKey
            );

            if (existingOrder) {

                const sameRequest =
                    existingOrder.userId === userId &&
                    existingOrder.tradingPairId === tradingPair.id &&
                    existingOrder.side === normalizedSide &&
                    existingOrder.type === normalizedType &&
                    existingOrder.price?.eq(normalizedPrice) === true &&
                    existingOrder.quantity.eq(normalizedQuantity);

                if (!sameRequest) {
                    throw new OrderError(
                        "Idempotency key has already been used for a different order",
                        409
                    );
                }

                return {
                    order: existingOrder,
                    executedTrades: [],
                    alreadyProcessed: true,
                };
            }

            // Create order first to obtain its ID
            const order = await createOrder(tx, {
                userId,
                tradingPairId: tradingPair.id,
                side: normalizedSide,
                type: normalizedType,
                status: "OPEN",
                price: normalizedPrice,
                quantity: normalizedQuantity,
                idempotencyKey: normalizedKey,
            });

            // Lock required funds using the same transaction
            const lockResult = await lockFunds(
                tx,
                userId,
                assetToLock,
                requiredAmount,
                normalizedKey,
                order.id
            );

            if (!lockResult.wallet) {
                throw new OrderError("Wallet not found", 404);
            }

            //1. Ensure incoming order has a valid price
            if(!order.price) {
                throw new OrderError("Order price is required", 400);
            }

            //2. Retrieve compatible resting orders
            const restingOrders = 
                  normalizedSide === "BUY"
                  ? await findMatchingSellOrders(
                    tx,
                    tradingPair.id,
                    order.price,
                    userId,
                  ) 
                  : await findMatchingBuyOrders(
                    tx,
                    tradingPair.id,
                    order.price,
                    userId,
                  );

            //3. Calculate planned matches
            const plannedMatches = calculateMatches(
                order,
                restingOrders,
                tradingPair.quoteAsset.decimals
            );

            //4. Execute the planned matches
            const executedTrades = await executePlannedMatches(
                tx,
                plannedMatches
            );

            //5. Retrieve the latest incoming order state
            const updatedOrder = await tx.order.findUnique({
                where: {
                    id: order.id,
                }
            });

            if(!updatedOrder) {
                throw new Error("ORDER_NOT_FOUND_AFTER_EXECUTION")
            }

            return {
                order: updatedOrder,
                executedTrades,
                alreadyProcessed: false,
            };

        });

        //Broadcast only for newly processed orders
        if(!result.alreadyProcessed) {
            try {
                console.log("Starting order book broadcast...");
                console.log("Symbol:", normalizedSymbol);


                const orderBook = await getOrderBook(normalizedSymbol);

                console.log("Order book fetched:", orderBook);

                const io = getIO();

                console.log(
            "Connected sockets in room:",
            io.sockets.adapter.rooms.get(`market:${normalizedSymbol}`)?.size ?? 0
        );
                console.log("Broadcasting to:", `market:${normalizedSymbol}`);
                console.log("Room members:", getIO().sockets.adapter.rooms.get(
                    `market:${normalizedSymbol}`
                ));
            io.to(`market:${normalizedSymbol}`)
            .emit("market:orderbook", orderBook);



                console.log("Order book broadcast emitted successfully");
            } catch (error) {
                console.error('Failed to broadcast order book update: ', error);
            }
        }

        //Broadcast newly executed trades
        if(!result.alreadyProcessed && result.executedTrades.length > 0){
            try {
                const io = getIO();

                for(const trade of result.executedTrades) {
                    io.to(`market:${normalizedSymbol}`).emit(
                        "market:trade",
                        {
                            symbol: normalizedSymbol,
                            trade: {
                                id: trade.id,
                                price: trade.price.toString(),
                                quantity: trade.quantity.toString(),
                                quoteQuantity: trade.quoteQuantity.toString(),
                                executedAt: trade.createdAt,
                            },
                        }
                    );
                }

                console.log(`Broadcasted ${result.executedTrades.length} trade(s) for ${normalizedSymbol}`);
            } catch (error) {
                console.error("Failed to broadcast trades: ", error);
            }
        }

        //Broadcast updated market ticker
        if (!result.alreadyProcessed && result.executedTrades.length > 0) {
            try {
                const ticker = await getMarketTicker(normalizedSymbol);

                getIO()
                  .to(`market:${normalizedSymbol}`)
                  .emit("market:ticker", {
                    symbol: normalizedSymbol,
                    ticker,
                  });

                  console.log(`Ticker broadcasted for ${normalizedSymbol}`);
            } catch (error) {
                console.error("Failed to brodcast market ticker: ", error);
            }
        } 

        // 10. Return safe API response
        return {
            message: result.alreadyProcessed
                ? "Order already processed"
                : "Order placed successfully",

            order: {
                id: result.order.id,
                symbol: normalizedSymbol,
                side: result.order.side,
                type: result.order.type,
                status: result.order.status,
                price: result.order.price?.toString() ?? null,
                quantity: result.order.quantity.toString(),
                filledQuantity: result.order.filledQuantity.toString(),
                createdAt: result.order.createdAt,
            },

            trades: result.executedTrades.map((trade) => ({
                id: trade.id,
                price: trade.price.toString(),
                quantity: trade.quantity.toString(),
                quoteQuantity: trade.quoteQuantity.toString(),
                buyOrderId: trade.buyOrderId,
                sellOrderId: trade.sellOrderId,
            })),

            
            alreadyProcessed: result.alreadyProcessed,
        };

    } catch (error) {

        if (error instanceof OrderError) {
            throw error;
        }

        if (
            error instanceof Error &&
            error.message === "WALLET_NOT_FOUND"
        ) {
            throw new OrderError("Wallet not found", 404);
        }

        if (
            error instanceof Error &&
            error.message === "INSUFFICIENT_AVAILABLE_BALANCE"
        ) {
            throw new OrderError(
                "Insufficient available balance",
                400
            );
        }

        if (
            error instanceof Error &&
            error.message === "IDEMPOTENCY_KEY_REUSED"
        ) {
            throw new OrderError(
                "Idempotency key has already been used for a different operation",
                409
            );
        }

        throw error;
    }
}


// Get a single order belonging to the authenticated user

export const getUserOrder = async (
    userId: string,
    orderId: unknown,
) => {
    if(!userId) {
        throw new OrderError("Authentication required", 401);
    }
    if (
        typeof orderId !== "string" ||
        !orderId.trim()
    ) {
        throw new OrderError("Valid order Id is required", 400);

    }

    const order = await findOrderById(
        orderId.trim(),
        userId
    );

    if(!order) {
        throw new OrderError("Order not found", 404);
    }

    return order
};

    //Get authenticated user's order history
    export const getUserOrderHistory = async (
        userId: string,
        limit: unknown,
        cursor: unknown,
    ) => {
        if(!userId) {
            throw new OrderError("Authentication required", 401);
    }

    let parsedLimit = 20;

    if(limit !== undefined) {
        const value = String(limit);

        if(!/^\d+$/.test(value)) {
            throw new OrderError("Invalid limit" , 400);
        }

        parsedLimit = Number(value);

        if(
            !Number.isSafeInteger(parsedLimit) ||
             parsedLimit < 1 ||
             parsedLimit > 100
        ) {
            throw new OrderError(
                "Limit must between 1 and 100",
                400
            )
        }
    }

    let parsedCursor: string | undefined;

    if(cursor !== undefined) {
        if (
            typeof cursor !== "string" ||
            !cursor.trim()
        ) {
            throw new OrderError("Invalid cursor", 400);
        }

        parsedCursor = cursor.trim()
    }

    const orders = await findUserOrders(
        userId,
        parsedLimit,
        parsedCursor
    );

    const hasMore = orders.length > parsedLimit;

    if(hasMore) {
        orders.pop();
    }

    return {
        orders,
        pagination: {
            limit: parsedLimit,
            hasMore,
            nextCursor: hasMore
                ?  orders[orders.length - 1] ?.id ?? null : null,
        },
    };

};

export const cancelOrder = async (
    userId: string,
    orderId: string,
    idempotencyKey: string
) => {
    if (!userId) {
        throw new OrderError("Authentication required", 401);
    }

    if (
        typeof orderId !== "string" ||
        !orderId.trim()
    ) {
        throw new OrderError("Valid order ID is required", 400);
    }

    if (
        typeof idempotencyKey !== "string" ||
        !/^[\x21-\x7E]{1,128}$/.test(idempotencyKey.trim())
    ) {
        throw new OrderError(
            "A valid Idempotency-Key header is required",
            400
        );
    }

    const normalizedOrderId = orderId.trim();
    const normalizedKey = idempotencyKey.trim();

    try {
        const result = await prisma.$transaction(async (tx) => {

            const initialOrder = await tx.order.findFirst({
                where: {
                    id: normalizedOrderId,
                    userId, 
                },
                select: {
                    tradingPairId: true,
                },
            });
            
            if(!initialOrder) {
                throw new OrderError("Order not found", 404);
            }

            //2. Acquire the trading-pair lock
            await lockTradingPair(tx, initialOrder.tradingPairId);

            //3. Find the order and its trading pair
            const order = await tx.order.findFirst({
                where: {
                    id: normalizedOrderId,
                    userId
                },
                include: {
                    tradingPair: {
                        include: {
                            baseAsset: true,
                            quoteAsset: true
                        }
                    }
                }
            });

            if(!order) {
                throw new OrderError("Order not found", 404)
            }

            const remainingQuantity = order.quantity.sub(
                order.filledQuantity
            );

            if(remainingQuantity.lte(0)) {
                throw new OrderError("No remaining quantity to cancel", 404);
            }

            //3. Determine which asset must be unlocked
            const assetToUnlock =
                order.side === "BUY"
                ? order.tradingPair.quoteAsset.symbol
                : order.tradingPair.baseAsset.symbol

            let unlockAmount: string;

            if(order.side === "BUY") {
                if (!order.price) {
                    throw new OrderError(
                        "Order price is missing",
                        400
                    );
                }

                //Total quote amount originally reserved
                const originalReservation = order.price
                    .mul(order.quantity)
                    .toDecimalPlaces(
                        order.tradingPair.quoteAsset.decimals,
                        Prisma.Decimal.ROUND_UP
                    );

                //Quote amount already consumed by executed trades
                const consumedReservation = order.price
                     .mul(order.filledQuantity)
                     .toDecimalPlaces(
                        order.tradingPair.quoteAsset.decimals,
                        Prisma.Decimal.ROUND_UP
                     );
                
                //Unlock whatever remains reserved
                const remainingReservation = originalReservation.sub(
                    consumedReservation
                );

                if(remainingReservation.lt(0)) {
                    throw new OrderError("Invalid remaining reservation", 400);
                }

                unlockAmount = remainingReservation.toFixed(
                    order.tradingPair.quoteAsset.decimals
                );

                // Remaining quote amount = price * remaining quantity
                // const calculatedAmount = order.price.mul(
                //     remainingQuantity
                // );


                // unlockAmount = calculatedAmount.toDecimalPlaces(
                //     order.tradingPair.quoteAsset.decimals,
                //     Prisma.Decimal.ROUND_UP
                // )
                // .toFixed(
                //     order.tradingPair.quoteAsset.decimals
                // )
            } else {
                //SELL unlock remaining base asset quantity;
                unlockAmount = remainingQuantity.toString()
            }

            //4. Handle retry of an already completed cancellation
            if (order.status === "CANCELLED") {
                const existingEntry = await tx.ledgerEntry.findUnique({
                    where: {
                        idempotencyKey: normalizedKey,
                    },
                });

                if(!existingEntry) {
                    throw new OrderError(
                        "Order has already been cancelled",
                        409
                    );
                }

                const unlockResult = await unlockFunds(
                    tx,
                    userId,
                    assetToUnlock,
                    unlockAmount,
                    normalizedKey,
                    order.id
                );

                if(!unlockResult.alreadyProcessed) {
                    throw new OrderError(
                        "Cancellation could not be verified",
                        409
                    );
                }

                return {
                    order,
                    symbol: order.tradingPair.symbol,
                    alreadyProcessed: true,
                };
            }

            //5. Only OPEN or PARTIALLY_FILLED orders can be cancelled
            if(
                !["OPEN", "PARTIALLY_FILLED"].includes(order.status)
            ) {
                throw new OrderError("This order cannot be cancelled", 400)
            }

            //6. Updates order status conditionally
            const cancelledOrder = await markOrderCancelled(
                tx,
                order.id,
                userId
            );

            if(!cancelledOrder) {
                throw new OrderError(
                    "Order cannot be cancelled",
                    409
                );
            }

            //7. Unlock remaining funds in the same transaction
            const unlockResult = await unlockFunds(
                tx,
                userId,
                assetToUnlock,
                unlockAmount,
                normalizedKey,
                order.id
            );

            return {
                order: cancelledOrder,
                symbol: order.tradingPair.symbol,
                alreadyProcessed: unlockResult.alreadyProcessed
            };
        });

        if (!result.alreadyProcessed) {
            try {
                const orderBook = await getOrderBook(result.symbol);

                getIO()
                    .to(`market:${result.symbol}`)
                    .emit("market:orderbook", orderBook);

                console.log(
                    `Order book broadcast after cancellation: ${result.symbol}`
                );
            } catch (error) {
                console.error(
                    "Failed to broadcast order book after cancellation:",
                    error
                );
            }
        }

        return {
            message: result.alreadyProcessed ?
            "Order cancellation already processed"
            : "Order cancelled successfully",

            order: {
                id: result.order.id,
                status: result.order.status,
                side: result.order.side,
                type: result.order.type,
                quantity: result.order.quantity.toString(),
                filledQuantity: result.order.filledQuantity.toString()
            },

            alreadyProcessed: result.alreadyProcessed
        }
    } catch (error) {
        if (error instanceof OrderError) {
            throw error;
        }

        if (
            error instanceof Error &&
            error.message === "WALLET_NOT_FOUND"
        ) {
            throw new OrderError("Wallet not found", 404);
        }

        if (
            error instanceof Error &&
            error.message === "INSUFFICIENT_LOCKED_BALANCE"
        ) {
            throw new OrderError(
                "Insufficient locked balance",
                400
            );
        }

        if (
            error instanceof Error &&
            error.message === "IDEMPOTENCY_KEY_REUSED"
        ) {
            throw new OrderError(
                "Idempotency key has already been used for a different operation",
                409
            );
        }

        throw error;
    }
}
