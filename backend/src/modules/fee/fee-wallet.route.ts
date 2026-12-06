import { Router } from "express";
import { authenticate } from "../../middleware/auth.middleware.js";
import { authorizeAdmin } from "../auth/admin.middleware.js";
import { getFeeWalletBalanceController } from "./fee-wallet.controller.js";

const router = Router();

router.get(
    "/",
    authenticate,
    authorizeAdmin,
    getFeeWalletBalanceController
);

export default router;