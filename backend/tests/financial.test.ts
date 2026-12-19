import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { testDatabase } from './database.js'
import { createMarkets, createTrader, reconcileWallet } from './fixtures.js'

const market = 'BTC/USDT'

test('rollback and financial correctness on isolated PostgreSQL', async t => {
    const db = await testDatabase(t)
    const { placeOrder, cancelOrder } = await import('../src/modules/order/order.service.js')
    const { depositToWallet } = await import('../src/modules/ledger/ledger.service.js')
    const { initializeSocket } = await import('../src/socket/socket.js')
    const io = initializeSocket(createServer())
    t.after(async () => { await io.close() })
    const broadcasts = t.mock.method(io.sockets.adapter, 'broadcast')
    await createMarkets(db)

    async function trader(name: string, asset: string, amount: string) {
        const { id } = await createTrader(db, name)
        const { wallet } = await depositToWallet(id, asset, amount, name + '-fund')
        return { id, walletId: wallet.id }
    }

    async function balances(userId: string, asset: string, available: string, locked: string) {
        const wallet = await db.wallet.findFirstOrThrow({ where: { userId, asset: { symbol: asset } } })
        assert.equal(wallet.availableBalance.toFixed(), available)
        assert.equal(wallet.lockedBalance.toFixed(), locked)
        await reconcileWallet(db, wallet.id)
    }

    function limit(id: string, side: 'BUY' | 'SELL', price: string, quantity: string, key: string, symbol = market) {
        return placeOrder(id, symbol, side, 'LIMIT', price, quantity, key)
    }

    async function financialState() {
        return Promise.all([
            db.order.findMany({ orderBy: { id: 'asc' } }),
            db.trade.findMany({ orderBy: { id: 'asc' } }),
            db.wallet.findMany({ orderBy: { id: 'asc' } }),
            db.ledgerEntry.findMany({ orderBy: { id: 'asc' } }),
            db.feeLedgerEntry.findMany({ orderBy: { id: 'asc' } }),
            db.exchangeFeeWallet.findMany({ orderBy: { id: 'asc' } }),
        ])
    }

    await t.test('database errors roll back every financial row and suppress broadcasts', async subtest => {
        const seller = await trader('rollback-seller', 'BTC', '2')
        const buyer = await trader('rollback-buyer', 'USDT', '300')
        const first = await limit(seller.id, 'SELL', '80', '1', 'first-ask')
        const second = await limit(seller.id, 'SELL', '90', '1', 'second-ask')
        const buy = (key: string) => placeOrder(buyer.id, market, 'BUY', 'MARKET', null, null, key, '200')
        const cancel = (key: string) => cancelOrder(seller.id, first.order.id, key)
        // Static SQL on the identity-verified test database. AFTER triggers let
        // the actual application writes execute before PostgreSQL aborts.
        const checkpoints = [
            ['order insert', 'AFTER INSERT ON "Order"', 'TRUE', buy],
            ['fund lock', 'AFTER INSERT ON "LedgerEntry"', `NEW.type = 'LOCK'`, buy],
            ['filled quantity update', 'AFTER UPDATE ON "Order"', `NEW."filledQuantity" > OLD."filledQuantity"`, buy],
            ['trade insert', 'AFTER INSERT ON "Trade"', 'TRUE', buy],
            ['first wallet settlement', 'AFTER INSERT ON "LedgerEntry"', `NEW.type = 'TRADE_SETTLEMENT'`, buy],
            ['third wallet settlement', 'AFTER INSERT ON "LedgerEntry"',
                `NEW.type = 'TRADE_SETTLEMENT' AND (SELECT count(*) FROM "LedgerEntry" WHERE "referenceId" = NEW."referenceId") = 3`, buy],
            ['first fee wallet credit', 'AFTER INSERT ON "FeeLedgerEntry"', 'TRUE', buy],
            ['seller fee wallet credit', 'AFTER INSERT ON "FeeLedgerEntry"',
                `(SELECT count(*) FROM "FeeLedgerEntry" WHERE "tradeId" = NEW."tradeId") = 2`, buy],
            ['second trade after first settles', 'AFTER INSERT ON "Trade"', `NEW.price = 90`, buy],
            ['market refund', 'AFTER INSERT ON "LedgerEntry"', `NEW.type = 'UNLOCK'`, buy],
            ['cancellation refund', 'AFTER INSERT ON "LedgerEntry"', `NEW.type = 'UNLOCK'`, cancel],
            ['transaction commit', 'AFTER INSERT ON "Trade"', 'TRUE', buy, true],
        ] as const

        for (const [index, [name, target, condition, request, deferred]] of checkpoints.entries()) {
            await subtest.test(name, async () => {
                const before = await financialState()
                broadcasts.mock.resetCalls()
                await db.$executeRawUnsafe(`
                    CREATE OR REPLACE FUNCTION phase4_fault() RETURNS trigger LANGUAGE plpgsql AS $phase4$
                    BEGIN
                        IF ${condition} THEN RAISE EXCEPTION 'phase4 injected failure'; END IF;
                        RETURN NEW;
                    END;
                    $phase4$
                `)
                const trigger = deferred ? 'CONSTRAINT TRIGGER' : 'TRIGGER'
                const timing = deferred ? 'DEFERRABLE INITIALLY DEFERRED' : ''
                await db.$executeRawUnsafe(
                    `CREATE ${trigger} phase4_fault ${target} ${timing} FOR EACH ROW EXECUTE FUNCTION phase4_fault()`,
                )
                try {
                    await assert.rejects(request('fault-' + index), /phase4 injected failure/)
                    assert.deepEqual(await financialState(), before)
                    assert.equal(broadcasts.mock.callCount(), 0)
                } finally {
                    await db.$executeRaw`DROP FUNCTION phase4_fault() CASCADE`
                }
            })
        }
        // Control run verifies the same request can execute both fills and refund
        // its residual budget once the injected failures are removed.
        const success = await buy('rollback-control')
        assert.equal(success.order.status, 'EXPIRED')
        assert.equal(success.trades.length, 2)
        assert.equal(await db.order.count({ where: { id: { in: [first.order.id, second.order.id] }, status: 'FILLED' } }), 2)
        await balances(buyer.id, 'USDT', '130', '0')
        await balances(buyer.id, 'BTC', '1.998', '0')
        await balances(seller.id, 'USDT', '169.83', '0')
        await balances(seller.id, 'BTC', '0', '0')
    })

    await t.test('partial LIMIT fills reconcile cumulative rounding and cancellation refund', async () => {
        const buyer = await trader('partial-buyer', 'USDT', '1')
        const seller = await trader('partial-seller', 'BTC', '0.000002')
        const first = await limit(seller.id, 'SELL', '100', '0.000001', 'partial-ask-1')
        const second = await limit(seller.id, 'SELL', '100', '0.000001', 'partial-ask-2')
        const result = await limit(buyer.id, 'BUY', '100.01', '0.000003', 'partial-bid')
        assert.equal(result.order.status, 'PARTIALLY_FILLED')
        assert.equal(result.order.filledQuantity, '0.000002')
        assert.equal(result.trades.length, 2)
        assert.deepEqual(result.trades.map(trade => trade.sellOrderId).sort(), [first.order.id, second.order.id].sort())
        await balances(buyer.id, 'USDT', '0.9997', '0.0001')
        await balances(buyer.id, 'BTC', '0.000002', '0')
        await balances(seller.id, 'USDT', '0.0002', '0')
        await balances(seller.id, 'BTC', '0', '0')
        const trades = await db.trade.findMany({ where: { buyOrderId: result.order.id }, include: { feeEntries: true } })
        for (const trade of trades) {
            assert.ok(trade.buyerFee?.isZero() && trade.sellerFee?.isZero())
            assert.equal(trade.feeEntries.length, 0)
        }
        await cancelOrder(buyer.id, result.order.id, 'cancel-partial-bid')
        await balances(buyer.id, 'USDT', '0.9998', '0')
    })

    await t.test('MARKET SELL consumes multiple prices and releases the unsold remainder', async () => {
        const buyer = await trader('market-sell-buyer', 'USDT', '200')
        const seller = await trader('market-seller', 'BTC', '3')
        await limit(buyer.id, 'BUY', '80', '1', 'lower-bid')
        await limit(buyer.id, 'BUY', '90', '1', 'higher-bid')
        const result = await placeOrder(seller.id, market, 'SELL', 'MARKET', null, '3', 'market-sell')
        assert.equal(result.order.status, 'EXPIRED')
        assert.equal(result.order.filledQuantity, '2')
        assert.deepEqual(result.trades.map(trade => trade.price), ['90', '80'])
        await balances(seller.id, 'BTC', '1', '0')
        await balances(seller.id, 'USDT', '169.83', '0')
        await balances(buyer.id, 'USDT', '30', '0')
        await balances(buyer.id, 'BTC', '1.998', '0')
    })

    await t.test('MARKET orders with no liquidity release both kinds of reservations', async () => {
        const buyer = await trader('empty-buyer', 'USDT', '100')
        const seller = await trader('empty-seller', 'BTC', '1')
        const buy = await placeOrder(buyer.id, market, 'BUY', 'MARKET', null, null, 'empty-buy', '100')
        const sell = await placeOrder(seller.id, market, 'SELL', 'MARKET', null, '1', 'empty-sell')
        for (const result of [buy, sell]) {
            assert.equal(result.order.status, 'EXPIRED')
            assert.equal(result.order.filledQuantity, '0')
            assert.equal(result.trades.length, 0)
        }
        assert.equal(buy.order.quantity, '0')
        assert.equal(sell.order.quantity, '1')
        await balances(buyer.id, 'USDT', '100', '0')
        await balances(seller.id, 'BTC', '1', '0')
    })

    await t.test('MARKET BUY respects the quantity step and rounds the quote fee down', async () => {
        const buyer = await trader('budget-buyer', 'USDT', '1.234501')
        const seller = await trader('budget-seller', 'BTC', '0.02')
        const ask = await limit(seller.id, 'SELL', '123.45', '0.02', 'budget-ask')
        const result = await placeOrder(buyer.id, market, 'BUY', 'MARKET', null, null, 'budget-buy', '1.234501')
        assert.equal(result.order.status, 'EXPIRED')
        assert.equal(result.order.filledQuantity, '0.01')
        assert.equal(result.trades[0]?.quoteQuantity, '1.2345')
        assert.equal(result.trades.length, 1)
        await balances(buyer.id, 'USDT', '0.000001', '0')
        await balances(buyer.id, 'BTC', '0.00999', '0')
        await balances(seller.id, 'USDT', '1.233266', '0')
        await balances(seller.id, 'BTC', '0', '0.01')
        await cancelOrder(seller.id, ask.order.id, 'budget-ask-cancel')
        await balances(seller.id, 'BTC', '0.01', '0')
    })

    await t.test('cancelling one LIMIT BUY preserves the other reservation', async () => {
        const buyer = await trader('multiple-reservations', 'USDT', '200')
        const first = await limit(buyer.id, 'BUY', '80', '1', 'reserve-first')
        const second = await limit(buyer.id, 'BUY', '90', '1', 'reserve-second')
        await balances(buyer.id, 'USDT', '30', '170')
        await cancelOrder(buyer.id, first.order.id, 'reserve-first-cancel')
        await balances(buyer.id, 'USDT', '110', '90')
        const remaining = await db.order.findUniqueOrThrow({ where: { id: second.order.id } })
        assert.equal(remaining.status, 'OPEN')
        await cancelOrder(buyer.id, second.order.id, 'reserve-second-cancel')
        await balances(buyer.id, 'USDT', '200', '0')
    })

    await t.test('database overflow aborts the credit and its ledger entry', async () => {
        const buyer = await trader('overflow', 'USDT', '999999999999999999')
        const before = await financialState()
        await assert.rejects(depositToWallet(buyer.id, 'USDT', '1', 'overflow-credit'))
        assert.deepEqual(await financialState(), before)
        await balances(buyer.id, 'USDT', '999999999999999999', '0')
    })

    await t.test('BTC/ETH settles with quote precision and exact fee amounts', async () => {
        const seller = await trader('eth-quote-seller', 'BTC', '0.00001')
        const buyer = await trader('eth-quote-buyer', 'ETH', '1')
        await limit(seller.id, 'SELL', '0.123456', '0.00001', 'eth-ask', 'BTC/ETH')
        const result = await limit(buyer.id, 'BUY', '0.123456', '0.00001', 'eth-bid', 'BTC/ETH')
        assert.equal(result.order.status, 'FILLED')
        assert.equal(result.trades.length, 1)
        const trade = await db.trade.findUniqueOrThrow({ where: { id: result.trades[0]!.id }, include: { feeEntries: true } })
        assert.equal(trade.quoteQuantity.toFixed(), '0.00000123456')
        assert.equal(trade.buyerFee?.toFixed(), '0.00000001')
        assert.equal(trade.sellerFee?.toFixed(), '0.00000000123456')
        assert.equal(trade.feeEntries.length, 2)
        await balances(buyer.id, 'ETH', '0.99999876544', '0')
        await balances(buyer.id, 'BTC', '0.00000999', '0')
        await balances(seller.id, 'ETH', '0.00000123332544', '0')
    })

    for (const type of ['LIMIT', 'MARKET'] as const) {
        await t.test(type + ' settles a positive quote rounded down to six decimals', async () => {
            const seller = await trader('round-seller-' + type, 'BTC', '0.00000001')
            const buyer = await trader('round-buyer-' + type, 'USDT', '1')
            await limit(seller.id, 'SELL', '50000.01', '0.00000001', 'round-ask-' + type)
            const result = type === 'LIMIT'
                ? await limit(buyer.id, 'BUY', '50000.01', '0.00000001', 'round-bid-LIMIT')
                : await placeOrder(buyer.id, market, 'BUY', 'MARKET', null, null, 'round-bid-MARKET', '0.000501')
            assert.equal(result.order.status, type === 'LIMIT' ? 'FILLED' : 'EXPIRED')
            assert.equal(result.order.filledQuantity, '1e-8')
            assert.deepEqual(result.trades.map(trade => trade.quoteQuantity), ['0.0005'])
            await balances(seller.id, 'USDT', '0.0005', '0')
            await balances(buyer.id, 'BTC', '0.00000001', '0')
            await balances(buyer.id, 'USDT', '0.9995', '0')
        })
    }

    await t.test('LIMIT rejects amounts below one quote unit without writes or broadcasts', async () => {
        const buyer = await trader('minimum-buyer', 'USDT', '1')
        const seller = await trader('minimum-seller', 'BTC', '1')
        const before = await financialState()
        broadcasts.mock.resetCalls()
        for (const [id, side] of [[buyer.id, 'BUY'], [seller.id, 'SELL']] as const) {
            await assert.rejects(limit(id, side, '99.99', '0.00000001', 'minimum-' + side),
                { statusCode: 400, message: /0\.000001 USDT/ })
        }
        assert.deepEqual(await financialState(), before)
        assert.equal(broadcasts.mock.callCount(), 0)
        await limit(seller.id, 'SELL', '100', '0.00000001', 'minimum-SELL')
        const result = await limit(buyer.id, 'BUY', '100', '0.00000001', 'minimum-BUY')
        assert.equal(result.order.status, 'FILLED')
        assert.equal(result.trades[0]?.quoteQuantity, '0.000001')
        await balances(buyer.id, 'USDT', '0.999999', '0')
        await balances(seller.id, 'USDT', '0.000001', '0')
    })

    await t.test('LIMIT minimum follows the quote asset precision', async () => {
        const seller = await trader('minimum-eth', 'BTC', '1')
        const ask = await limit(seller.id, 'SELL', '0.000001', '0.00000001', 'eth-small', 'BTC/ETH')
        assert.equal(ask.order.status, 'OPEN')
        await cancelOrder(seller.id, ask.order.id, 'eth-small-cancel')
        await balances(seller.id, 'BTC', '1', '0')
    })

    await t.test('book retains eight places through partial fills and level aggregation', async () => {
        const { getOrderBook } = await import('../src/modules/order/order-book.service.js')
        const seller = await trader('depth-seller', 'BTC', '10000000000001')
        const buyer = await trader('depth-buyer', 'USDT', '1')
        const first = await limit(seller.id, 'SELL', '100', '10000000000000.00000002', 'depth-first')
        await limit(buyer.id, 'BUY', '100', '0.00000001', 'depth-buy')
        assert.equal((await getOrderBook(market)).asks[0]?.quantity, '10000000000000.00000001')
        const second = await limit(seller.id, 'SELL', '100', '0.00000001', 'depth-second')
        assert.equal((await getOrderBook(market)).asks[0]?.quantity, '10000000000000.00000002')
        await cancelOrder(seller.id, first.order.id, 'depth-cancel-first')
        await cancelOrder(seller.id, second.order.id, 'depth-cancel-second')
        await balances(seller.id, 'BTC', '10000000000000.99999999', '0')
    })

    await t.test('LIMIT matching skips zero-quote dust and continues to executable liquidity', async () => {
        const dustSeller = await trader('dust-seller', 'BTC', '0.00000001')
        const seller = await trader('dust-next-seller', 'BTC', '0.000001')
        const buyer = await trader('dust-buyer', 'USDT', '1')
        // Simulate a pre-validation ask. Its base reservation is independent of price.
        const dust = await limit(dustSeller.id, 'SELL', '100', '0.00000001', 'dust-ask')
        await db.order.update({ where: { id: dust.order.id }, data: { price: '1' } })
        const replay = await limit(dustSeller.id, 'SELL', '1', '0.00000001', 'dust-ask')
        assert.equal(replay.alreadyProcessed, true)
        assert.equal(replay.order.id, dust.order.id)
        const ask = await limit(seller.id, 'SELL', '100', '0.000001', 'dust-next-ask')
        const result = await limit(buyer.id, 'BUY', '100', '0.000001', 'dust-bid')
        assert.equal(result.order.status, 'FILLED')
        assert.deepEqual(result.trades.map(trade => trade.sellOrderId), [ask.order.id])
        assert.equal(await db.trade.count({ where: { quoteQuantity: { lte: 0 } } }), 0)
        const resting = await db.order.findUniqueOrThrow({ where: { id: dust.order.id } })
        assert.equal(resting.status, 'OPEN')
        assert.ok(resting.filledQuantity.isZero())
        await cancelOrder(dustSeller.id, dust.order.id, 'dust-sell-cleanup')
        await balances(dustSeller.id, 'BTC', '0.00000001', '0')
    })

    await t.test('an empty MARKET BUY at high precision reconciles to the ledger', async subtest => {
        const budget = '123456789012345678.123456'
        const buyer = await trader('precision-buyer', 'USDT', budget)
        const result = await placeOrder(buyer.id, market, 'BUY', 'MARKET', null, null, 'precision-buy', budget)
        assert.equal(result.order.status, 'EXPIRED')
        assert.equal(result.trades.length, 0)
        await reconcileWallet(db, buyer.walletId)
        const wallet = await db.wallet.findUniqueOrThrow({ where: { id: buyer.walletId } })
        const lock = await db.ledgerEntry.findUniqueOrThrow({ where: { idempotencyKey: 'precision-buy' } })
        assert.ok(lock.lockedDelta.eq(budget))
        await subtest.test('an expired order refunds every fractional digit', () => {
            assert.deepEqual(
                [wallet.availableBalance.toFixed(), wallet.lockedBalance.toFixed()],
                [budget, '0'],
            )
        })
    })

    await t.test('quantity precision validation rejects excess fractional digits before writing', async () => {
        const buyer = await trader('quantity-buyer', 'USDT', '100')
        const before = await financialState()
        await assert.rejects(limit(buyer.id, 'BUY', '100', '0.000000001', 'invalid-quantity'), { statusCode: 400 })
        assert.deepEqual(await financialState(), before)
    })

    for (const wallet of await db.exchangeFeeWallet.findMany({ include: { entries: true } })) {
        const total = wallet.entries.reduce((sum, entry) => sum.add(entry.amount), wallet.balance.mul(0))
        assert.ok(wallet.balance.eq(total))
    }
})
