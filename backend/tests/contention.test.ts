import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { testDatabase } from './database.js'
import { createMarkets, createTrader, reconcileWallet } from './fixtures.js'

test('cross-pair settlement and admission priority', async t => {
    const db = await testDatabase(t)
    const { initializeSocket } = await import('../src/socket/socket.js')
    const io = initializeSocket(createServer())
    t.after(async () => { await io.close() })
    const { placeOrder, cancelOrder } = await import('../src/modules/order/order.service.js')
    const { depositToWallet } = await import('../src/modules/ledger/ledger.service.js')
    await createMarkets(db)

    async function trader(name: string, funds: [string, string][]) {
        const user = await createTrader(db, name)
        for (const [asset, amount] of funds) await depositToWallet(user.id, asset, amount, name + '-' + asset)
        return user.id
    }

    const limit = (id: string, pair: string, side: 'BUY' | 'SELL', price: string, key: string) =>
        placeOrder(id, pair, side, 'LIMIT', price, '1', key)

    await t.test('opposite cross-pair settlements roll back the deadlock victim', async () => {
        const a = await trader('cross-a', [['ETH', '1'], ['USDT', '100']])
        const b = await trader('cross-b', [['BTC', '1'], ['USDT', '100']])
        const btcAsk = await limit(b, 'BTC/USDT', 'SELL', '100', 'cross-btc-ask')
        const ethAsk = await limit(a, 'ETH/USDT', 'SELL', '100', 'cross-eth-ask')
        const feesBefore = await db.feeLedgerEntry.count()
        // Each taker holds its quote wallet when it reaches this trigger.
        // Shared advisory locks release both takers together into settlement.
        await db.$executeRawUnsafe(`
            CREATE FUNCTION cross_pair_gate() RETURNS trigger LANGUAGE plpgsql AS $gate$
            BEGIN
                PERFORM pg_advisory_xact_lock_shared(51203);
                RETURN NEW;
            END;
            $gate$
        `)
        await db.$executeRawUnsafe(`
            CREATE TRIGGER cross_pair_gate AFTER INSERT ON "LedgerEntry"
            FOR EACH ROW WHEN (NEW.type = 'LOCK') EXECUTE FUNCTION cross_pair_gate()
        `)
        const results: Promise<PromiseSettledResult<Awaited<ReturnType<typeof limit>>>>[] = []
        try {
            await db.$transaction(async tx => {
                await tx.$executeRaw`SELECT pg_advisory_xact_lock(51203)`
                const requests = [
                    () => limit(a, 'BTC/USDT', 'BUY', '100', 'cross-btc-buy'),
                    () => limit(b, 'ETH/USDT', 'BUY', '100', 'cross-eth-buy'),
                ]
                for (const run of requests) {
                    results.push(Promise.allSettled([run()]).then(([outcome]) => outcome!))
                }
                for (let attempt = 0; attempt < 250; attempt++) {
                    const [row] = await tx.$queryRaw<{ waiting: number }[]>`
                        SELECT count(*)::int AS waiting FROM pg_locks
                        WHERE locktype = 'advisory' AND objid = 51203 AND NOT granted
                          AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
                    `
                    if (row?.waiting === 2) return
                    await delay(10)
                }
                assert.fail('Both takers must hold the reserved wallet before settlement')
            })
        } finally {
            await Promise.all(results)
            await db.$executeRaw`DROP FUNCTION cross_pair_gate() CASCADE`
        }
        const outcomes = await Promise.all(results)
        const winner = outcomes.findIndex(result => result.status === 'fulfilled')
        const rejected = outcomes.find(result => result.status === 'rejected')
        assert.ok(winner >= 0 && rejected)
        assert.match(String(rejected.reason), /deadlock|40P01|write conflict/i)
        const resting = [btcAsk.order.id, ethAsk.order.id]
        const keys = ['cross-btc-buy', 'cross-eth-buy']
        const trade = await db.trade.findFirstOrThrow({ where: { sellOrderId: { in: resting } } })
        assert.equal(trade.sellOrderId, resting[winner])
        assert.equal(await db.trade.count({ where: { sellOrderId: { in: resting } } }), 1)
        assert.equal(await db.order.count({ where: { idempotencyKey: { in: keys } } }), 1)
        assert.equal(await db.ledgerEntry.count({ where: { idempotencyKey: { in: keys } } }), 1)
        assert.equal(await db.ledgerEntry.count({ where: { type: 'TRADE_SETTLEMENT', referenceId: trade.id } }), 4)
        assert.equal(await db.feeLedgerEntry.count(), feesBefore + 2)
        const untouched = await db.order.findUniqueOrThrow({ where: { id: resting[1 - winner]! } })
        assert.equal(untouched.status, 'OPEN')
        assert.ok(untouched.filledQuantity.isZero())
        for (const wallet of await db.wallet.findMany({ where: { userId: { in: [a, b] } } })) {
            await reconcileWallet(db, wallet.id)
        }
        await cancelOrder(untouched.userId, untouched.id, 'cross-cleanup')
    })

    await t.test('cross-pair trades with separate traders reconcile shared fees', async () => {
        const btcBuyer = await trader('fee-btc-buyer', [['USDT', '100']])
        const ethBuyer = await trader('fee-eth-buyer', [['USDT', '100']])
        const btcSeller = await trader('fee-btc-seller', [['BTC', '1']])
        const ethSeller = await trader('fee-eth-seller', [['ETH', '1']])
        await limit(btcSeller, 'BTC/USDT', 'SELL', '100', 'fee-btc-ask')
        await limit(ethSeller, 'ETH/USDT', 'SELL', '100', 'fee-eth-ask')
        const feeWallet = await db.exchangeFeeWallet.findFirstOrThrow({ where: { asset: { symbol: 'USDT' } } })
        let pending: Promise<PromiseSettledResult<Awaited<ReturnType<typeof limit>>>[]> | undefined
        try {
            await db.$transaction(async tx => {
                await tx.$queryRaw`SELECT id FROM "ExchangeFeeWallet" WHERE id = ${feeWallet.id} FOR UPDATE`
                pending = Promise.allSettled([
                    limit(btcBuyer, 'BTC/USDT', 'BUY', '100', 'fee-btc-buy'),
                    limit(ethBuyer, 'ETH/USDT', 'BUY', '100', 'fee-eth-buy'),
                ])
                for (let attempt = 0; attempt < 250; attempt++) {
                    await tx.$executeRaw`SELECT pg_stat_clear_snapshot()`
                    const [row] = await tx.$queryRaw<{ waiting: number }[]>`
                        SELECT count(DISTINCT pid)::int AS waiting FROM pg_locks
                        WHERE NOT granted AND pid IN
                        (SELECT pid FROM pg_stat_activity WHERE datname = current_database())
                    `
                    if (row?.waiting === 2) return
                    await delay(10)
                }
                assert.fail('Expected both trades to wait on shared fee collection')
            })
        } finally {
            await pending
        }
        assert.ok(pending)
        const outcomes = await pending
        for (const outcome of outcomes) {
            if (outcome.status === 'rejected') throw outcome.reason
            assert.equal(outcome.value.trades.length, 1)
        }
        const updated = await db.exchangeFeeWallet.findUniqueOrThrow({
            where: { id: feeWallet.id }, include: { entries: true },
        })
        assert.ok(updated.balance.sub(feeWallet.balance).eq('0.2'))
        const total = updated.entries.reduce((sum, entry) => sum.add(entry.amount), updated.balance.mul(0))
        assert.ok(updated.balance.eq(total))
    })

    await t.test('a PostgreSQL lock timeout rolls back a placed order and reservation', async () => {
        const buyer = await trader('timeout', [['USDT', '100']])
        await db.$executeRawUnsafe(`
            CREATE FUNCTION timeout_gate() RETURNS trigger LANGUAGE plpgsql AS $gate$
            BEGIN
                PERFORM set_config('lock_timeout', '200ms', true);
                PERFORM pg_advisory_xact_lock(51204);
                RETURN NEW;
            END;
            $gate$
        `)
        await db.$executeRawUnsafe(`
            CREATE TRIGGER timeout_gate AFTER INSERT ON "LedgerEntry"
            FOR EACH ROW WHEN (NEW.type = 'LOCK') EXECUTE FUNCTION timeout_gate()
        `)
        try {
            await db.$transaction(async tx => {
                await tx.$executeRaw`SELECT pg_advisory_xact_lock(51204)`
                await assert.rejects(limit(buyer, 'BTC/USDT', 'BUY', '100', 'timeout-order'), /lock timeout|55P03/i)
            })
        } finally {
            await db.$executeRaw`DROP FUNCTION timeout_gate() CASCADE`
        }
        assert.equal(await db.order.count({ where: { userId: buyer } }), 0)
        assert.equal(await db.ledgerEntry.count({ where: { idempotencyKey: 'timeout-order' } }), 0)
        const wallet = await db.wallet.findFirstOrThrow({ where: { userId: buyer, asset: { symbol: 'USDT' } } })
        assert.ok(wallet.availableBalance.eq(100) && wallet.lockedBalance.isZero())
        await reconcileWallet(db, wallet.id)
    })

    for (const tie of [false, true]) {
        await t.test(tie ? 'FIFO with tied admission timestamps' : 'FIFO with distinct admission timestamps', async subtest => {
            const label = tie ? 'tie' : 'fifo'
            const earlier = await trader(label + '-early', [['BTC', '1']])
            const later = await trader(label + '-late', [['BTC', '1']])
            const taker = await trader(label + '-taker', [['USDT', '100']])
            // Give the later order the smaller UUID to distinguish admission order
            // from the UUID tie-breaker. Use static SQL in the test database.
            await db.$executeRawUnsafe(`
                CREATE FUNCTION admission_fixture() RETURNS trigger LANGUAGE plpgsql AS $fixture$
                BEGIN
                    IF NEW."idempotencyKey" = 'tie-early' THEN
                        NEW.id := 'f0000000-0000-4000-8000-000000000004';
                        NEW."createdAt" := '2026-01-01 00:00:00';
                    ELSIF NEW."idempotencyKey" = 'fifo-early' THEN
                        NEW.id := 'f0000000-0000-4000-8000-000000000001';
                        NEW."createdAt" := '2026-01-01 00:00:00';
                    ELSIF NEW."idempotencyKey" = 'tie-late' THEN
                        NEW.id := '00000000-0000-4000-8000-000000000002';
                        NEW."createdAt" := '2026-01-01 00:00:00';
                    ELSIF NEW."idempotencyKey" = 'fifo-late' THEN
                        NEW.id := '00000000-0000-4000-8000-000000000003';
                        NEW."createdAt" := '2026-01-01 00:00:01';
                    END IF;
                    RETURN NEW;
                END;
                $fixture$
            `)
            await db.$executeRawUnsafe(`
                CREATE TRIGGER admission_fixture BEFORE INSERT ON "Order"
                FOR EACH ROW EXECUTE FUNCTION admission_fixture()
            `)
            const makers = []
            try {
                makers.push(await limit(earlier, 'BTC/USDT', 'SELL', '100', label + '-early'))
                makers.push(await limit(later, 'BTC/USDT', 'SELL', '100', label + '-late'))
            } finally {
                await db.$executeRaw`DROP FUNCTION admission_fixture() CASCADE`
            }
            const result = await limit(taker, 'BTC/USDT', 'BUY', '100', label + '-buy')
            assert.equal(result.trades.length, 1)
            const settled = result.trades[0]!.sellOrderId
            assert.ok(makers.some(maker => maker.order.id === settled))
            assert.equal(settled, makers[0]!.order.id)
            const admitted = await db.order.findMany({
                where: { id: { in: makers.map(maker => maker.order.id) } },
                orderBy: { admissionSequence: 'asc' },
            })
            assert.deepEqual(admitted.map(order => order.id), makers.map(maker => maker.order.id))
            if (tie) assert.equal(admitted[0]!.createdAt.getTime(), admitted[1]!.createdAt.getTime())
            const other = makers.find(maker => maker.order.id !== settled)!
            const order = await db.order.findUniqueOrThrow({ where: { id: other.order.id } })
            assert.equal(order.status, 'OPEN')
            await cancelOrder(order.userId, order.id, label + '-cleanup')
        })
    }
})
