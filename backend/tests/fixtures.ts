import assert from 'node:assert/strict'
import type { PrismaClient } from '../src/generated/prisma/client.js'

export async function createMarkets(db: PrismaClient) {
    const [btc, eth, usdt] = await Promise.all([
        db.asset.create({ data: { symbol: 'BTC', name: 'Bitcoin', decimals: 8 } }),
        db.asset.create({ data: { symbol: 'ETH', name: 'Ethereum', decimals: 18 } }),
        db.asset.create({ data: { symbol: 'USDT', name: 'Tether', decimals: 6 } }),
    ])
    for (const [base, quote] of [[btc, usdt], [eth, usdt], [btc, eth]] as const) {
        await db.tradingPair.create({ data: {
            symbol: base.symbol + '/' + quote.symbol, baseAssetId: base.id, quoteAssetId: quote.id,
            priceDecimals: quote === eth ? 6 : 2, quantityDecimal: 8,
        } })
    }
}

export async function createTrader(db: PrismaClient, label: string) {
    const assets = await db.asset.findMany()
    return db.user.create({ data: {
        email: label + '@example.invalid', password: 'disabled-test-account',
        wallets: { create: assets.map(asset => ({ assetId: asset.id })) },
    }, include: { wallets: true } })
}

// Fixture wallets start at zero, so ledger sums must equal current balances.
export async function reconcileWallet(db: PrismaClient, walletId: string) {
    const wallet = await db.wallet.findUniqueOrThrow({ where: { id: walletId } })
    const { _sum } = await db.ledgerEntry.aggregate({
        where: { walletId }, _sum: { availableDelta: true, lockedDelta: true },
    })
    assert.ok(wallet.availableBalance.gte(0) && wallet.lockedBalance.gte(0))
    assert.ok(wallet.availableBalance.eq(_sum.availableDelta ?? 0))
    assert.ok(wallet.lockedBalance.eq(_sum.lockedDelta ?? 0))
}
