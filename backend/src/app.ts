import { browserOrigin, rateLimit } from "./runtime.js";
import { prisma } from "./db/prisma.js";
import express from 'express';
import cors from "cors";
import authRoutes from './modules/auth/auth.routes.js';
import userRoutes from './modules/users/user.routes.js';
import assetRoutes from './modules/assets/asset.routes.js';
import walletRoutes from './modules/wallet/wallet.routes.js';
import ledgerRoutes from './modules/ledger/ledger.routes.js';
import tradingPairRouter from "./modules/trading-pair/trading-pair-route.js"
import cookieParser from 'cookie-parser';
import orderRouter from "./modules/order/order.route.js";
import tradeRouter from "./modules/trade/trade.route.js";
import feeWalletRoutes from "./modules/fee/fee-wallet.route.js";
const app = express();

app.use(cors({
    origin: browserOrigin(process.env),
    credentials: true,
}));

app.disable("x-powered-by");
app.get("/healthz", (_req, res) => res.json({ ok: true }));
app.get("/readyz", async (_req, res) => {
    res.set("Cache-Control", "no-store");
    try {
        await prisma.$queryRaw`SELECT "executionSequence" FROM "Trade" LIMIT 1`;
        res.json({ ok: true });
    } catch {
        res.status(503).json({ ok: false });
    }
});

app.use("/api", rateLimit(1200, "address"));
app.use(express.json({ limit: "16kb" }));

app.use(cookieParser());

app.use('/api/auth', authRoutes);
app.use("/api/users", userRoutes);
app.use("/api/admin/fee-wallets", feeWalletRoutes);
app.use("/api/assets", assetRoutes);
app.use("/api/wallets", walletRoutes);
app.use("/api/ledger", ledgerRoutes);
app.use("/api/trading-pairs", tradingPairRouter);
app.use("/api/orders", orderRouter);
app.use("/api/trades", tradeRouter);
const handleError: express.ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error.status === 413 ? 413 : error.status === 400 ? 400 : 500;
    if (status === 500) console.error("Unhandled request error");
    res.status(status).json({ success: false, message: status === 500 ? "Internal server error" : "Invalid request body" });
};
app.use(handleError);
export default app; 