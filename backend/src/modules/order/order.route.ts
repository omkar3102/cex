import { rateLimit } from "../../runtime.js";
import { Router } from "express";

import { authenticate } from "../../middleware/auth.middleware.js";

import {
    cancelOrderController,
    createOrderController, getOrder, getOrderHistory
} from "./order.controller.js";

import {
    getOrderBookController
} from "./order-book.controller.js";

const router = Router();

router.post("/", authenticate, rateLimit(60, "account"), createOrderController);

router.get("/", authenticate, getOrderHistory);

router.get("/:orderId", authenticate, getOrder);

router.get("/book/:symbol", getOrderBookController);
router.delete("/:orderId", authenticate, rateLimit(60, "account"), cancelOrderController);

export default router;