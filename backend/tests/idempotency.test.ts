import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { testDatabase } from './database.js'
import { createMarkets, createTrader } from './fixtures.js'

test('idempotency on isolated PostgreSQL', async t => {
    const db = await testDatabase(t)
    const { placeOrder, cancelOrder } = await import('../src/modules/order/order.service.js')
    const { depositToWallet, withdrawFromWallet } = await import('../src/modules/ledger/ledger.service.js')
    const { initializeSocket } = await import('../src/socket/socket.js')
    const io = initializeSocket(createServer())
    t.after(async () => { await io.close() })
    await createMarkets(db)

    async function trader(label: string, symbol: string, amount: string) {
        const user = await createTrader(db, label)
        const funding = await depositToWallet(user.id, symbol, amount, label + '-fund')
        return { id: user.id, walletId: funding.wallet.id }
    }

    const bid = (id: string, key: string, symbol = 'BTC/USDT', price = '100') =>
        placeOrder(id, symbol, 'BUY', 'LIMIT', price, '1', key)
    const conflict = { statusCode: 409 }

    async function financialState() {
        return Promise.all([
            db.order.findMany({ orderBy: { id: 'asc' } }),
            db.wallet.findMany({ orderBy: { id: 'asc' } }),
            db.ledgerEntry.findMany({ orderBy: { id: 'asc' } }),
            db.trade.findMany({ orderBy: { id: 'asc' } }),
            db.feeLedgerEntry.findMany({ orderBy: { id: 'asc' } }),
            db.exchangeFeeWallet.findMany({ orderBy: { id: 'asc' } }),
        ])
    }

    async function withoutWrites(check: () => Promise<void>) {
        const before = await financialState()
        try {
            await check()
        } finally {
            assert.deepEqual(await financialState(), before)
        }
    }

    // The first request must be blocked on its wallet before the second starts.
    // Releasing both waiters together exercises the concurrent paths.
    async function race<T>(walletId: string, first: () => Promise<T>, second: () => Promise<T>) {
        const pending: Promise<PromiseSettledResult<T>[]>[] = []
        try {
            await db.$transaction(async tx => {
                const rows = await tx.$queryRaw<{ id: string }[]>
                    `SELECT id FROM "Wallet" WHERE id = ${walletId} FOR UPDATE`
                assert.equal(rows.length, 1)
                for (const run of [first, second]) {
                    pending.push(Promise.allSettled([run()]))
                    const deadline = Date.now() + 3000
                    let waiting = 0
                    while (Date.now() < deadline) {
                        const [row] = await tx.$queryRaw<{ waiting: number }[]>`
                            SELECT count(DISTINCT pid)::int AS waiting FROM pg_locks
                            WHERE NOT granted AND pid IN
                            (SELECT pid FROM pg_stat_activity WHERE datname = current_database())
                        `
                        waiting = row?.waiting ?? 0
                        if (waiting === pending.length) break
                        await tx.$executeRaw`SELECT pg_stat_clear_snapshot()`
                        await delay(10)
                    }
                    assert.equal(waiting, pending.length, 'both requests reached the database lock barrier')
                }
            }, { timeout: 10000 })
        } finally {
            await Promise.all(pending)
        }
        return (await Promise.all(pending)).map(([result]) => result!)
    }

    await t.test('funding replays preserve ledger identity and reject conflicts', async () => {
        const user = await trader('funding', 'USDT', '100')
        const other = await trader('funding-other', 'USDT', '100')
        const deposit = await depositToWallet(user.id, 'USDT', '10', 'deposit-key')
        const withdrawal = await withdrawFromWallet(user.id, 'USDT', '20', 'withdraw-key')
        await withoutWrites(async () => {
            const depositReplay = await depositToWallet(user.id, 'USDT', '010.00', 'deposit-key')
            assert.equal(depositReplay.alreadyProcessed, true)
            assert.equal(depositReplay.ledgerEntry.id, deposit.ledgerEntry.id)
            const withdrawalReplay = await withdrawFromWallet(user.id, 'USDT', '020.00', 'withdraw-key')
            assert.equal(withdrawalReplay.alreadyProcessed, true)
            assert.equal(withdrawalReplay.ledgerEntry.id, withdrawal.ledgerEntry.id)
            await assert.rejects(depositToWallet(user.id, 'USDT', '11', 'deposit-key'), conflict)
            await assert.rejects(depositToWallet(other.id, 'USDT', '10', 'deposit-key'), conflict)
            await assert.rejects(depositToWallet(user.id, 'ETH', '10', 'deposit-key'), conflict)
            await assert.rejects(withdrawFromWallet(user.id, 'USDT', '10', 'deposit-key'), conflict)
        })
    })

    await t.test('concurrent identical LIMIT orders place one order and reserve once', async () => {
        const { id, walletId } = await trader('limit', 'USDT', '100')
        const run = () => bid(id, 'limit-key')
        const results = await race(walletId, run, run)
        const responses = results.map(result => {
            if (result.status === 'rejected') throw result.reason
            return result.value
        })
        assert.deepEqual(responses.map(r => r.alreadyProcessed).sort(), [false, true])
        const orderId = responses[0]!.order.id
        assert.equal(responses[1]!.order.id, orderId)
        assert.equal(await db.order.count({ where: { userId: id } }), 1)
        const lock = await db.ledgerEntry.findUniqueOrThrow({ where: { idempotencyKey: 'limit-key' } })
        assert.equal(lock.referenceId, orderId)
        assert.ok(lock.lockedDelta.eq(100))
        const wallet = await db.wallet.findUniqueOrThrow({ where: { id: walletId } })
        assert.ok(wallet.availableBalance.isZero() && wallet.lockedBalance.eq(100))

        const other = await trader('limit-other', 'USDT', '100')
        await withoutWrites(async () => {
            await assert.rejects(bid(id, 'limit-key', 'BTC/USDT', '99'), conflict)
            await assert.rejects(bid(id, 'limit-key', 'ETH/USDT'), conflict)
            await assert.rejects(bid(other.id, 'limit-key'), conflict)
        })
        const cancellation = await cancelOrder(id, orderId, 'cancel-key')
        assert.equal(cancellation.alreadyProcessed, false)
        await withoutWrites(async () => {
            const replay = await cancelOrder(id, orderId, 'cancel-key')
            assert.equal(replay.alreadyProcessed, true)
            const orderReplay = await run()
            assert.equal(orderReplay.order.id, orderId)
            assert.equal(orderReplay.order.status, 'CANCELLED')
            assert.equal(orderReplay.alreadyProcessed, true)
        })
    })

    await t.test('filled order retries leave financial state and broadcasts unchanged', async subtest => {
        const seller = await trader('execution-seller', 'BTC', '2')
        const buyer = await trader('execution-buyer', 'USDT', '200')
        const events = subtest.mock.method(io.sockets.adapter, 'broadcast')
        for (const type of ['LIMIT', 'MARKET'] as const) {
            await placeOrder(seller.id, 'BTC/USDT', 'SELL', 'LIMIT', '100', '1', type + '-ask')
            const run = () => type === 'LIMIT' ? bid(buyer.id, 'filled-limit')
                : placeOrder(buyer.id, 'BTC/USDT', 'BUY', 'MARKET', null, null, 'filled-market', '100')
            events.mock.resetCalls()
            const original = await run()
            assert.equal(original.order.status, 'FILLED')
            assert.equal(original.trades.length, 1)
            assert.deepEqual(events.mock.calls.map(call => call.arguments[0].data[0]), [
                'market:orderbook', 'market:trade', 'market:ticker',
            ])
            const before = await financialState()
            events.mock.resetCalls()
            const [result] = await Promise.allSettled([run()])
            assert.deepEqual(await financialState(), before)
            assert.equal(events.mock.callCount(), 0)
            const checkReplay = () => {
                assert.ok(result)
                if (result.status === 'rejected') throw result.reason
                assert.equal(result.value.order.id, original.order.id)
                assert.equal(result.value.order.status, 'FILLED')
                assert.equal(result.value.alreadyProcessed, true)
                assert.equal(result.value.trades.length, 0)
            }
            if (type === 'LIMIT') {
                checkReplay()
            } else {
                await subtest.test('identical filled MARKET BUY is accepted as a replay', checkReplay)
            }
        }
    })

    await t.test('legacy MARKET BUY identifies the full request budget from its LOCK', async () => {
        const seller = await trader('legacy-seller', 'BTC', '1')
        const buyer = await trader('legacy-buyer', 'USDT', '100')
        await placeOrder(seller.id, 'BTC/USDT', 'SELL', 'LIMIT', '80', '1', 'legacy-ask')
        const buy = (budget: string) =>
            placeOrder(buyer.id, 'BTC/USDT', 'BUY', 'MARKET', null, null, 'legacy-bid', budget)
        const placed = await buy('100')
        assert.equal(placed.order.status, 'EXPIRED')
        assert.equal(placed.trades[0]?.quoteQuantity, '80')
        const stored = await db.order.findUniqueOrThrow({ where: { id: placed.order.id } })
        assert.ok(stored.quoteAmount?.eq(100))
        await db.order.update({ where: { id: stored.id }, data: { quoteAmount: null } })
        await withoutWrites(async () => {
            const replay = await buy('100')
            assert.equal(replay.order.id, stored.id)
            assert.equal(replay.alreadyProcessed, true)
            await assert.rejects(buy('80'), conflict)
        })
    })

    for (const [operation, amount] of [['deposit', '0.00000001'], ['withdrawal', '0.000000000000000001']] as const) {
        await t.test('small ' + operation + ' keeps one ledger entry', async subtest => {
            const { id } = await trader('tiny-' + operation, operation === 'deposit' ? 'BTC' : 'ETH', '1')
            const run = () => (operation === 'deposit'
                ? depositToWallet(id, 'BTC', amount, 'tiny-deposit')
                : withdrawFromWallet(id, 'ETH', amount, 'tiny-withdrawal'))
            const original = await run()
            assert.equal(original.alreadyProcessed, false)
            const before = await financialState()
            const [replay] = await Promise.allSettled([run()])
            assert.deepEqual(await financialState(), before)
            await subtest.test('replay accepts the equivalent Decimal amount', () => {
                assert.equal(replay?.status, 'fulfilled')
                assert.equal(replay.value.alreadyProcessed, true)
                assert.equal(replay.value.ledgerEntry.id, original.ledgerEntry.id)
            })
        })
    }

    await t.test('deposit using an unlock key leaves balances unchanged', async subtest => {
        const { id } = await trader('unlock-key', 'USDT', '100')
        const order = await bid(id, 'unlock-bid')
        await cancelOrder(id, order.order.id, 'unlock-as-deposit')
        const before = await financialState()
        const [replay] = await Promise.allSettled([depositToWallet(id, 'USDT', '100', 'unlock-as-deposit')])
        assert.deepEqual(await financialState(), before)
        await subtest.test('deposit rejects a key belonging to an UNLOCK', () => {
            assert.equal(replay?.status, 'rejected')
            assert.equal(replay.reason.statusCode, 409)
        })
    })

    await t.test('concurrent 80 USDT withdrawal retry debits once from 100', async subtest => {
        const { id, walletId } = await trader('withdraw-race', 'USDT', '100')
        const run = () => withdrawFromWallet(id, 'USDT', '80', 'same-withdrawal')
        const [first, second] = await race(walletId, run, run)
        assert.equal(first?.status, 'fulfilled')
        assert.equal(first.value.alreadyProcessed, false)
        const wallet = await db.wallet.findUniqueOrThrow({ where: { id: walletId }, include: { ledgerEntries: true } })
        assert.ok(wallet.availableBalance.eq(20) && wallet.lockedBalance.isZero())
        assert.equal(wallet.ledgerEntries.filter(entry => entry.type === 'WITHDRAWAL').length, 1)
        await subtest.test('overlapping withdrawal returns a verified replay', () => {
            assert.equal(second?.status, 'fulfilled')
            assert.equal(second.value.alreadyProcessed, true)
            assert.equal(second.value.ledgerEntry.id, first.value.ledgerEntry.id)
        })
    })

    await t.test('concurrent cross-pair key conflict creates only one order', async subtest => {
        const { id, walletId } = await trader('cross-pair', 'USDT', '200')
        const [first, second] = await race(walletId,
            () => bid(id, 'cross-key'), () => bid(id, 'cross-key', 'ETH/USDT'))
        assert.equal(first?.status, 'fulfilled')
        assert.equal(await db.order.count({ where: { userId: id } }), 1)
        const wallet = await db.wallet.findUniqueOrThrow({ where: { id: walletId }, include: { ledgerEntries: true } })
        assert.ok(wallet.availableBalance.eq(100) && wallet.lockedBalance.eq(100))
        assert.equal(wallet.ledgerEntries.filter(entry => entry.type === 'LOCK').length, 1)
        await subtest.test('cross-pair request returns a controlled conflict', () => {
            assert.equal(second?.status, 'rejected')
            assert.equal(second.reason.statusCode, 409)
        })
    })
})
