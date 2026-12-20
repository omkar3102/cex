import { Router } from 'express';
import type { AuthenticatedRequest } from '../../middleware/auth.middleware.js';
import { authenticate } from '../../middleware/auth.middleware.js';

import { prisma } from "../../db/prisma.js";
import { normalizeName } from "../auth/auth.service.js";
import { rateLimit } from "../../runtime.js";

const router = Router();

router.get("/me", authenticate, async (req: AuthenticatedRequest, res) => {
    const account = await prisma.user.findUnique({
        where: { id: req.userId! },
        select: { displayName: true },
    });
    if (!account) return res.status(401).json({ success: false });
    return res.status(200).json({
        success: true,
        message: "Authenticated successfully",
        userId: req.userId,
        displayName: account.displayName,
    });
});

router.post("/name", authenticate, rateLimit(20, "account"), async (req: AuthenticatedRequest, res) => {
    if (!req.userId || req.body?.userId !== req.userId) {
        return res.status(409).json({ success: false, message: "Account changed. Please try again." });
    }
    const displayName = normalizeName(req.body.displayName);
    if (!displayName) {
        return res.status(400).json({ success: false, message: "Enter a name of up to 60 characters." });
    }
    await prisma.user.update({
        where: { id: req.userId },
        data: { displayName },
        select: { id: true },
    });
    return res.json({ success: true, data: { displayName } });
});

export default router;