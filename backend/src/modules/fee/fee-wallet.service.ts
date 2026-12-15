import { FinancialDecimal } from "../matching-engine/financial-decimal.js";
import { Prisma } from "../../generated/prisma/client.js";

import { findAllFeeWalletBalances } from "./fee-wallet.repository.js";

export type FeeRole = "MAKER" | "TAKER";

const FEE_RATES: Record<FeeRole, Prisma.Decimal> = {
    MAKER: new Prisma.Decimal("0.001"),
    TAKER: new Prisma.Decimal("0.001"),
};

export const calculateTradingFee = (
    receivedAmount: Prisma.Decimal,
    role: FeeRole,
    assetDecimals: number
): Prisma.Decimal => {
    if (!receivedAmount.isFinite() || receivedAmount.isNegative()) {
        throw new Error("INVALID_FEE_AMOUNT");
    }
    if (
        !Number.isInteger(assetDecimals) ||
        assetDecimals < 0 ||
        assetDecimals > 18
    ) {
        throw new Error("INVALID_ASSET_DECIMALS");
    }

    const feeRate  = FEE_RATES[role];

    const fee = new FinancialDecimal(receivedAmount).mul(feeRate)
                .toDecimalPlaces(assetDecimals, Prisma.Decimal.ROUND_DOWN);
    
    return fee;
}

export const getFeeWalletBalances = async () => {
    const feeWallets = await findAllFeeWalletBalances();

    return {
        wallets: feeWallets.map((wallet) => ({
            asset: wallet.asset.symbol,
            balance: wallet.balance.toString(),
        })),
    };

};