-- Validate existing rows atomically. Never change balances to make a check pass.
BEGIN;

-- PostgreSQL numeric NaN sorts above ordinary numbers, including zero.
ALTER TABLE "Wallet" ADD CONSTRAINT wallet_nonnegative CHECK (
    "availableBalance" >= 0 AND "availableBalance" <> 'NaN'
    AND "lockedBalance" >= 0 AND "lockedBalance" <> 'NaN'
);
ALTER TABLE "ExchangeFeeWallet" ADD CONSTRAINT fee_wallet_nonnegative
    CHECK (balance >= 0 AND balance <> 'NaN');
ALTER TABLE "FeeLedgerEntry" ADD CONSTRAINT fee_entry_positive
    CHECK (amount > 0 AND amount <> 'NaN');

ALTER TABLE "Asset" ADD CONSTRAINT asset_precision CHECK (decimals BETWEEN 0 AND 18);
ALTER TABLE "TradingPair" ADD CONSTRAINT pair_precision CHECK (
    "priceDecimals" BETWEEN 0 AND 18 AND "quantityDecimal" BETWEEN 0 AND 18
    AND "baseAssetId" <> "quoteAssetId"
);

ALTER TABLE "Order" ADD CONSTRAINT order_amounts CHECK (
    side IN ('BUY', 'SELL') AND type IN ('LIMIT', 'MARKET')
    AND quantity <> 'NaN' AND quantity >= 0
    AND (quantity > 0 OR (type = 'MARKET' AND side = 'BUY'))
    AND "filledQuantity" BETWEEN 0 AND quantity
    AND ((type = 'LIMIT' AND price IS NOT NULL AND price > 0 AND price <> 'NaN')
         OR (type = 'MARKET' AND price IS NULL))
    -- Legacy market buys may lack the original budget.
    AND ("quoteAmount" IS NULL OR (type = 'MARKET' AND side = 'BUY'
         AND "quoteAmount" > 0 AND "quoteAmount" <> 'NaN'))
);

ALTER TABLE "Trade" ADD CONSTRAINT trade_amounts CHECK (
    price > 0 AND price <> 'NaN' AND quantity > 0 AND quantity <> 'NaN'
    AND "quoteQuantity" > 0 AND "quoteQuantity" <> 'NaN'
    AND "buyerId" <> "sellerId" AND "buyOrderId" <> "sellOrderId"
    AND ("buyerFee" IS NULL OR "buyerFee" BETWEEN 0 AND quantity)
    AND ("sellerFee" IS NULL OR "sellerFee" BETWEEN 0 AND "quoteQuantity")
);

ALTER TABLE "LedgerEntry" ADD CONSTRAINT ledger_movement CHECK (
    "availableDelta" <> 'NaN' AND "lockedDelta" <> 'NaN' AND
    CASE type
        WHEN 'DEPOSIT' THEN "availableDelta" > 0 AND "lockedDelta" = 0
        WHEN 'WITHDRAWAL' THEN "availableDelta" < 0 AND "lockedDelta" = 0
        WHEN 'LOCK' THEN "lockedDelta" > 0 AND "availableDelta" = -"lockedDelta"
        -- Cumulative rounding can leave a zero refund on cancellation.
        WHEN 'UNLOCK' THEN "lockedDelta" <= 0 AND "availableDelta" = -"lockedDelta"
        WHEN 'TRADE_SETTLEMENT' THEN "availableDelta" >= 0 AND "lockedDelta" <= 0
        ELSE false
    END
);

COMMIT;
