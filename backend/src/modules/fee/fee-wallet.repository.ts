import { prisma } from "../../db/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";

export const findFeeWalletByAsset = async (
    tx: Prisma.TransactionClient,
    assetId: string,
) => {
    return tx.exchangeFeeWallet.findUnique({
        where: {
            assetId,
        },
    });
};

export const createFeeWallet = async (
    tx: Prisma.TransactionClient,
    assetId: string,
) => {
    return tx.exchangeFeeWallet.upsert({
        where: { assetId},
        create: {assetId},
        update: {},
    })
}

type CollectTradingFeeParams = {
    tx: Prisma.TransactionClient,
    assetId: string,
    tradeId: string,
    traderId: string,
    role: "MAKER" | "TAKER",
    amount: Prisma.Decimal,
    idempotencyKey: string,
}

export const collectTradingFee = async({
    tx,
    assetId,
    tradeId,
    traderId,
    role,
    amount,
    idempotencyKey,
}: CollectTradingFeeParams) => {

    if(!amount.isFinite() || amount.isNegative()) {
        throw new Error("INVALID_FEE_AMOUNT");
    }

    //No fee to collect if rounding produced zero.
    if(amount.isZero()) {
        return null;
    }

    //Check whether this fee was already collected.
    const existingEntry = await tx.feeLedgerEntry.findUnique({
        where: {
            idempotencyKey,
        },
    });
    if(existingEntry) {
        const feeWallet = await tx.exchangeFeeWallet.findUnique({
            where: { id: existingEntry.feeWalletId },
            select: { assetId: true},
        });

        const sameOperation = 
           existingEntry.tradeId === tradeId &&
            existingEntry.traderId === traderId &&
            existingEntry.role === role &&
            existingEntry.amount.eq(amount) &&
            feeWallet?.assetId === assetId;

        if(!sameOperation) {
            throw new Error("FEE_IDEMPOTENCY_CONFLICT");
        }
        return existingEntry;
    }

    //Get or create the exchange fee wallet.
    const feeWallet = await createFeeWallet(tx, assetId);
    
    //Credit the exchange fee wallet
    await tx.exchangeFeeWallet.update({
        where: { id: feeWallet.id },
        data: { 
            balance: { increment: amount },
        },
    });

    //Record the fee collection in the ledger.
    const feeEntry = await tx.feeLedgerEntry.create({
        data: {
            feeWalletId: feeWallet.id,
            tradeId,
            traderId,
            role,
            amount,
            idempotencyKey,
        },
    });
    
    return feeEntry;
}

export const findAllFeeWalletBalances = async () => {
    return prisma.exchangeFeeWallet.findMany({
        orderBy: {
            asset: {
                symbol: "asc",
            },
        },
        select: {
            id: true,
            balance: true,
            asset: {
                select: {
                    symbol: true,
                },
            },
        },
    });
};