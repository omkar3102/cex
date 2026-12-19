import { notifyAccount } from "../../socket/account.js";
import { FinancialDecimal, calculateQuoteQuantity } from "../matching-engine/financial-decimal.js";
import { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../db/prisma.js";

import { getActiveTradingPairBySymbol } from "../trading-pair/trading-pair-service.js";

import { lockFunds, unlockFunds } from "../ledger/ledger.repository.js";

import { createOrder, findOrderByIdempotencyKey, findOrderById, findUserOrders, markOrderCancelled } from "./order.repository.js";

import { findMarketBuyOrders, findMarketSellOrders, findMatchingBuyOrders, findMatchingSellOrders, lockTradingPair } from "./order-book.repository.js";

import { calculateMarketMatches, calculateMatches } from "../matching-engine/matching-engine.service.js";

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
    quoteAmount?: unknown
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
    // if(
    //     typeof type !== "string" ||
    //     type.trim().toUpperCase() !== "LIMIT"
    // ) {
    //     throw new OrderError("Only LIMIT orders are currently supported",
    //     400
    //     );
    // };

    // const normalizedType = "LIMIT";

    if (
        typeof type !== "string" ||
        !["LIMIT", "MARKET"].includes(type.trim().toUpperCase())
    ) {
        throw new OrderError("Invalid order type", 400);
    }

    const normalizedType = type.trim().toUpperCase();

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
    // const normalizedPrice = normalizeOrderAmount(
    //     price,
    //     tradingPair.priceDecimals,
    //     "Price"
    // );

    // const normalizedQuantity = normalizeOrderAmount(
    //     quantity,
    //     tradingPair.quantityDecimal,
    //     "Quantity"
    // )
    let normalizedPrice: string | null = null;
    let normalizedQuantity: string | null = null;
    let normalizedQuoteAmount: string | null = null;

    if(normalizedType === "LIMIT") {
        if(quoteAmount !== undefined && quoteAmount !== null) {
            throw new OrderError(
                "quoteAmount is not allowed for LIMIT orders",
                400
            );
        }

        normalizedPrice = normalizeOrderAmount(
            price,
            tradingPair.priceDecimals,
            "Price"
        );

        normalizedQuantity = normalizeOrderAmount(
            quantity,
            tradingPair.quantityDecimal,
            "Quantity"
        );
    } else if(normalizedType === "MARKET") {

        if(normalizedSide === "BUY") {
            if (
                (price !== undefined && price !== null) ||
                (quantity !== undefined && quantity !== null)
             ) {
                throw new OrderError(
                    "MARKET BUY requires quoteAmount, not price or quantity",
                    400
                );
             }

             normalizedQuoteAmount = normalizeOrderAmount(
                quoteAmount,
                tradingPair.quoteAsset.decimals,
                "Quote amount"
             );
        } else {
            if (
                (price !== undefined && price !== null) ||
                (quoteAmount !== undefined && quoteAmount !== null)
            ) {
                throw new OrderError(
                    "MARKET SELL requires quantity, not price or quoteAmount",
                    400
                )
            }

            normalizedQuantity = normalizeOrderAmount(
                quantity,
                tradingPair.quantityDecimal,
                "Quantity"
            )
        }
    }

    const assetToLock =
          normalizedSide === "BUY"
               ? tradingPair.quoteAsset.symbol
               : tradingPair.baseAsset.symbol;

    //BUY: Lock quote asset (price * quantity)
    //SELL: Lock base asset (quantity)

    let requiredAmount: string;

    if(normalizedType === "LIMIT" && normalizedSide === "BUY") {
        if(!normalizedPrice || !normalizedQuantity) {
            throw new Error("LIMIT_BUY_VALUES_REQUIRED")
        }

        const calculatedAmount = new FinancialDecimal(normalizedPrice)
            .mul(new FinancialDecimal(normalizedQuantity));

        //Round up to quote asset precision to avoid under-locking
        requiredAmount = calculatedAmount.toDecimalPlaces(
            tradingPair.quoteAsset.decimals,
            Prisma.Decimal.ROUND_UP
        )
        .toFixed(tradingPair.quoteAsset.decimals);
    } else if(normalizedType === "LIMIT" && normalizedSide === "SELL") {
        if(!normalizedQuantity) {
            throw new Error("LIMIT_SELL_QUANTITY_REQUIRED");
        }

        requiredAmount = normalizedQuantity;
    } else if (normalizedType === "MARKET" && normalizedSide === "BUY") {
        if(!normalizedQuoteAmount) {
            throw new Error("MARKET_BUY_QUOTE_AMOUNT_REQUIRED");
        }

        requiredAmount = normalizedQuoteAmount;
    }
    else {
        if (!normalizedQuantity) {
            throw new Error("MARKET_SELL_QUANTITY_REQUIRED");
        }

        requiredAmount = normalizedQuantity
    }

    const findOrderReplay = async (tx: Prisma.TransactionClient) => {
        const existingOrder = await findOrderByIdempotencyKey(tx, normalizedKey);
        if (!existingOrder) return null;

        const conflict = () => new OrderError(
            "Idempotency key has already been used for a different order",
            409
        );
        if (
            existingOrder.userId !== userId ||
            existingOrder.tradingPairId !== tradingPair.id ||
            existingOrder.side !== normalizedSide ||
            existingOrder.type !== normalizedType
        ) {
            throw conflict();
        }

        if (normalizedType === "LIMIT") {
            if (!existingOrder.price?.eq(normalizedPrice!) || !existingOrder.quantity.eq(normalizedQuantity!)) {
                throw conflict();
            }
        } else if (normalizedSide === "BUY") {
            let originalBudget = existingOrder.quoteAmount;
            if (originalBudget === null) {
                // Older MARKET BUY orders did not store quoteAmount. The original
                // LOCK records the full request budget even after settlement.
                const lock = await tx.ledgerEntry.findUnique({
                    where: { idempotencyKey: normalizedKey },
                    include: { wallet: true },
                });
                if (
                    lock?.type !== "LOCK" ||
                    lock.referenceType !== "ORDER" ||
                    lock.referenceId !== existingOrder.id ||
                    lock.wallet.userId !== userId ||
                    lock.wallet.assetId !== tradingPair.quoteAsset.id ||
                    !lock.lockedDelta.eq(normalizedQuoteAmount!) ||
                    !lock.availableDelta.eq("-" + normalizedQuoteAmount!)
                ) {
                    throw conflict();
                }
                originalBudget = lock.lockedDelta;
            }
            if (!originalBudget.eq(normalizedQuoteAmount!)) throw conflict();
        } else if (!existingOrder.quantity.eq(normalizedQuantity!)) {
            throw conflict();
        }

        return {
            order: existingOrder,
            executedTrades: [],
            alreadyProcessed: true,
        };
    };

    try {
        const result = await prisma.$transaction(async (tx) => {
            await lockTradingPair(tx, tradingPair.id);
            const replay = await findOrderReplay(tx);
            if (replay) return replay;

            // Honor historical retries before enforcing the minimum on new orders.
            // Reservation rounds up, but a fill must survive settlement rounding down.
            if (normalizedType === "LIMIT") {
                const { decimals, symbol } = tradingPair.quoteAsset;
                const quote = calculateQuoteQuantity(
                    new FinancialDecimal(normalizedPrice!),
                    new FinancialDecimal(normalizedQuantity!),
                    decimals
                );
                if (quote.isZero()) {
                    const minimum = new FinancialDecimal(10).pow(-decimals).toFixed(decimals);
                    throw new OrderError(
                        `Limit order value must be at least ${minimum} ${symbol}`, 400
                    );
                }
            }

            // Create order first to obtain its ID
            const order = await createOrder(tx, {
                userId,
                tradingPairId: tradingPair.id,
                side: normalizedSide,
                type: normalizedType,
                status: "OPEN",
                price: normalizedPrice,
                quantity: normalizedQuantity ?? "0",
                quoteAmount: normalizedQuoteAmount,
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
            // if(!order.price) {
            //     throw new OrderError("Order price is required", 400);
            // }

            // //2. Retrieve compatible resting orders
            // const restingOrders =
            //       normalizedSide === "BUY"
            //       ? await findMatchingSellOrders(
            //         tx,
            //         tradingPair.id,
            //         order.price,
            //         userId,
            //       )
            //       : await findMatchingBuyOrders(
            //         tx,
            //         tradingPair.id,
            //         order.price,
            //         userId,
            //       );

            // //3. Calculate planned matches
            // const plannedMatches = calculateMatches(
            //     order,
            //     restingOrders,
            //     tradingPair.quoteAsset.decimals
            // );
            let plannedMatches: ReturnType<typeof calculateMatches>;

            if (normalizedType === "LIMIT") {

                if (!order.price) {
                    throw new OrderError("Order price is required", 400);
                }

                // Retrieve compatible LIMIT orders
                const restingOrders =
                    normalizedSide === "BUY"
                        ? await findMatchingSellOrders(
                            tx,
                            tradingPair.id,
                            order.price,
                            userId
                        )
                        : await findMatchingBuyOrders(
                            tx,
                            tradingPair.id,
                            order.price,
                            userId
                        );

                plannedMatches = calculateMatches(
                    order,
                    restingOrders,
                    tradingPair.quoteAsset.decimals
                );

            } else if (normalizedType === "MARKET" && normalizedSide === "BUY") {

                // Fetch eligible SELL LIMIT orders
                const restingOrders = await findMarketBuyOrders(
                    tx,
                    tradingPair.id,
                    userId
                );

                plannedMatches = calculateMarketMatches(
                    order,
                    restingOrders,
                    tradingPair.quoteAsset.decimals,
                    tradingPair.quantityDecimal,
                    new FinancialDecimal(normalizedQuoteAmount!)
                );

                // Market BUY quantity = total executable base quantity
                const executableQuantity = plannedMatches.reduce(
                    (total, match) => total.add(match.quantity),
                    new FinancialDecimal(0)
                );

                await tx.order.update({
                    where: { id: order.id },
                    data: { quantity: executableQuantity },
                });

            } else {

                // MARKET SELL: fetch eligible BUY LIMIT orders
                const restingOrders = await findMarketSellOrders(
                    tx,
                    tradingPair.id,
                    userId
                );

                plannedMatches = calculateMarketMatches(
                    order,
                    restingOrders,
                    tradingPair.quoteAsset.decimals,
                    tradingPair.quantityDecimal
                );
            }

            //4. Execute the planned matches
            const executedTrades = await executePlannedMatches(
                tx,
                plannedMatches,
                tradingPair.quoteAsset.decimals
            );

            //Handle unused funds for MARKET orders
            if(normalizedType === "MARKET") {

                if(normalizedSide === "BUY") {

                    //Calculate total quote amount actually spent
                    const totalSpent = executedTrades.reduce(
                        (total, trade) => total.add(trade.quoteQuantity),
                        new FinancialDecimal(0)
                    );

                    const quoteBudget = new FinancialDecimal(normalizedQuoteAmount!);

                    //Calculate unused quote budget
                    const remainingBudget = quoteBudget.sub(totalSpent);

                    if(remainingBudget.isNegative()) {
                        throw new Error("MARKET_BUY_BUDGET_EXCEEDED");
                    }

                    //Refund unused quote funds
                    if(remainingBudget.gt(0)) {
                        await unlockFunds(
                            tx,
                            userId,
                            tradingPair.quoteAsset.symbol,
                            remainingBudget.toFixed(tradingPair.quoteAsset.decimals),
                            `${normalizedKey}:MARKET_REFUND`,
                            order.id
                        )
                    }

                    //If the entire budget was not consumed, expire the order
                    await tx.order.update({
                        where: {
                            id: order.id,
                        },
                        data: {
                            status: remainingBudget.gt(0) ? "EXPIRED" : "FILLED",
                        },
                    });
                } else {
                    //MARKET SELL: calculate  remaining base quantity
                    const totalSold = executedTrades.reduce(
                        (total, trade) => total.add(trade.quantity),
                        new FinancialDecimal(0)
                    );

                    const requestedQuantity = new FinancialDecimal(normalizedQuantity!);

                    const remainingQuantity = requestedQuantity.sub(totalSold);

                    if(remainingQuantity.isNegative()) {
                        throw new Error("MARKET_SELL_QUANTITY_EXCEEDED");
                    }

                    //Refund unused base asset
                    if(remainingQuantity.gt(0)) {
                        await unlockFunds(
                            tx,
                            userId,
                            tradingPair.baseAsset.symbol,
                            remainingQuantity.toFixed(tradingPair.baseAsset.decimals),
                            `${normalizedKey}:MARKET_REFUND`,
                            order.id
                        )
                    }

                    //Expire partially filled or unfilled market orders
                    await tx.order.update({
                        where: {
                            id: order.id,
                        },
                        data: {
                            status: remainingQuantity.gt(0) ? "EXPIRED" : "FILLED",
                        },
                    });
                }
            }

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
        }).catch(async (error: unknown) => {
            if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
                // A different pair can commit the same key after our initial read.
                // Check the committed record after the losing transaction rolls back.
                const replay = await findOrderReplay(prisma);
                if (replay) return replay;
                const ledgerEntry = await prisma.ledgerEntry.findUnique({
                    where: { idempotencyKey: normalizedKey },
                    select: { id: true },
                });
                if (ledgerEntry) throw new Error("IDEMPOTENCY_KEY_REUSED");
            }
            throw error;
        });

        //Broadcast only for newly processed orders
        if(!result.alreadyProcessed) {
            notifyAccount(userId, { kind: "order", symbol: normalizedSymbol, side: result.order.side, status: result.order.status });
            for (const trade of result.executedTrades) {
                const fill = { kind: "fill", symbol: normalizedSymbol,
                    quantity: trade.quantity.toFixed(), price: trade.price.toFixed() } as const;
                notifyAccount(trade.buyerId, { ...fill, side: "BUY" });
                notifyAccount(trade.sellerId, { ...fill, side: "SELL" });
            }
            try {


                const orderBook = await getOrderBook(normalizedSymbol);
                getIO().to(`market:${normalizedSymbol}`).emit("market:orderbook", orderBook);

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
        openOnly = false,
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
        parsedCursor,
        openOnly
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

            const remainingQuantity = new FinancialDecimal(order.quantity).sub(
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
                const originalReservation = new FinancialDecimal(order.price)
                    .mul(order.quantity)
                    .toDecimalPlaces(
                        order.tradingPair.quoteAsset.decimals,
                        Prisma.Decimal.ROUND_UP
                    );

                //Quote amount already consumed by executed trades
                const consumedReservation = new FinancialDecimal(order.price)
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
            notifyAccount(userId, { kind: "order", symbol: result.symbol, side: result.order.side, status: result.order.status });
            try {
                const orderBook = await getOrderBook(result.symbol);

                getIO()
                    .to(`market:${result.symbol}`)
                    .emit("market:orderbook", orderBook);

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
