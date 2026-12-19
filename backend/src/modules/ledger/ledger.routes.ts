import { rateLimit } from "../../runtime.js";
import {Router} from "express";

import { authenticate } from "../../middleware/auth.middleware.js";

import {deposit, getLedgerHistory, withdraw} from "./ledger.controller.js";

const router = Router()

const funding = rateLimit(20, "account");
router.post("/deposit", authenticate, funding, deposit);
router.get("/history", authenticate, getLedgerHistory);
router.post("/withdraw", authenticate, funding, withdraw);


export default router;