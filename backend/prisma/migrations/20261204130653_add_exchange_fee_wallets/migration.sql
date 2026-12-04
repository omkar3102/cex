-- CreateTable
CREATE TABLE "ExchangeFeeWallet" (
    "id" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "balance" DECIMAL(36,18) NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExchangeFeeWallet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FeeLedgerEntry" (
    "id" TEXT NOT NULL,
    "feeWalletId" TEXT NOT NULL,
    "tradeId" TEXT NOT NULL,
    "traderId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "amount" DECIMAL(36,18) NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FeeLedgerEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ExchangeFeeWallet_assetId_key" ON "ExchangeFeeWallet"("assetId");

-- CreateIndex
CREATE UNIQUE INDEX "FeeLedgerEntry_idempotencyKey_key" ON "FeeLedgerEntry"("idempotencyKey");

-- CreateIndex
CREATE INDEX "FeeLedgerEntry_tradeId_idx" ON "FeeLedgerEntry"("tradeId");

-- CreateIndex
CREATE INDEX "FeeLedgerEntry_traderId_createdAt_idx" ON "FeeLedgerEntry"("traderId", "createdAt");

-- AddForeignKey
ALTER TABLE "ExchangeFeeWallet" ADD CONSTRAINT "ExchangeFeeWallet_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "Asset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FeeLedgerEntry" ADD CONSTRAINT "FeeLedgerEntry_feeWalletId_fkey" FOREIGN KEY ("feeWalletId") REFERENCES "ExchangeFeeWallet"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FeeLedgerEntry" ADD CONSTRAINT "FeeLedgerEntry_tradeId_fkey" FOREIGN KEY ("tradeId") REFERENCES "Trade"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
