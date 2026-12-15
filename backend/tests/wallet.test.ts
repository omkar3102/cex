import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { testDatabase } from './database.js'
import { createMarkets, createTrader, reconcileWallet } from './fixtures.js'

type Action = 'BTC/USDT' | 'ETH/USDT' | 'SELL' | 'withdraw'
type Request = () => Promise<{ alreadyProcessed: boolean }>

test('wallet concurrency on isolated PostgreSQL', async t => {
    const db = await testDatabase(t)
    const { placeOrder } = await import('../src/modules/order/order.service.js')
    const { depositToWallet, withdrawFromWallet } = await import('../src/modules/ledger/ledger.service.js')
    const { initializeSocket, getIO } = await import('../src/socket/socket.js')
    initializeSocket(createServer()) // No listening port or external clients.
    t.after(async () => { await getIO().close() })
    await createMarkets(db)

    // Hold the wallet until both requests are blocked in PostgreSQL. On the
    // same market the second request waits behind the first on the pair row.
    async function race(walletId: string | string[], requests: Request[]) {
        let pending: Promise<PromiseSettledResult<{ alreadyProcessed: boolean }>[]> | undefined
        try {
            await db.$transaction(async tx => {
                const ids = [walletId].flat()
                const rows = await tx.$queryRaw<{ id: string }[]>
                    `SELECT id FROM "Wallet" WHERE id = ANY(${ids}::text[]) ORDER BY id FOR UPDATE`
                assert.equal(rows.length, ids.length)
                pending = Promise.allSettled(requests.map(run => run()))
                const deadline = Date.now() + 3000
                while (Date.now() < deadline) {
                    const [row] = await tx.$queryRaw<{ waiting: number }[]>
                        `SELECT count(DISTINCT pid)::int AS waiting FROM pg_locks
                         WHERE NOT granted AND pid IN
                         (SELECT pid FROM pg_stat_activity WHERE datname = current_database())`
                    if (row?.waiting === requests.length) return
                    await tx.$executeRaw`SELECT pg_stat_clear_snapshot()`
                    await delay(10)
                }
                assert.fail('Requests did not overlap at the database lock barrier')
            })
        } finally {
            await pending
        }
        assert.ok(pending)
        return pending
    }

    async function fixture(label: string, symbol: string) {
        const trader = await createTrader(db, label)
        const funding = await depositToWallet(trader.id, symbol, '100', label + '-fund')
        return { trader, walletId: funding.wallet.id }
    }

    async function checkBalances(userId: string, walletId: string, available: string, locked: string) {
        const wallets = await db.wallet.findMany({ where: { userId }, include: { ledgerEntries: true } })
        assert.equal(wallets.length, 3)
        for (const wallet of wallets) {
            const target = wallet.id === walletId
            assert.equal(wallet.ledgerEntries.length, target ? 2 : 0)
            assert.ok(wallet.availableBalance.eq(target ? available : '0'))
            assert.ok(wallet.lockedBalance.eq(target ? locked : '0'))
            await reconcileWallet(db, wallet.id)
        }
    }

    async function compete(label: string, actions: Action[]) {
        const symbol = actions.includes('SELL') ? 'BTC' : 'USDT'
        const { trader, walletId } = await fixture(label, symbol)
        const keys = actions.map((_, i) => label + '-' + i)
        const results = await race(walletId, actions.map((action, i) => () => {
            if (action === 'withdraw') return withdrawFromWallet(trader.id, symbol, '80', keys[i])
            if (action === 'SELL') return placeOrder(trader.id, 'BTC/USDT', 'SELL', 'LIMIT', '100', '80', keys[i])
            return placeOrder(trader.id, action, 'BUY', 'LIMIT', '80', '1', keys[i])
        }))
        const winner = results.findIndex(r => r.status === 'fulfilled')
        assert.ok(winner >= 0)
        for (const [i, result] of results.entries()) {
            if (i === winner) {
                assert.ok(result.status === 'fulfilled' && !result.value.alreadyProcessed)
            } else {
                assert.ok(result.status === 'rejected')
                assert.equal(result.reason.statusCode, 400)
                assert.equal(result.reason.message, 'Insufficient available balance')
            }
        }
        const withdrawal = actions[winner] === 'withdraw'
        const locked = withdrawal ? '0' : '80'
        await checkBalances(trader.id, walletId, '20', locked)
        const movement = await db.ledgerEntry.findUniqueOrThrow({ where: { idempotencyKey: keys[winner]! } })
        assert.equal(movement.walletId, walletId)
        assert.equal(movement.type, withdrawal ? 'WITHDRAWAL' : 'LOCK')
        assert.ok(movement.availableDelta.eq(-80) && movement.lockedDelta.eq(locked))
        const orders = await db.order.findMany({ where: { userId: trader.id }, include: { tradingPair: true } })
        assert.equal(orders.length, withdrawal ? 0 : 1)
        if (!withdrawal) {
            const order = orders[0]!
            assert.equal(order.id, movement.referenceId)
            assert.equal(order.idempotencyKey, keys[winner])
            assert.equal(order.status, 'OPEN')
            assert.ok(order.filledQuantity.isZero())
            assert.equal(order.side, symbol === 'BTC' ? 'SELL' : 'BUY')
            assert.equal(order.tradingPair.symbol, symbol === 'BTC' ? 'BTC/USDT' : actions[winner])
        }
    }

    // Bids at 80 and asks at 100 stay uncrossed throughout these scenarios.
    const cases: [string, Action[]][] = [
        ['same-pair-buys', ['BTC/USDT', 'BTC/USDT']],
        ['withdrawals', ['withdraw', 'withdraw']],
        ['withdraw-vs-buy', ['withdraw', 'BTC/USDT']],
        ['shared-USDT', ['BTC/USDT', 'ETH/USDT']],
        ['shared-BTC', ['SELL', 'SELL', 'SELL']],
    ]
    for (const [label, actions] of cases) {
        await t.test(label, () => compete(label, actions))
    }

    for (const type of ['deposit', 'withdraw']) {
        await t.test('duplicate ' + type, async () => {
            const { trader, walletId } = await fixture(type, 'USDT')
            const operation = type === 'deposit' ? depositToWallet : withdrawFromWallet
            const run = () => operation(trader.id, 'USDT', '40', type + '-duplicate')
            const results = await race(walletId, [run, run])
            await checkBalances(trader.id, walletId, type === 'deposit' ? '140' : '60', '0')
            assert.deepEqual(results.map(r => {
                if (r.status === 'rejected') throw r.reason
                return r.value.alreadyProcessed
            }).sort(), [false, true])
        })
    }

    await t.test('repeated three-way contention across markets', async () => {
        for (let i = 0; i < 5; i++) {
            await compete('repeat-' + i, ['BTC/USDT', 'ETH/USDT', 'withdraw'])
        }
    })
    await t.test('two users competing on the same market concurrently', async () => {
        const users = await Promise.all(['alice', 'bob'].map(name => fixture(name, 'USDT')))
        const requests = users.flatMap(({ trader }) => [0, 1].map(i => () =>
            placeOrder(trader.id, 'BTC/USDT', 'BUY', 'LIMIT', '80', '1', trader.id + '-' + i)
        ))
        const results = await race(users.map(user => user.walletId), requests)
        for (const [i, { trader, walletId }] of users.entries()) {
            const pair = results.slice(i * 2, i * 2 + 2)
            assert.equal(pair.filter(r => r.status === 'fulfilled').length, 1)
            const failure = pair.find(r => r.status === 'rejected')
            assert.equal(failure?.reason.message, 'Insufficient available balance')
            await checkBalances(trader.id, walletId, '20', '80')
            assert.equal(await db.order.count({ where: { userId: trader.id } }), 1)
        }
    })
    assert.equal(await db.trade.count(), 0)
})
