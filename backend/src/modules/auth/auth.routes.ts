import { rateLimit } from "../../runtime.js";
import { authenticate } from "../../middleware/auth.middleware.js";
import { streamTicket } from "./auth.controller.js";
import {Router} from 'express';

import { login, register, refresh, logout } from './auth.controller.js';

const router = Router();

router.use(["/register", "/login"], rateLimit(60, "address"), rateLimit(10, "email"));
router.post("/register", register);
router.post("/stream", authenticate, rateLimit(30, "account"), streamTicket);
router.post("/login", login);
router.post("/refresh", refresh);
router.post("/logout", logout);

export default router;