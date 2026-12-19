import type { Client } from 'pg'

export interface Discrepancy {
    check: string
    entity: string
    asset: string
    expected: string
    actual: string
}

// One SELECT gives every comparison the same PostgreSQL snapshot.
// Keep sums in NUMERIC and return text so JavaScript cannot round the results.
export async function reconcile(client: Client): Promise<Discrepancy[]> {
    const result = await client.query<Discrepancy>(`
        WITH ledger AS (
            SELECT "walletId", sum("availableDelta") AS available, sum("lockedDelta") AS locked,
                   sum("availableDelta") FILTER (WHERE type IN ('DEPOSIT','WITHDRAWAL')) AS funding
            FROM "LedgerEntry" GROUP BY "walletId"
        ), reserves AS (
            SELECT o."userId", CASE WHEN o.side = 'BUY' THEN p."quoteAssetId"
                                    ELSE p."baseAssetId" END AS asset,
                   sum(CASE WHEN o.side = 'SELL' THEN o.quantity - o."filledQuantity"
                       ELSE (ceil(o.price * o.quantity * scale.factor)
                           - ceil(o.price * o."filledQuantity" * scale.factor)) * scale.unit END) AS amount
            FROM "Order" o JOIN "TradingPair" p ON p.id = o."tradingPairId"
            JOIN "Asset" q ON q.id = p."quoteAssetId"
            CROSS JOIN LATERAL (SELECT ('1e' || q.decimals)::numeric AS factor,
                                       ('1e-' || q.decimals)::numeric AS unit) scale
            WHERE o.type = 'LIMIT' AND o.status IN ('OPEN','PARTIALLY_FILLED')
            GROUP BY 1, 2
        ), funds AS (
            SELECT w."assetId" AS asset, sum(w."availableBalance" + w."lockedBalance") AS held,
                   sum(l.funding) AS funding
            FROM "Wallet" w LEFT JOIN ledger l ON l."walletId" = w.id GROUP BY 1
        ), fees AS (
            SELECT "feeWalletId", sum(amount) AS total FROM "FeeLedgerEntry" GROUP BY 1
        ), fills AS (
            SELECT leg.id, sum(t.quantity) AS quantity FROM "Trade" t
            CROSS JOIN LATERAL (VALUES (t."buyOrderId"), (t."sellOrderId")) leg(id)
            GROUP BY 1
        ), comparisons(kind, entity, asset, expected, actual) AS (
            SELECT v.kind, w.id, w."assetId", v.expected, v.actual
            FROM "Wallet" w LEFT JOIN ledger l ON l."walletId" = w.id
            CROSS JOIN LATERAL (VALUES
                ('wallet.available', coalesce(l.available, 0), w."availableBalance"),
                ('wallet.locked', coalesce(l.locked, 0), w."lockedBalance")
            ) v(kind, expected, actual)
            UNION ALL
            SELECT 'wallet.reserve', coalesce(w.id, r."userId"), coalesce(w."assetId", r.asset),
                   coalesce(r.amount, 0), coalesce(w."lockedBalance", 0)
            FROM "Wallet" w FULL JOIN reserves r ON r."userId" = w."userId" AND r.asset = w."assetId"
            UNION ALL
            SELECT 'order.filled', o.id, p."baseAssetId", coalesce(f.quantity, 0), o."filledQuantity"
            FROM "Order" o JOIN "TradingPair" p ON p.id = o."tradingPairId"
            LEFT JOIN fills f ON f.id = o.id
            UNION ALL
            SELECT 'fee.balance', fw.id, fw."assetId", coalesce(f.total, 0), fw.balance
            FROM "ExchangeFeeWallet" fw LEFT JOIN fees f ON f."feeWalletId" = fw.id
            UNION ALL
            SELECT 'asset.conservation', a.id, a.id, coalesce(s.funding, 0),
                   coalesce(s.held, 0) + coalesce(fw.balance, 0)
            FROM "Asset" a LEFT JOIN funds s ON s.asset = a.id
            LEFT JOIN "ExchangeFeeWallet" fw ON fw."assetId" = a.id
        )
        SELECT c.kind AS "check", c.entity, a.symbol AS asset,
               c.expected::text AS expected, c.actual::text AS actual
        FROM comparisons c JOIN "Asset" a ON a.id = c.asset
        WHERE c.expected IS DISTINCT FROM c.actual
        ORDER BY 1, 2, 3
    `)
    return result.rows
}
