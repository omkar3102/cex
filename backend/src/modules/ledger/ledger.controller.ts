import type {Response} from "express";

import type { AuthenticatedRequest } from "../../middleware/auth.middleware.js";

import {
    depositToWallet, getUserLedgerHistory,
    LedgerError, withdrawFromWallet
} from "./ledger.service.js";

export const deposit = async (
    req: AuthenticatedRequest,
    res: Response
) => {
    try {
        //1. Get authenticated user ID
        const userId = req.userId!
        const {assetSymbol, amount} = req.body;

        //Extract idempotency key
        const idempotencyKey = req.get("Idempotency-Key");

        //4. Execute deposit operation
        const result = await depositToWallet(
            userId,
            assetSymbol,
            amount,
            idempotencyKey
        );

        //5. Return appopriate status
        return res
               .status(result.alreadyProcessed ? 200 : 201)
               .json({
                  success: true,
                  message: result.alreadyProcessed ? "Deposit already processed" : "Deposit successful",
                  data: result
               })
    } catch (error) {
        
        if(error instanceof LedgerError) {
            return res.status(error.statusCode).json({
                success: false,
                message: error.message
            });
        }

        console.error("Deposit controller error", error);

        return res.status(500).json({
            success: false,
            message: "Internal Server Error",
        });
    }
    }

export const getLedgerHistory = async (
    req: AuthenticatedRequest,
    res: Response
) => {
    try {
        const userId = req.userId!;

        const result = await getUserLedgerHistory(
            userId,
            req.query.limit,
            req.query.cursor
        );
    
        return res.status(200).json({
            success: true,
            data: result
        });
    } catch(error) {
        if(error instanceof LedgerError) {
            return res.status(error.statusCode).json({
                success: false,
                message: error.message,
            });
        }
        
        console.error("Ledger history error", error);
        return res.status(500).json({ success: false, message: "Unable to load history" });
    }
}

export const withdraw = async (
    req: AuthenticatedRequest,
    res: Response
)  => {
    try {
        const userId = req.userId!

        const {assetSymbol, amount } = req.body;

        const idempotencyKey = req.headers["idempotency-key"];


        const result = await withdrawFromWallet(
            userId,
            assetSymbol,
            amount,
            idempotencyKey
        );

        return res.status(200).json({
            success: true,
            message: "Withdrawal successful",
            data: result
        });
    } catch (error) {
        if(error instanceof LedgerError) {
            return res.status(error.statusCode).json({
                success: false,
                message: error.message
            });
        }

        console.error("Withdrawal controller error: ", error)

        return res.status(500).json({
            success: false,
            message: "Internal Server Error"
        })
    }
}