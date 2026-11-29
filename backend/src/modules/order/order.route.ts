import { Router } from "express";

import { authenticate } from "../../middleware/auth.middleware.js";

import {
    cancelOrderController,
    createOrderController, getOrder, getOrderHistory
} from "./order.controller.js";

const router = Router();

router.post("/", authenticate, createOrderController);

router.get("/", authenticate, getOrderHistory);

router.get("/:orderId", authenticate, getOrder);
router.delete("/:orderId", authenticate, cancelOrderController);

export default router;