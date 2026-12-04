import type {Request, Response } from "express";

import {
    getOrderBook
} from "./order-book.service.js";

export const getOrderBookController = async (
    req: Request,
    res: Response
) => {
    try {
        const { symbol } = req.params;

        if(typeof symbol !== "string" || !symbol.trim()) {
            return res.status(400).json({
                success: false,
                message: "Trading pair symbol is required",
            });
        }

        const depth = Number(req.query.depth ?? 20);

        if(!Number.isInteger(depth) || depth < 1 || depth > 100) {
            return res.status(400).json({
                success: false,
                message: "Depth must be an integer between 1 and 100"
            });
        }

        console.log("Received symbol:", symbol);

        const orderBook = await getOrderBook(symbol, depth);

        return res.status(200).json({
            success: true,
            data: orderBook
        })
    } catch (error) {
        console.error("Get order book error:", error);

        return res.status(500).json({
            success: false,
            message: error instanceof Error
                ? error.message
                : "Internal server error"
        });
    }
}