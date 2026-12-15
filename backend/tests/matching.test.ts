import test from 'node:test'
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { testDatabase } from './database.js'
import { createMarkets, createTrader, reconcileWallet } from './fixtures.js'

type Side = 'BUY' | 'SELL'
type Request = () => Promise<{ alreadyProcessed: boolean; order: { id: string } }>
const symbol = 'BTC/USDT'

test('matching and cancellation concurrency on isolated PostgreSQL', async t => {
    const db = await testDatabase(t)
    const { placeOrder, cancelOrder } = await import('../src/modules/order/order.service.js')
    const { lockTradingPair } = await import('../src/modules/order/order-book.repository.js')
    const { depositToWallet } = await import('../src/modules/ledger/ledger.service.js')
    const { initializeSocket, getIO } = await import('../src/socket/socket.js')
    initializeSocket(createServer())
    t.after(async () => { await getIO().close() })
    await createMarkets(db)
    const pair = await db.tradingPair.findUniqueOrThrow({ where: { symbol } })

    async function race(first: Request, second: Request) {
        const outcomes: Promise<PromiseSettledResult<Awaited<ReturnType<Request>>>[]>[] = []
        try {
            await db.$transaction(async tx => {
                await lockTradingPair(tx, pair.id)
                // Queue each request on the same pair before releasing the lock.
                for (const request of [first, second]) {
                    outcomes.push(Promise.allSettled([request()]))
                    const deadline = Date.now() + 3000
                    let waiting = 0
                    while (Date.now() < deadline) {
                        await tx.$executeRaw`SELECT pg_stat_clear_snapshot()`
                        const [row] = await tx.$queryRaw<{ waiting: number }[]>`
                            SELECT count(*)::int AS waiting FROM pg_stat_activity
                            WHERE datname = current_database() AND wait_event_type = 'Lock'
                              AND query LIKE '%"TradingPair"%FOR UPDATE%'
                        `
                        waiting = row?.waiting ?? 0
                        if (waiting === outcomes.length) break
                        await delay(10)
                    }
                    assert.equal(waiting, outcomes.length, 'requests queued on the trading pair lock')
                }
            }, { timeout: 10000 })
        } finally {
            await Promise.all(outcomes)
        }
        return (await Promise.all(outcomes)).map(([result]) => result!)
    }

    function success(result: Awaited<ReturnType<typeof race>>[number] | undefined) {
        assert.ok(result)
        if (result.status === 'rejected') throw result.reason
        return result.value
    }

    const limit = (userId: string, side: Side, price: string, quantity: string, key: string) =>
        placeOrder(userId, symbol, side, 'LIMIT', price, quantity, key)

    async function trader(subtest: TestContext, name: string, asset: string, amount: string) {
        const user = await createTrader(db, name)
        await depositToWallet(user.id, asset, amount, name + '-fund')
        subtest.after(async () => {
            const orders = await db.order.findMany({
                where: { userId: user.id, status: { in: ['OPEN', 'PARTIALLY_FILLED'] } },
            })
            for (const order of orders) await cancelOrder(user.id, order.id, 'cleanup-' + order.id)
        })
        return user.id
    }

    async function balances(userId: string, expected: [string, string, string, string]) {
        const wallets = await db.wallet.findMany({ where: { userId }, include: { asset: true } })
        assert.equal(wallets.length, 3)
        for (const wallet of wallets) {
            const [available, locked] = wallet.asset.symbol === 'BTC' ? expected.slice(0, 2)
                : wallet.asset.symbol === 'USDT' ? expected.slice(2) : ['0', '0']
            assert.ok(wallet.availableBalance.eq(available!), wallet.asset.symbol + ' available balance')
            assert.ok(wallet.lockedBalance.eq(locked!), wallet.asset.symbol + ' locked balance')
            await reconcileWallet(db, wallet.id)
        }
    }

    async function orderState(id: string, status: string, filled: string) {
        const order = await db.order.findUniqueOrThrow({ where: { id } })
        assert.equal(order.status, status)
        assert.ok(order.filledQuantity.eq(filled))
        assert.ok(order.filledQuantity.lte(order.quantity))
    }

    async function settlement(makerId: string, takerId: string, makerSide: Side) {
        const trades = await db.trade.findMany({
            where: { OR: [{ buyOrderId: makerId }, { sellOrderId: makerId }] },
            include: { feeEntries: { include: { feeWallet: { include: { asset: true } } } } },
        })
        assert.equal(trades.length, 1)
        const trade = trades[0]!
        const makerBuys = makerSide === 'BUY'
        assert.equal(trade.buyOrderId, makerBuys ? makerId : takerId)
        assert.equal(trade.sellOrderId, makerBuys ? takerId : makerId)
        assert.equal(trade.buyerRole, makerBuys ? 'MAKER' : 'TAKER')
        assert.equal(trade.sellerRole, makerBuys ? 'TAKER' : 'MAKER')
        assert.ok(trade.price.eq(80) && trade.quantity.eq(1) && trade.quoteQuantity.eq(80))
        assert.ok(trade.buyerFee?.eq('0.001') && trade.sellerFee?.eq('0.08'))
        assert.equal(trade.feeEntries.length, 2)
        for (const [symbol, amount, role, traderId] of [
            ['BTC', '0.001', trade.buyerRole, trade.buyerId],
            ['USDT', '0.08', trade.sellerRole, trade.sellerId],
        ] as const) {
            const entry = trade.feeEntries.find(entry => entry.feeWallet.asset.symbol === symbol)
            assert.ok(entry)
            assert.ok(entry.amount.eq(amount))
            assert.equal(entry.role, role)
            assert.equal(entry.traderId, traderId)
        }
        assert.equal(await db.ledgerEntry.count({ where: {
            type: 'TRADE_SETTLEMENT', referenceType: 'TRADE', referenceId: trade.id,
        } }), 4)
    }

    async function unlock(orderId: string, amount: string) {
        const entries = await db.ledgerEntry.findMany({
            where: { referenceId: orderId, referenceType: 'ORDER', type: 'UNLOCK' },
        })
        assert.equal(entries.length, 1)
        assert.ok(entries[0]!.availableDelta.eq(amount))
        assert.ok(entries[0]!.lockedDelta.eq('-' + amount))
    }

    for (const makerSide of ['SELL', 'BUY'] as const) {
        await t.test('two takers compete for one resting ' + makerSide, async subtest => {
            const makerSells = makerSide === 'SELL'
            const side = makerSells ? 'BUY' : 'SELL'
            const maker = await trader(subtest, 'maker-' + makerSide, makerSells ? 'BTC' : 'USDT', makerSells ? '1' : '80')
            const winner = await trader(subtest, 'winner-' + makerSide, makerSells ? 'USDT' : 'BTC', makerSells ? '100' : '1')
            const loser = await trader(subtest, 'loser-' + makerSide, makerSells ? 'USDT' : 'BTC', makerSells ? '100' : '1')
            const resting = (await limit(maker, makerSide, '80', '1', 'rest-' + makerSide)).order.id
            const price = makerSells ? '100' : '70'
            const [first, second] = await race(
                () => limit(winner, side, price, '1', 'first-' + makerSide),
                () => limit(loser, side, price, '1', 'second-' + makerSide),
            )
            const filled = success(first).order.id
            await orderState(resting, 'FILLED', '1')
            await orderState(filled, 'FILLED', '1')
            await orderState(success(second).order.id, 'OPEN', '0')
            await settlement(resting, filled, makerSide)
            await balances(maker, makerSells ? ['0', '0', '79.92', '0'] : ['0.999', '0', '0', '0'])
            await balances(winner, makerSells ? ['0.999', '0', '20', '0'] : ['0', '0', '79.92', '0'])
            await balances(loser, makerSells ? ['0', '0', '0', '100'] : ['0', '1', '0', '0'])
        })
    }

    for (const scenario of ['cancel-first', 'full-fill-first', 'partial-fill-first'] as const) {
        await t.test(scenario, async subtest => {
            const quantity = scenario === 'full-fill-first' ? '1' : '2'
            const seller = await trader(subtest, scenario + '-seller', 'BTC', quantity)
            const buyer = await trader(subtest, scenario + '-buyer', 'USDT', '100')
            const resting = (await limit(seller, 'SELL', '80', quantity, scenario + '-rest')).order.id
            const cancel = () => cancelOrder(seller, resting, scenario + '-cancel')
            const buy = () => limit(buyer, 'BUY', '100', '1', scenario + '-buy')
            if (scenario === 'cancel-first') {
                const [cancelled, incoming] = await race(cancel, buy)
                assert.equal(success(cancelled).alreadyProcessed, false)
                await orderState(resting, 'CANCELLED', '0')
                await orderState(success(incoming).order.id, 'OPEN', '0')
                assert.equal(await db.trade.count({ where: { sellOrderId: resting } }), 0)
                await unlock(resting, '2')
                await balances(seller, ['2', '0', '0', '0'])
                await balances(buyer, ['0', '0', '0', '100'])
            } else {
                const [incoming, cancelled] = await race(buy, cancel)
                const filled = success(incoming).order.id
                await orderState(filled, 'FILLED', '1')
                await settlement(resting, filled, 'SELL')
                if (scenario === 'full-fill-first') {
                    assert.ok(cancelled?.status === 'rejected')
                    assert.equal(cancelled.reason.message, 'No remaining quantity to cancel')
                    assert.equal(await db.ledgerEntry.count({ where: { referenceId: resting, type: 'UNLOCK' } }), 0)
                    await orderState(resting, 'FILLED', '1')
                } else {
                    assert.equal(success(cancelled).alreadyProcessed, false)
                    await orderState(resting, 'CANCELLED', '1')
                    await unlock(resting, '1')
                }
                await balances(seller, [scenario === 'full-fill-first' ? '0' : '1', '0', '79.92', '0'])
                await balances(buyer, ['0.999', '0', '20', '0'])
            }
        })
    }

    for (const sameKey of [true, false]) {
        const label = sameKey ? 'cancel-replay' : 'competing-cancels'
        await t.test(label, async subtest => {
            const seller = await trader(subtest, label, 'BTC', '2')
            const resting = (await limit(seller, 'SELL', '80', '2', label + '-rest')).order.id
            const [first, second] = await race(
                () => cancelOrder(seller, resting, label + '-first'),
                () => cancelOrder(seller, resting, label + (sameKey ? '-first' : '-second')),
            )
            assert.equal(success(first).alreadyProcessed, false)
            if (sameKey) {
                assert.equal(success(second).alreadyProcessed, true)
            } else {
                assert.ok(second?.status === 'rejected')
                assert.equal(second.reason.statusCode, 409)
            }
            await orderState(resting, 'CANCELLED', '0')
            await unlock(resting, '2')
            await balances(seller, ['2', '0', '0', '0'])
        })
    }

    for (const marketFirst of [true, false]) {
        const label = marketFirst ? 'market-first' : 'limit-first'
        await t.test(label, async subtest => {
            const seller = await trader(subtest, label + '-seller', 'BTC', '1')
            const marketBuyer = await trader(subtest, label + '-market', 'USDT', '100')
            const limitBuyer = await trader(subtest, label + '-limit', 'USDT', '100')
            const resting = (await limit(seller, 'SELL', '80', '1', label + '-rest')).order.id
            const market = () => placeOrder(marketBuyer, symbol, 'BUY', 'MARKET', null, null, label + '-market', '100')
            const bid = () => limit(limitBuyer, 'BUY', '100', '1', label + '-limit')
            const [first, second] = (await race(marketFirst ? market : bid, marketFirst ? bid : market)).map(success)
            const firstId = first!.order.id
            const secondId = second!.order.id
            const marketId = marketFirst ? firstId : secondId
            await orderState(resting, 'FILLED', '1')
            await settlement(resting, firstId, 'SELL')
            await orderState(marketId, 'EXPIRED', marketFirst ? '1' : '0')
            await orderState(marketFirst ? secondId : firstId, marketFirst ? 'OPEN' : 'FILLED', marketFirst ? '0' : '1')
            await unlock(marketId, marketFirst ? '20' : '100')
            await balances(seller, ['0', '0', '79.92', '0'])
            await balances(marketBuyer, marketFirst ? ['0.999', '0', '20', '0'] : ['0', '0', '100', '0'])
            await balances(limitBuyer, marketFirst ? ['0', '0', '0', '100'] : ['0.999', '0', '20', '0'])
        })
    }

    assert.equal(await db.trade.count(), 6)
    const feeWallets = await db.exchangeFeeWallet.findMany({ include: { asset: true, entries: true } })
    assert.equal(feeWallets.length, 2)
    for (const wallet of feeWallets) {
        assert.equal(wallet.entries.length, 6)
        assert.ok(wallet.balance.eq(wallet.asset.symbol === 'BTC' ? '0.006' : '0.48'))
        const total = wallet.entries.reduce((amount, entry) => amount.add(entry.amount), wallet.balance.mul(0))
        assert.ok(wallet.balance.eq(total))
    }
})
