-- CreateEnum
CREATE TYPE "TradeRole" AS ENUM ('MAKER', 'TAKER');

-- AlterTable
ALTER TABLE "Trade" ADD COLUMN     "buyerFee" DECIMAL(36,18),
ADD COLUMN     "buyerRole" "TradeRole",
ADD COLUMN     "sellerFee" DECIMAL(36,18),
ADD COLUMN     "sellerRole" "TradeRole";
