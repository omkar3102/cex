import { Router } from "express";

import {
    getCandlesController, getMarketTickerDataController,
    getTradeHistoryController, getUserTradeHistoryController
} from "./trade.controller.js";
import { authenticate } from "../../middleware/auth.middleware.js";

const router = Router();

//Private authenticated user trade history
router.get("/my/history", authenticate, getUserTradeHistoryController);

router.get("/ohlcv/:symbol", getCandlesController);
router.get("/ticker/:symbol", getMarketTickerDataController);

// Public trade history
router.get("/:symbol", getTradeHistoryController);

export default router;