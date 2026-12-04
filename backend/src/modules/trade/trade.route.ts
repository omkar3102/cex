import { Router } from "express";

import {
    getTradeHistoryController, getUserTradeHistoryController
} from "./trade.controller.js";
import { authenticate } from "../../middleware/auth.middleware.js";

const router = Router();

router.get("/:symbol", getTradeHistoryController);

//Private authenticated user trade history
router.get("/my/history", authenticate, getUserTradeHistoryController);

export default router;