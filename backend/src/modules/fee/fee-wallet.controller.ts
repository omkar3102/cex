import type { Request, Response } from "express";
import { getFeeWalletBalances } from "./fee-wallet.service.js";

export const getFeeWalletBalanceController = async (
    req: Request,
    res: Response,
) => {
    try {
        const result = await getFeeWalletBalances();

        return res.status(200).json({
            success: true,
            data: result.wallets,
        });
    } catch (error) {
        console.error("Failed to fetch fee wallet balances: ", error);

        return res.status(500).json({
            success: false,
            message: "Failed to fetch fee wallet balances",
        });
    }
}