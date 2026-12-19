import { readFile } from 'node:fs/promises'
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { Client } from 'pg'
import { testDatabase } from './database.js'
import { createMarkets, createTrader } from './fixtures.js'
import { reconcile } from '../src/db/reconciliation.js'

test('financial checks and reconciliation on disposable PostgreSQL', async t => {
    const db = await testDatabase(t)
    const { creditWallet, debitWallet } = await import('../src/modules/ledger/ledger.repository.js')
    const { placeOrder, cancelOrder } = await import('../src/modules/order/order.service.js')
    const { initializeSocket } = await import('../src/socket/socket.js')
    const io = initializeSocket(createServer())
    t.after(async () => { await io.close() })
    const client = new Client({ connectionString: process.env.DATABASE_URL! })
    await client.connect()
    t.after(() => client.end())
    await createMarkets(db)
    const buyer = await createTrader(db, 'account-buyer')
    const seller = await createTrader(db, 'account-seller')
    await creditWallet(buyer.id, 'USDT', '500', 'buyer-funding')
    await debitWallet(buyer.id, 'USDT', '1', 'buyer-withdraw')
    await creditWallet(seller.id, 'BTC', '2', 'seller-funding')
    await creditWallet(buyer.id, 'ETH', '123456789012345678.123456789012345678', 'large')
    const bid = await placeOrder(buyer.id, 'BTC/USDT', 'BUY', 'LIMIT', '100.01', '1', 'bid')
    await placeOrder(seller.id, 'BTC/USDT', 'SELL', 'LIMIT', '100', '0.010001', 'ask')
    const ask = await placeOrder(seller.id, 'BTC/USDT', 'SELL', 'LIMIT', '110', '1', 'resting')
    await placeOrder(buyer.id, 'ETH/USDT', 'BUY', 'LIMIT', '10', '2', 'second-pair')

    await t.test('partial fills, cumulative rounding, shared reserves, fees and funding agree', async () => {
        assert.deepEqual(await reconcile(client), [])
        const wallet = await db.wallet.findFirstOrThrow({ where: { userId: buyer.id, asset: { symbol: 'USDT' } } })
        assert.equal(wallet.lockedBalance.toFixed(), '119.009799')
    })

    await t.test('migration validates populated tables atomically and leaves bad rows intact', async () => {
        const sql = await readFile(new URL('../prisma/migrations/20261219000000_financial_checks/migration.sql', import.meta.url), 'utf8')
        // Work on separate populated copies without the new constraints.
        await client.query('CREATE SCHEMA historical')
        const tables = ['Wallet', 'ExchangeFeeWallet', 'FeeLedgerEntry', 'Asset', 'TradingPair', 'Order', 'Trade', 'LedgerEntry']
        for (const table of tables) {
            await client.query('CREATE TABLE historical."' + table + '" AS TABLE public."' + table + '"')
        }
        await client.query('SET search_path TO historical')
        try {
            await client.query(`UPDATE "LedgerEntry" SET "lockedDelta" = 1 WHERE type = 'DEPOSIT'`)
            await assert.rejects(client.query(sql), { code: '23514', constraint: 'ledger_movement' })
            await client.query('ROLLBACK')
            const rows = await client.query(`SELECT count(*) FROM "LedgerEntry" WHERE type = 'DEPOSIT' AND "lockedDelta" = 1`)
            assert.equal(rows.rows[0].count, '3')
            const checks = await client.query(`SELECT conname FROM pg_constraint WHERE connamespace = 'historical'::regnamespace`)
            assert.equal(checks.rowCount, 0)
            await client.query(`UPDATE "LedgerEntry" SET "lockedDelta" = 0 WHERE type = 'DEPOSIT'`)
            await client.query(sql)
            const after = await client.query(`SELECT conname FROM pg_constraint WHERE connamespace = 'historical'::regnamespace AND convalidated`)
            assert.equal(after.rowCount, 8)
        } finally {
            await client.query('RESET search_path')
        }
    })

    const invalid = [
        ['wallet_nonnegative', `UPDATE "Wallet" SET "availableBalance" = -1`],
        ['wallet_nonnegative', `UPDATE "Wallet" SET "lockedBalance" = -1`],
        ['wallet_nonnegative', `UPDATE "Wallet" SET "lockedBalance" = 'NaN'`],
        ['fee_wallet_nonnegative', `UPDATE "ExchangeFeeWallet" SET balance = -1`],
        ['fee_entry_positive', `UPDATE "FeeLedgerEntry" SET amount = 0`],
        ['asset_precision', `UPDATE "Asset" SET decimals = 19`],
        ['pair_precision', `UPDATE "TradingPair" SET "priceDecimals" = -1`],
        ['order_amounts', `UPDATE "Order" SET "filledQuantity" = quantity + 1`],
        ['order_amounts', `UPDATE "Order" SET "filledQuantity" = -1`],
        ['order_amounts', `UPDATE "Order" SET quantity = 0 WHERE "idempotencyKey" = 'resting'`],
        ['order_amounts', `UPDATE "Order" SET price = NULL`],
        ['trade_amounts', `UPDATE "Trade" SET "quoteQuantity" = 0`],
        ['trade_amounts', `UPDATE "Trade" SET "buyerFee" = quantity + 1`],
        ['trade_amounts', `UPDATE "Trade" SET "sellerFee" = -1`],
        ['ledger_movement', `UPDATE "LedgerEntry" SET "lockedDelta" = 0 WHERE type = 'LOCK'`],
        ['ledger_movement', `UPDATE "LedgerEntry" SET "availableDelta" = 1 WHERE type = 'WITHDRAWAL'`],
    ] as const
    await t.test('direct writes fail at the named database constraint', async () => {
        for (const [constraint, sql] of invalid) {
            await assert.rejects(client.query(sql), { code: '23514', constraint }, sql)
        }
        assert.deepEqual(await reconcile(client), [])
    })

    await t.test('reports independent accounting discrepancies without repairing them', async () => {
        await client.query('BEGIN')
        try {
            await client.query(`
                UPDATE "Wallet" SET "availableBalance" = "availableBalance" - 1, "lockedBalance" = "lockedBalance" + 1
                    WHERE "assetId" = (SELECT id FROM "Asset" WHERE symbol = 'ETH') AND "availableBalance" > 1;
                UPDATE "Order" SET "filledQuantity" = 0 WHERE "idempotencyKey" = 'bid';
                UPDATE "ExchangeFeeWallet" SET balance = balance + 1 WHERE "assetId" = (SELECT id FROM "Asset" WHERE symbol = 'BTC');
            `)
            const issues = await reconcile(client)
            assert.deepEqual(issues.map(i => i.check + '/' + i.asset).sort(), [
                'asset.conservation/BTC', 'fee.balance/BTC', 'order.filled/BTC', 'wallet.available/ETH',
                'wallet.locked/ETH', 'wallet.reserve/ETH', 'wallet.reserve/USDT',
            ])
            assert.equal(issues.find(i => i.check === 'wallet.available')?.expected, '123456789012345678.123456789012345678')
            assert.deepEqual(await reconcile(client), issues)
        } finally {
            await client.query('ROLLBACK')
        }
    })

    await t.test('cancellation, market refunds and zero remaining reserve reconcile', async () => {
        await cancelOrder(buyer.id, bid.order.id, 'cancel-bid')
        await cancelOrder(seller.id, ask.order.id, 'cancel-ask')
        await placeOrder(buyer.id, 'BTC/USDT', 'BUY', 'MARKET', null, null, 'empty', '1')
        const tiny = await placeOrder(buyer.id, 'BTC/USDT', 'BUY', 'LIMIT', '1', '0.00000102', 'tiny')
        await placeOrder(seller.id, 'BTC/USDT', 'SELL', 'LIMIT', '1', '0.00000101', 'tiny-sell')
        assert.deepEqual(await reconcile(client), [])
        await cancelOrder(buyer.id, tiny.order.id, 'zero-unlock')
        assert.deepEqual(await reconcile(client), [])
    })

    await t.test('CLI distinguishes clean data from a one-unit discrepancy at 18 decimals', async () => {
        function run(status: number) {
            const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/reconcile.ts'], { encoding: 'utf8', timeout: 30000 })
            assert.equal(result.status, status, result.stderr)
            return JSON.parse(result.stdout)
        }
        assert.deepEqual(run(0), { ok: true, issues: [] })
        await client.query(`UPDATE "Wallet" SET "availableBalance" = "availableBalance" + 0.000000000000000001
            WHERE "assetId" = (SELECT id FROM "Asset" WHERE symbol = 'ETH') AND "availableBalance" > 1`)
        const report = run(1)
        assert.equal(report.ok, false)
        assert.deepEqual(report.issues.map((i: { check: string }) => i.check), ['asset.conservation', 'wallet.available'])
    })
})
