import { randomUUID } from "node:crypto";
import { prisma } from "./db/prisma.js";
import { createUserWithWallets } from "./modules/auth/auth.repository.js";
import { depositToWallet } from "./modules/ledger/ledger.service.js";
import { FinancialDecimal as Decimal } from "./modules/matching-engine/financial-decimal.js";
import { cancelOrder, placeOrder } from "./modules/order/order.service.js";

// Synthetic centres and ticks. No external price feed or dependency on a visitor's last trade.
const markets = [
    { symbol: "BTC/USDT", centre: "50000", tick: "8", lot: "0.001" },
    { symbol: "ETH/USDT", centre: "2500", tick: "0.4", lot: "0.03" },
    { symbol: "BTC/ETH", centre: "20", tick: "0.0032", lot: "0.001" },
];
const marker = "!velocityx-simulator-v1"; // not a valid bcrypt hash
const emails = ["maker@simulation.invalid", "taker@simulation.invalid"];
const balances = { BTC: "100", ETH: "3000", USDT: "10000000" };
const active = ["OPEN", "PARTIALLY_FILLED"];

async function provision(email: string) {
    const account = await prisma.user.findUnique({ where: { email } });
    if (account && account.password !== marker) throw new Error("Simulation identity in use");
    const bot = account ?? await createUserWithWallets(email, marker);
    for (const [asset, amount] of Object.entries(balances)) {
        // Retrying after a restart or partial provisioning cannot mint a second grant.
        await depositToWallet(bot.id, asset, amount, "simulation-" + bot.id + "-" + asset);
    }
    return bot.id;
}

async function remove(order: { id: string; userId: string }) {
    try {
        await cancelOrder(order.userId, order.id, randomUUID());
    } catch (error) {
        // A customer can fill the quote while cancellation waits for the pair lock.
        if (await prisma.order.count({ where: { id: order.id, status: { in: active } } })) throw error;
    }
}

export async function clearQuotes() {
    const orders = await prisma.order.findMany({
        where: { user: { email: { in: emails }, password: marker }, status: { in: active } },
        select: { id: true, userId: true },
    });
    for (const order of orders) await remove(order);
}

export function liquidity(levels = 12) {
    const offsets = markets.map(() => 0);
    let maker: string | undefined;
    let taker: string | undefined;
    let cursor = 0;
    return async function trade(keepRunning: () => boolean) {
        maker ??= await provision(emails[0]!);
        taker ??= await provision(emails[1]!);
        const index = cursor++ % markets.length;
        const { symbol, centre, tick, lot } = markets[index]!;
        const offset = Math.max(-60, Math.min(60, offsets[index]! + Math.floor(Math.random() * 3) - 1));
        offsets[index] = offset;
        const quotes = new Map<string, "BUY" | "SELL">();
        for (let i = 1; i <= levels; i++) {
            for (const sign of [-1, 1]) {
                const price = new Decimal(centre).plus(new Decimal(tick).mul(offset + sign * i));
                quotes.set(price.toFixed(), sign === 1 ? "SELL" : "BUY");
            }
        }
        const resting = await prisma.order.findMany({
            where: { userId: maker, tradingPair: { symbol }, status: { in: active } },
            select: { id: true, userId: true, price: true, side: true },
        });
        // Retain queue position on unchanged levels. Replace only missing or stale quotes.
        for (const order of resting) {
            const price = order.price?.toFixed();
            if (price && quotes.get(price) === order.side) quotes.delete(price);
            else await remove(order);
        }
        for (const [price, side] of quotes) {
            if (!keepRunning()) return;
            const quantity = new Decimal(lot).mul(10 + Math.floor(Math.random() * 41)).toFixed();
            await placeOrder(maker, symbol, side, "LIMIT", price, quantity, randomUUID());
        }
        if (!keepRunning()) return;
        const amount = new Decimal(lot).mul(1 + Math.floor(Math.random() * 8));
        if (Math.random() < 0.5) {
            await placeOrder(taker, symbol, "SELL", "MARKET", undefined, amount.toFixed(), randomUUID());
        } else {
            await placeOrder(taker, symbol, "BUY", "MARKET", undefined, undefined, randomUUID(),
                amount.mul(centre).toFixed());
        }
    };
}
