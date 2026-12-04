import type {Request, Response} from "express";

import {
    getMarketTicker,
    getTradeHistory, getUserTradeHistory
} from "./trade.service.js";
import type { AuthenticatedRequest } from "../../middleware/auth.middleware.js";

export const getTradeHistoryController = async (
    req: Request,
    res: Response
) => {
    try {
        const { symbol } = req.params;

        if(typeof symbol !== "string" || !symbol.trim()) {
            return res.status(400).json({
                success: false,
                message: "Trading Pair symbol is required"
            });
        }

        const limit = Number(req.query.limit ?? 50);

        if(
            !Number.isInteger(limit) ||
            limit < 1 ||
            limit > 100
        ) {
            return res.status(400).json({
                success: false,
                message: "Limit must be an integer between 1 and 100"
            });
        }

        const tradeHistory = await getTradeHistory(
            symbol,
            limit
        );

        return res.status(200).json({
            success: true,
            data: tradeHistory
        })
    } catch (error) {
         console.error("Get trade history error:", error);

        if (
            error instanceof Error &&
            error.message === "Trading pair not found"
        ) {
            return res.status(404).json({
                success: false,
                message: error.message
            });
        }

        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
}

export const getUserTradeHistoryController = async (
    req: AuthenticatedRequest,
    res: Response,
) => {
    try {
        const userId = req.userId!;

        if(!userId) {
            return res.status(401).json({
                success: false,
                message: "Unauthorized",
            })
        }

        const limit = Number(req.query.limit ?? 50);

        if(
            !Number.isInteger(limit) ||
            limit < 1 ||
            limit > 100
        ) {
            return res.status(400).json({
                success: false,
                message: "Limit must be an integer between 1 and 100"
            });
        }

        const tradeHistory = await getUserTradeHistory(
            userId,
            limit
        );

        return res.status(200).json({
            success: true,
            data: tradeHistory
        })
    } catch (error) {
        console.error("Get user trade history error", error);

        return res.status(500).json({
            success: false,
            message: "Internal server error"
        })
    }
}

export const getMarketTickerDataController = async (
    req: Request,
    res: Response
) => {
    try {
        const { symbol } = req.params;

        if(typeof symbol !== "string" || !symbol.trim()) {
            return res.status(400).json({
                success: false,
                message: "Trading Pair symbol is required"
            });
        }

        const ticker = await getMarketTicker(symbol);

        return res.status(200).json({
            success: true,
            data: ticker
        });
    } catch (error) {
        console.error("Get market ticker error:", error);

        if(error instanceof Error &&
            error.message === "Trading Pair not found"
        ) {
            return res.status(404).json({
                success: false,
                message: error.message
            });
        }

        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};
