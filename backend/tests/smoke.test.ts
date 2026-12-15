import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { Client } from 'pg'
import { testDatabase, verifyIdentity } from './database.js'
import { createMarkets, createTrader, reconcileWallet } from './fixtures.js'

test('reject absent, non-test and mismatched identities', () => {
    const name = 'cex_test_' + 'a'.repeat(20)
    assert.throws(() => verifyIdentity(undefined, name))
    assert.throws(() => verifyIdentity([{ db: 'dev', role: 'dev' }], 'dev'))
    assert.throws(() => verifyIdentity([{ db: name, role: 'other' }], name))
    assert.throws(() => verifyIdentity([{ db: 'other', role: name }], name))
})

test('fresh PostgreSQL accepts migrations, markets and a reconciled deposit', async t => {
    const db = await testDatabase(t)
    assert.equal(await db.user.count(), 0)
    await createMarkets(db)
    assert.equal(await db.tradingPair.count(), 3)
    const trader = await createTrader(db, 'smoke')
    assert.equal(trader.wallets.length, 3)
    const { creditWallet } = await import('../src/modules/ledger/ledger.repository.js')
    await creditWallet(trader.id, 'USDT', '100', 'smoke-deposit')
    const entry = await db.ledgerEntry.findUniqueOrThrow({
        where: { idempotencyKey: 'smoke-deposit' }, include: { wallet: { include: { asset: true } } },
    })
    assert.equal(entry.type, 'DEPOSIT')
    assert.equal(entry.wallet.userId, trader.id)
    assert.equal(entry.wallet.asset.symbol, 'USDT')
    assert.ok(entry.wallet.availableBalance.eq(100))
    assert.ok(entry.wallet.lockedBalance.isZero())
    for (const wallet of trader.wallets) await reconcileWallet(db, wallet.id)

    await t.test('ordering migration backfills a populated schema and advances both sequences', async () => {
        // The application database above is disposable and has verified identity.
        // A second schema holds pre-migration rows without altering its migrated tables.
        const client = new Client({ connectionString: process.env.DATABASE_URL! })
        await client.connect()
        try {
            await client.query(`
                CREATE SCHEMA sequence_backfill_test;
                SET search_path TO sequence_backfill_test;
                CREATE TABLE "Order" (id text PRIMARY KEY, "createdAt" timestamp NOT NULL);
                CREATE TABLE "Trade" (id text PRIMARY KEY, "createdAt" timestamp NOT NULL, "tradingPairId" text NOT NULL);
                INSERT INTO "Order" VALUES ('z', '2025-01-01'), ('b', '2025-01-02'), ('a', '2025-01-02');
                INSERT INTO "Trade" SELECT id, "createdAt", 'market' FROM "Order";
            `)
            const sql = await readFile(new URL('../prisma/migrations/20261215120000_add_market_sequences/migration.sql', import.meta.url), 'utf8')
            await client.query(sql)
            await client.query(`
                INSERT INTO "Order" (id, "createdAt") VALUES ('new', '2025-01-01');
                INSERT INTO "Trade" (id, "createdAt", "tradingPairId") VALUES ('new', '2025-01-01', 'market');
            `)
            const orders = await client.query('SELECT id, "admissionSequence" AS ordinal FROM "Order" ORDER BY ordinal')
            const trades = await client.query('SELECT id, "executionSequence" AS ordinal FROM "Trade" ORDER BY ordinal')
            const expected = ['z', 'a', 'b', 'new'].map((id, index) => ({ id, ordinal: String(index + 1) }))
            assert.deepEqual(orders.rows, expected)
            assert.deepEqual(trades.rows, expected)
        } finally {
            await client.end()
        }
    })
})
