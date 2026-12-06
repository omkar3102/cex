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
    origin: process.env.CLIENT_URL,
    credentials: true,
}));

app.use(express.json());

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
export default app; 