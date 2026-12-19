import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { testDatabase } from './database.js'
import { createMarkets, createTrader } from './fixtures.js'

async function eventually<T>(read: () => T | undefined): Promise<T> {
    const deadline = Date.now() + 4000
    while (Date.now() < deadline) {
        const value = read()
        if (value !== undefined) return value
        await delay(10)
    }
    return assert.fail('Timed out waiting for a test event')
}

test('HTTP and Socket.IO on isolated PostgreSQL', async t => {
    const db = await testDatabase(t)
    await createMarkets(db)
    const origin = 'https://frontend.example.invalid'
    process.env.CLIENT_URL = origin
    process.env.FRONTEND_URL = origin
    const secret = randomBytes(32).toString('hex')
    process.env.JWT_SECRET = secret
    const { default: app } = await import('../src/app.js')
    const { initializeSocket } = await import('../src/socket/socket.js')
    const http = createServer(app)
    const io = initializeSocket(http)
    t.after(async () => { await io.close() })
    http.listen(0, '127.0.0.1')
    await once(http, 'listening')
    const address = http.address()
    assert.ok(address && typeof address === 'object')
    const base = 'http://127.0.0.1:' + address.port
    await t.test('liveness, schema readiness and auth throttling', async () => {
        for (const path of ['/healthz', '/readyz']) {
            const response = await fetch(base + path)
            assert.equal(response.status, 200)
            assert.deepEqual(await response.json(), { ok: true })
        }
        for (let index = 0; index <= 10; index++) {
            const response = await fetch(base + '/api/auth/login', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email: 'rate@example.invalid', password: '' }),
            })
            if (index < 10) assert.notEqual(response.status, 429)
            else {
                assert.equal(response.status, 429)
                assert.ok(Number(response.headers.get('retry-after')) > 0)
            }
        }
        const denied = await fetch(base + '/socket.io/?EIO=4&transport=polling', {
            headers: { Origin: 'https://wrong.example.invalid' },
        })
        assert.equal(denied.status, 403)
    })

    const { default: jwt } = await import('jsonwebtoken')
    const { hashRefreshToken } = await import('../src/modules/auth/token.service.js')
    const password = randomBytes(18).toString('hex')

    function request(path: string, options: { method?: string; cookie?: string; key?: string; body?: object } = {}) {
        const headers = new Headers({ Origin: origin })
        if (options.cookie) headers.set('Cookie', options.cookie)
        if (options.key) headers.set('Idempotency-Key', options.key)
        if (options.body) headers.set('Content-Type', 'application/json')
        return fetch(base + '/api/' + path, {
            method: options.method ?? (options.body ? 'POST' : 'GET'),
            headers,
            ...(options.body ? { body: JSON.stringify(options.body) } : {}),
        })
    }

    function cookie(response: Response, name: 'accessToken' | 'refreshToken') {
        const value = response.headers.getSetCookie().find(entry => entry.startsWith(name + '='))
        assert.ok(value, 'Expected ' + name + ' cookie')
        assert.ok(/; HttpOnly/i.test(value))
        assert.ok(/; SameSite=Lax/i.test(value))
        return value.split(';', 1)[0]!
    }

    const email = 'http-user@example.invalid'
    let userId: string
    let access: string
    async function login() {
        const response = await request('auth/login', { body: { email, password } })
        assert.equal(response.status, 200)
        return response
    }
    async function session(refreshCookie: string) {
        return db.refreshSession.findUniqueOrThrow({
            where: { tokenHash: hashRefreshToken(refreshCookie.slice('refreshToken='.length)) },
        })
    }

    await t.test('registration, login, credentials and cookies', async () => {
        const register = () => request('auth/register', { body: { email: ' ' + email.toUpperCase() + ' ', password } })
        const replies = await Promise.all([register(), register()])
        assert.deepEqual(replies.map(reply => reply.status).sort(), [201, 409])
        const user = await db.user.findUniqueOrThrow({ where: { email }, include: { wallets: true } })
        assert.equal(user.wallets.length, 3)
        assert.ok(user.wallets.every(wallet => wallet.availableBalance.isZero() && wallet.lockedBalance.isZero()))
        assert.ok(user.password !== password)
        userId = user.id
        assert.equal((await request('auth/login', { body: { email, password: 'invalid-password' } })).status, 401)
        const response = await login()
        access = cookie(response, 'accessToken')
        assert.ok(await session(cookie(response, 'refreshToken')))
        assert.equal(response.headers.get('access-control-allow-origin'), origin)
        assert.equal(response.headers.get('access-control-allow-credentials'), 'true')
        const otherOrigin = await fetch(base + '/api/assets', { headers: { Origin: 'https://elsewhere.example.invalid' } })
        assert.ok(otherOrigin.headers.get('access-control-allow-origin') !== 'https://elsewhere.example.invalid')
    })

    await t.test('protected routes enforce authentication, order ownership and database role', async () => {
        const other = await createTrader(db, 'other-http-user')
        const viewer = 'accessToken=' + jwt.sign({}, secret, { subject: other.id, expiresIn: '2m' })
        const expired = 'accessToken=' + jwt.sign({}, secret, { subject: userId, expiresIn: -10 })
        assert.equal((await request('orders')).status, 401)
        assert.equal((await request('orders', { cookie: 'accessToken=invalid' })).status, 401)
        assert.equal((await request('orders', { cookie: expired })).status, 401)
        assert.equal((await request('admin/fee-wallets', { cookie: access })).status, 403)
        await db.user.update({ where: { id: other.id }, data: { role: 'ADMIN' } })
        assert.equal((await request('admin/fee-wallets', { cookie: viewer })).status, 200)

        const body = { assetSymbol: 'USDT', amount: '100', userId: other.id }
        assert.equal((await request('ledger/deposit', { body, key: 'anonymous-credit' })).status, 401)
        assert.equal((await request('ledger/deposit', { body, cookie: access, key: 'own-credit' })).status, 201)
        const entry = await db.ledgerEntry.findUniqueOrThrow({
            where: { idempotencyKey: 'own-credit' }, include: { wallet: true },
        })
        assert.equal(entry.wallet.userId, userId)
        const orderBody = { symbol: 'BTC/USDT', side: 'BUY', type: 'LIMIT', price: '50', quantity: '1' }
        assert.equal((await request('orders', { body: orderBody, cookie: access })).status, 400)
        const placed = await request('orders', { body: orderBody, cookie: access, key: 'http-bid' })
        assert.equal(placed.status, 201)
        const order = await db.order.findUniqueOrThrow({ where: { idempotencyKey: 'http-bid' } })
        assert.equal((await request('orders/' + order.id, { cookie: viewer })).status, 404)
        assert.equal((await request('orders/' + order.id, { cookie: viewer, method: 'DELETE', key: 'other-cancel' })).status, 404)
        const detail = await request('orders/' + order.id, { cookie: access })
        assert.equal(detail.status, 200)
        assert.equal(Object.hasOwn((await detail.json()).data, 'admissionSequence'), false)
        const list = await request('orders', { cookie: access })
        assert.equal(list.status, 200)
        const { data: history } = await list.json()
        assert.equal(history.orders[0].id, order.id)
        assert.equal(Object.hasOwn(history.orders[0], 'admissionSequence'), false)
        assert.equal((await request('orders/' + order.id, { cookie: access, method: 'DELETE', key: 'owner-cancel' })).status, 200)
    })

    await t.test('refresh reuse revokes the family, logout clears cookies and revokes the current session', async () => {
        const refresh = (value: string) => request('auth/refresh', { method: 'POST', cookie: value })
        const old = cookie(await login(), 'refreshToken')
        const original = await session(old)
        const rotated = await refresh(old)
        assert.equal(rotated.status, 200)
        const replacement = cookie(rotated, 'refreshToken')
        assert.equal((await session(replacement)).familyId, original.familyId)
        assert.equal((await refresh(old)).status, 401)
        assert.equal(await db.refreshSession.count({ where: { familyId: original.familyId, revokedAt: null } }), 0)
        assert.equal((await refresh(replacement)).status, 401)

        const current = cookie(await login(), 'refreshToken')
        const logout = await request('auth/logout', { method: 'POST', cookie: current })
        assert.equal(logout.status, 200)
        assert.ok(logout.headers.getSetCookie().some(value => value.startsWith('accessToken=;')))
        assert.ok(logout.headers.getSetCookie().some(value => value.startsWith('refreshToken=;')))
        assert.ok((await session(current)).revokedAt)
        assert.equal((await refresh(current)).status, 401)
    })

    async function concurrentSessionRequests(
        old: string,
        firstRoute: 'refresh' | 'logout',
        secondRoute: 'refresh' | 'logout',
    ) {
        const original = await session(old)
        const requests: Promise<Response>[] = []
        try {
            await db.$transaction(async tx => {
                await tx.$queryRaw`
                    SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${original.familyId}, 641103))
                `
                for (const route of [firstRoute, secondRoute]) {
                    requests.push(request('auth/' + route, { method: 'POST', cookie: old }))
                    const deadline = Date.now() + 4000
                    let waiting = 0
                    while (Date.now() < deadline) {
                        await tx.$executeRaw`SELECT pg_stat_clear_snapshot()`
                        const [row] = await tx.$queryRaw<{ waiting: number }[]>`
                            SELECT count(DISTINCT pid)::int AS waiting FROM pg_locks
                            WHERE NOT granted AND pid IN
                            (SELECT pid FROM pg_stat_activity WHERE datname = current_database())
                        `
                        waiting = row?.waiting ?? 0
                        if (waiting === requests.length) break
                        await delay(10)
                    }
                    assert.equal(waiting, requests.length, 'Expected refresh session lock contention')
                }
            }, { timeout: 12000 })
        } finally {
            await Promise.allSettled(requests)
        }
        return { original, responses: await Promise.all(requests) }
    }

    await t.test('simultaneous refreshes leave no live replacement under strict reuse policy', async () => {
        const old = cookie(await login(), 'refreshToken')
        const { original, responses } = await concurrentSessionRequests(old, 'refresh', 'refresh')
        assert.deepEqual(responses.map(response => response.status), [200, 401])
        assert.equal(await db.refreshSession.count({ where: { familyId: original.familyId } }), 2)
        assert.equal(await db.refreshSession.count({ where: { familyId: original.familyId, revokedAt: null } }), 0)
    })

    await t.test('logout and refresh leave the family revoked in either arrival order', async () => {
        const otherDevice = cookie(await login(), 'refreshToken')
        const separate = await session(otherDevice)
        for (const first of ['refresh', 'logout'] as const) {
            const second = first === 'refresh' ? 'logout' : 'refresh'
            const old = cookie(await login(), 'refreshToken')
            const { original, responses } = await concurrentSessionRequests(old, first, second)
            assert.deepEqual(responses.map(response => response.status), first === 'refresh' ? [200, 200] : [200, 401])
            assert.equal(await db.refreshSession.count({ where: { familyId: original.familyId, revokedAt: null } }), 0)
            if (first === 'refresh') {
                const successor = cookie(responses[0]!, 'refreshToken')
                assert.equal((await request('auth/refresh', { method: 'POST', cookie: successor })).status, 401)
            }
        }
        assert.equal(await db.refreshSession.count({ where: { familyId: separate.familyId, revokedAt: null } }), 1)
    })

    await t.test('Socket.IO subscription, room isolation, committed trade payload and unsubscribe', async subtest => {
        // Engine.IO v4 WebSocket transport and Socket.IO default namespace.
        // Using Node WebSocket keeps this test on the existing dependencies.
        async function connect() {
            const ws = new WebSocket(base.replace('http:', 'ws:') + '/socket.io/?EIO=4&transport=websocket')
            const packets: string[] = []
            subtest.after(() => ws.close())
            ws.addEventListener('message', event => {
                const packet = String(event.data)
                if (packet === '2') ws.send('3')
                else packets.push(packet)
            })
            await eventually(() => packets.find(packet => packet.startsWith('0')))
            ws.send('40')
            await eventually(() => packets.find(packet => packet.startsWith('40')))
            let ackId = 0
            return {
                packets,
                async send(event: string, value: unknown) {
                    const id = ++ackId
                    ws.send('42' + id + JSON.stringify([event, value]))
                    const prefix = '43' + id + '['
                    const packet = await eventually(() => packets.find(packet => packet.startsWith(prefix)))
                    return JSON.parse(packet.slice(prefix.length - 1))[0]
                },
            }
        }
        function events(packets: string[]) {
            return packets.filter(packet => packet.startsWith('42')).map(packet => JSON.parse(packet.slice(2)))
        }
        const main = await connect()
        const other = await connect()
        assert.equal((await main.send('market:subscribe', {})).success, false)
        assert.equal((await main.send('market:subscribe', 'MISSING')).success, false)
        assert.equal((await main.send('market:subscribe', ' btc/usdt ')).success, true)
        assert.deepEqual(events(main.packets).map(event => event[0]), ['market:orderbook', 'market:ticker'])
        const [, snapshot] = events(main.packets)[1]!
        assert.equal(snapshot.ticker.lastPrice, null)
        assert.equal((await other.send('market:subscribe', 'ETH/USDT')).success, true)
        other.packets.length = 0
        main.packets.length = 0

        const { placeOrder, cancelOrder } = await import('../src/modules/order/order.service.js')
        const { depositToWallet } = await import('../src/modules/ledger/ledger.service.js')
        const seller = await createTrader(db, 'socket-seller')
        await depositToWallet(seller.id, 'BTC', '2', 'socket-fund')
        await placeOrder(seller.id, 'BTC/USDT', 'SELL', 'LIMIT', '50', '1', 'socket-ask')
        await eventually(() => events(main.packets).find(event => event[0] === 'market:orderbook'))
        assert.deepEqual(events(main.packets).map(event => event[0]), ['market:orderbook'])
        main.packets.length = 0
        const take = () => placeOrder(userId, 'BTC/USDT', 'BUY', 'LIMIT', '50', '1', 'socket-bid')
        await take()
        await main.send('market:subscribe', 'MISSING')
        await other.send('market:subscribe', 'MISSING')
        const emitted = events(main.packets)
        assert.deepEqual(emitted.map(event => event[0]), [
            'market:orderbook', 'market:trade', 'market:ticker',
        ])
        const publicTrade = emitted[1]![1].trade
        const stored = await db.trade.findUniqueOrThrow({ where: { id: publicTrade.id } })
        assert.equal(publicTrade.price, stored.price.toFixed())
        for (const field of ['buyerId', 'sellerId', 'buyOrderId', 'sellOrderId', 'userId']) {
            assert.equal(Object.hasOwn(publicTrade, field), false)
        }
        assert.equal(emitted[2]![1].ticker.lastPrice, '50')
        assert.equal(events(other.packets).length, 0)
        main.packets.length = 0
        assert.equal((await take()).alreadyProcessed, true)
        await main.send('market:subscribe', 'MISSING')
        assert.equal(events(main.packets).length, 0)

        const ask = await placeOrder(seller.id, 'BTC/USDT', 'SELL', 'LIMIT', '60', '1', 'cancel-socket-ask')
        await main.send('market:subscribe', 'MISSING')
        main.packets.length = 0
        await cancelOrder(seller.id, ask.order.id, 'socket-cancel')
        await main.send('market:subscribe', 'MISSING')
        assert.deepEqual(events(main.packets).map(event => event[0]), ['market:orderbook'])
        assert.equal((await main.send('market:unsubscribe', 'BTC/USDT')).success, true)
        main.packets.length = 0
        await placeOrder(seller.id, 'BTC/USDT', 'SELL', 'LIMIT', '60', '1', 'after-unsubscribe')
        await main.send('market:subscribe', 'MISSING')
        assert.equal(events(main.packets).length, 0)
    })

    await t.test('ticker and public history follow execution order at tied timestamps', async () => {
        const { placeOrder } = await import('../src/modules/order/order.service.js')
        const { depositToWallet } = await import('../src/modules/ledger/ledger.service.js')
        const seller = await createTrader(db, 'ticker-seller')
        const buyer = await createTrader(db, 'ticker-buyer')
        await depositToWallet(seller.id, 'ETH', '2', 'ticker-base')
        await depositToWallet(buyer.id, 'USDT', '150', 'ticker-quote')
        for (const price of ['60', '70']) {
            await placeOrder(seller.id, 'ETH/USDT', 'SELL', 'LIMIT', price, '1', 'ticker-ask-' + price)
        }
        // Force a timestamp collision and give the later fill the lower UUID.
        await db.$executeRawUnsafe(`
            CREATE FUNCTION ticker_tie_fixture() RETURNS trigger LANGUAGE plpgsql AS $fixture$
            BEGIN
                NEW."createdAt" := transaction_timestamp();
                IF NEW.price = 60 THEN
                    NEW.id := 'f0000000-0000-4000-8000-000000000060';
                ELSE
                    NEW.id := '00000000-0000-4000-8000-000000000070';
                END IF;
                RETURN NEW;
            END;
            $fixture$
        `)
        await db.$executeRawUnsafe(`
            CREATE TRIGGER ticker_tie_fixture BEFORE INSERT ON "Trade"
            FOR EACH ROW EXECUTE FUNCTION ticker_tie_fixture()
        `)
        try {
            const result = await placeOrder(buyer.id, 'ETH/USDT', 'BUY', 'LIMIT', '70', '2', 'ticker-taker')
            assert.deepEqual(result.trades.map(trade => trade.price), ['60', '70'])
            const trades = await db.trade.findMany({ where: { buyOrderId: result.order.id } })
            assert.equal(trades.length, 2)
            assert.equal(trades[0]!.createdAt.getTime(), trades[1]!.createdAt.getTime())
            const response = await request('trades/ticker/' + encodeURIComponent('ETH/USDT'))
            assert.equal(response.status, 200)
            const { data } = await response.json()
            assert.equal(data.volume, '2')
            assert.equal(data.quoteVolume, '130')
            assert.equal(data.lastPrice, '70')
            assert.equal(data.priceChange, '10')
            const history = await request('trades/' + encodeURIComponent('ETH/USDT'))
            assert.equal(history.status, 200)
            const historyBody = await history.json()
            assert.deepEqual(historyBody.data.trades.map((trade: { price: string }) => trade.price), ['70', '60'])
            assert.ok(historyBody.data.trades.every((trade: object) => !Object.hasOwn(trade, 'executionSequence')))
        } finally {
            await db.$executeRaw`DROP FUNCTION ticker_tie_fixture() CASCADE`
        }
    })
})
