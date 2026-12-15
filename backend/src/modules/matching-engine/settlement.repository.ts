import { FinancialDecimal, calculateQuoteQuantity } from "./financial-decimal.js";
import { Prisma } from "../../generated/prisma/client.js";
import { calculateTradingFee } from "../fee/fee-wallet.service.js";
import { collectTradingFee } from "../fee/fee-wallet.repository.js";

export const findSettlementWallet = async (
    tx: Prisma.TransactionClient,
    userId: string,
    assetId: string

) => {
    const wallet = await tx.wallet.findUnique({
        where: {
            userId_assetId: {
                userId,
                assetId
            },
        },
    });

    if(!wallet) {
        throw new Error("SETTLEMENT_WALLET_NOT_FOUND");
    }

    return wallet;
}

type SettlementMovement = {
    walletId: string;
    availableDelta: Prisma.Decimal;
    lockedDelta: Prisma.Decimal;
    idempotencyKey: string;
    tradeId: string;
};

const applySettlementMovement = async (
    tx: Prisma.TransactionClient,
    movement: SettlementMovement
) => {
    const {
        walletId,
        availableDelta,
        lockedDelta,
        idempotencyKey,
        tradeId,
    } = movement;

    //1.Check idempotency
    const existingEntry = await tx.ledgerEntry.findUnique({
        where:  { idempotencyKey },
    });

    if(existingEntry) {
        const isSameOperation = 
          existingEntry.walletId === walletId &&
          existingEntry.type === "TRADE_SETTLEMENT" &&
          existingEntry.availableDelta.eq(availableDelta) &&
          existingEntry.lockedDelta.eq(lockedDelta) &&
          existingEntry.referenceType === "TRADE" &&
          existingEntry.referenceId === tradeId;

        if(!isSameOperation) {
            throw new Error("IDEMPOTENCY_KEY_REUSED");
        }

        return existingEntry;
   }

   //2. Ensure sufficient balances for debits
   const result = await tx.wallet.updateMany({
    where: {
        id: walletId,
        ...(availableDelta.lt(0) && {
            availableBalance: {
                gte: availableDelta.abs()
            },
        }),
        ...(lockedDelta.lt(0) && {
            lockedBalance: {
                gte: lockedDelta.abs()
            },
        }),
    },
    data: {
        availableBalance: {
            increment: availableDelta,
        },
        lockedBalance: {
            increment: lockedDelta,
        },
    },
   });

   if(result.count !== 1) {
    throw new Error("INSUFFICIENT_SETTLEMENT_BALANCE");
   }

   //3. Record the financial movement
   return tx.ledgerEntry.create({
    data: {
        walletId,
        type: "TRADE_SETTLEMENT",
        availableDelta,
        lockedDelta,
        referenceType: "TRADE",
        referenceId: tradeId,
        idempotencyKey,
    },
   });
};

export const settleTrade = async (
    tx: Prisma.TransactionClient,
    tradeId: string,
    buyerRole: "MAKER" | "TAKER",
    sellerRole: "MAKER" | "TAKER",
) => {
    //1. Fetch trade, orders, and trading pair
    const trade = await tx.trade.findUnique({
        where: {
            id: tradeId,
        },
        include: {
            buyOrder: true,
            sellOrder: true,
            tradingPair: {
                include: {
                    baseAsset: true,
                    quoteAsset: true,
                },
            },

        },
    });

    if(!trade) {
        throw new Error("TRADE_NOT_FOUND");
    }

    const { buyOrder, sellOrder, tradingPair } = trade;

    if(
        !["MAKER", "TAKER"].includes(buyerRole) ||
        !["MAKER", "TAKER"].includes(sellerRole) ||
        buyerRole === sellerRole
    ) {
        throw new Error("INVALID_TRADE_FEE_ROLES");
    }

    //2. Validate trade relationships
    // if(
    //     buyOrder.side !== "BUY" ||
    //     sellOrder.side !== "SELL" ||
    //     buyOrder.userId !== trade.buyerId ||
    //     sellOrder.userId !== trade.sellerId ||
    //     buyOrder.userId !== sellOrder.userId ||
    //     buyOrder.tradingPairId !== tradingPair.id ||
    //     sellOrder.tradingPairId !== tradingPair.id
    // ) {
    //     throw new Error("INVALID_SETTLEMENT_TRADE");
    // }

    if (buyOrder.side !== "BUY") {
    throw new Error(`INVALID_BUY_ORDER_SIDE: ${buyOrder.side}`);
}

if (sellOrder.side !== "SELL") {
    throw new Error(`INVALID_SELL_ORDER_SIDE: ${sellOrder.side}`);
}

if (buyOrder.userId !== trade.buyerId) {
    throw new Error("BUYER_ID_MISMATCH");
}

if (sellOrder.userId !== trade.sellerId) {
    throw new Error("SELLER_ID_MISMATCH");
}

if (buyOrder.userId === sellOrder.userId) {
    throw new Error("SELF_TRADE_DETECTED");
}

if (buyOrder.tradingPairId !== tradingPair.id) {
    throw new Error("BUY_ORDER_PAIR_MISMATCH");
}

if (sellOrder.tradingPairId !== tradingPair.id) {
    throw new Error("SELL_ORDER_PAIR_MISMATCH");
}

    // if(!buyOrder.price || !sellOrder.price) {
    //     throw new Error("LIMIT_ORDER_PRICE_REQUIRED");
    // }

    if(
        (buyOrder.type === "LIMIT" && buyOrder.price === null) ||
        (sellOrder.type === "LIMIT" && sellOrder.price === null) ||
        (buyOrder.type === "MARKET" && buyOrder.price !== null) ||
        (sellOrder.type === "MARKET" && sellOrder.price !== null)    
    ) {
        throw new Error("INVALID_ORDER_PRICE");
    }

    //3. Validate trade amounts
    const expectedQuoteQuantity = calculateQuoteQuantity(trade.price, trade.quantity, tradingPair.quoteAsset.decimals);

    if (
        trade.quantity.lte(0) ||
        trade.price.lte(0) ||
        trade.quoteQuantity.lte(0) ||
        !trade.quoteQuantity.eq(
            expectedQuoteQuantity
        )
    ) {
        throw new Error("INVALID_SETTLEMENT_VALUES");
    }

    //  if (
    //     buyOrder.price.lt(trade.price) ||
    //     sellOrder.price.gt(trade.price)
    // ) {
    //     throw new Error("TRADE_PRICE_OUT_OF_RANGE");
    // }
    if(
        (buyOrder.type === "LIMIT" &&
            (!buyOrder.price || buyOrder.price.lt(trade.price))) ||
        (sellOrder.type === "LIMIT" &&
            (!sellOrder.price || sellOrder.price.gt(trade.price))
        ) 
    ) {
        throw new Error("TRADE_PRICE_OUT_OF_RANGE");
    }
    
    if(buyOrder.filledQuantity.lt(trade.quantity) ||
buyOrder.filledQuantity.gt(buyOrder.quantity)) {
    throw new Error("INVALID_BUY_ORDER_FILLED_QUANTITY");
}

    //Calculate cumulative filled quantity before this trade
    const previousFilledQuantity = new FinancialDecimal(buyOrder.filledQuantity).sub(
        trade.quantity
    );

    const currentFilledQuantity = buyOrder.filledQuantity;

    //Calculate cumulative reserved quote amounts
    // const reservedBefore = buyOrder.price.mul(previousFilledQuantity).toDecimalPlaces(
    //     tradingPair.quoteAsset.decimals,
    //     Prisma.Decimal.ROUND_UP);

    // const reservedAfter = buyOrder.price.mul(currentFilledQuantity).toDecimalPlaces(
    //     tradingPair.quoteAsset.decimals,
    //     Prisma.Decimal.ROUND_UP
    // );
    let reservedQuote: Prisma.Decimal;
    let priceImprovement: Prisma.Decimal;

    if (buyOrder.type === "LIMIT") {
        if (!buyOrder.price) {
            throw new Error("LIMIT_BUY_PRICE_REQUIRED");
        }

        //Calculate cumulative filled quantity before this trade
        const previousFilledQuantity = new FinancialDecimal(buyOrder.filledQuantity).sub(
            trade.quantity
        );

        const currentFilledQuantity = buyOrder.filledQuantity;

        //Calculate cumulative reserved quote amounts
        const reservedBefore = new FinancialDecimal(buyOrder.price)
               .mul(previousFilledQuantity)
               .toDecimalPlaces(
                tradingPair.quoteAsset.decimals,
                Prisma.Decimal.ROUND_UP
               );

        const reservedAfter = new FinancialDecimal(buyOrder.price)
                .mul(currentFilledQuantity)
                .toDecimalPlaces(
                    tradingPair.quoteAsset.decimals,
                    Prisma.Decimal.ROUND_UP
                );
        reservedQuote = reservedAfter.sub(reservedBefore);
        priceImprovement = reservedQuote.sub(trade.quoteQuantity);

    } else if (buyOrder.type === "MARKET") {
        //MARKET BUY conusmes the actual quote amount
        reservedQuote = trade.quoteQuantity;

        //No price improvement for market BUY
        priceImprovement = new Prisma.Decimal(0);
    } else {
        throw new Error("INVALID_BUY_ORDER_TYPE");
    }


    // //4. Calculate buyer's reserved quote amount
    // const reservedQuote = reservedAfter.sub(reservedBefore);

    // const priceImprovement = reservedQuote.sub(
    //     trade.quoteQuantity
    // );

    if(reservedQuote.lt(0) || priceImprovement.lt(0)) {
        throw new Error("INVALID_PRICE_IMPROVEMENT");
    }

    //Calculate buyer and seller trading fees
    const buyerFee = calculateTradingFee(
        trade.quantity,
        buyerRole,
        tradingPair.baseAsset.decimals
    );

    const sellerFee = calculateTradingFee(
        trade.quoteQuantity,
        sellerRole,
        tradingPair.quoteAsset.decimals
    );

    //Calculate net amounts received by traders
    const buyerNetAmount = new FinancialDecimal(trade.quantity).sub(buyerFee);

    const sellerNetAmount = new FinancialDecimal(trade.quoteQuantity).sub(sellerFee);

    if(
       buyerFee.isNegative() ||
       sellerFee.isNegative() ||
       buyerFee.gt(trade.quantity) ||
       sellerFee.gt(trade.quoteQuantity) ||
       buyerNetAmount.isNegative() ||
       sellerNetAmount.isNegative()) {
        throw new Error("INVALID_NET_SETTLEMENT_AMOUNT");
    }

    await tx.trade.update({
        where: {
            id: trade.id,
        },
        data: {
            buyerRole,
            sellerRole,
            buyerFee,
            sellerFee,
        }
    })

    //5. Find all four wallets
    const buyerBaseWallet = await findSettlementWallet(
        tx,
        trade.buyerId,
        tradingPair.baseAssetId
    );

    const buyerQuoteWallet = await findSettlementWallet(
        tx,
        trade.buyerId,
        tradingPair.quoteAssetId
    );

    const sellerBaseWallet = await findSettlementWallet(
        tx,
        trade.sellerId,
        tradingPair.baseAssetId
    );

    const sellerQuoteAsset = await findSettlementWallet(
        tx,
        trade.sellerId,
        tradingPair.quoteAssetId
    );

    //6. Buyer receives base asset
    await applySettlementMovement(tx, {
        walletId: buyerBaseWallet.id,
        availableDelta: buyerNetAmount,
        lockedDelta: new Prisma.Decimal(0),
        idempotencyKey: `${trade.id}:BUY:BASE`,
        tradeId: trade.id,
    });

    //7. Buyer pays quote asset
    await applySettlementMovement(tx, {
        walletId: buyerQuoteWallet.id,
        availableDelta: priceImprovement,
        lockedDelta: reservedQuote.negated(),
        idempotencyKey: `${trade.id}:BUY:QUOTE`,
        tradeId: trade.id,
    });

    //8. Seller delivers base asset
    await applySettlementMovement(tx, {
        walletId: sellerBaseWallet.id,
        availableDelta: new Prisma.Decimal(0),
        lockedDelta: trade.quantity.negated(),
        idempotencyKey: `${trade.id}:SELL:BASE`,
        tradeId: trade.id,
    });

    //9. Seller receives quote asset
    await applySettlementMovement(tx, {
        walletId: sellerQuoteAsset.id,
        availableDelta: sellerNetAmount,
        lockedDelta: new Prisma.Decimal(0),
        idempotencyKey: `${trade.id}:SELL:QUOTE`,
        tradeId: trade.id,
    });

    //Collect buyer's fee in base asset
    await collectTradingFee({
        tx,
        assetId: tradingPair.baseAssetId,
        tradeId: trade.id,
        traderId: trade.buyerId,
        role: buyerRole,
        amount: buyerFee,
        idempotencyKey: `${trade.id}:BUY:FEE`
    });

    // Collect seller's fee in quote asset
    await collectTradingFee({
        tx,
        assetId: tradingPair.quoteAssetId,
        tradeId: trade.id,
        traderId: trade.sellerId,
        role: sellerRole,
        amount: sellerFee,
        idempotencyKey: `${trade.id}:SELL:FEE`,
    });
    
    return {
        tradeId: trade.id,
        buyerId: trade.buyerId,
        sellerId: trade.sellerId,
        quantity: trade.quantity.toString(),
        quoteQuantity: trade.quoteQuantity.toString(),
        priceImprovement: priceImprovement.toString(),
        settled: true
    }
  }