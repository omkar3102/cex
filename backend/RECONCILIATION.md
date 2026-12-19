# Financial checks

From backend, run `npm run --silent reconcile` with DATABASE_URL pointing at the intended PostgreSQL database. The CLI uses the environment or local .env and requires SELECT access only. It reads all markets in a single snapshot. Use a quiet period for large histories. Treat the resulting IDs and balances as private.

| Exit | Meaning |
| --- | --- |
| 0 | All comparisons agree |
| 1 | The JSON issues array contains mismatches |
| 2 | The check could not complete. Check configuration, connectivity and schema |

Each issue identifies the check, entity, asset and exact expected and actual amounts as decimal strings. Never convert them to JavaScript numbers for comparison.

| Check | Expected | Actual |
| --- | --- | --- |
| wallet.available and wallet.locked | Sum of the corresponding signed ledger deltas | Stored wallet balance |
| wallet.reserve | Open and partially filled LIMIT reservations across all pairs | Locked balance |
| order.filled | Total executed base quantity on that side | Stored filled quantity |
| fee.balance | Fee ledger total | Exchange fee balance |
| asset.conservation | Deposits less withdrawals | User available and locked funds plus exchange fees |

The entity is the wallet ID, order ID, fee wallet ID or asset ID respectively. A reservation without a wallet uses the user ID. For buys, round up the original cost and cumulative filled cost independently to the quote precision, then subtract. For sells use remaining base quantity. MARKET reservations settle or expire within one transaction.

Investigate an issue by tracing the affected wallet, order and trade references. The command never repairs data. It assumes zero opening balances with all external funding recorded as DEPOSIT or WITHDRAWAL. Unrecorded opening balances or historical transfers require investigation. Aggregate checks cannot prove that each trade charged the intended fee or detect every pair of compensating errors.

## Rollout

The migration 20261219000000_financial_checks is SQL-only. Prisma types do not express the PostgreSQL CHECK constraints. Use migrated databases for verification. A schema push alone will omit them.

Run reconciliation on a disposable restored copy first. Apply the migration there with the ordinary Prisma migration workflow, then reconcile again. A clean reconciliation alone does not validate every row constraint. The migration checks existing rows under table locks and rolls back all new constraints on failure. Schedule deployment accordingly. Investigate any named constraint failure before retrying. Do not reset the database or edit old migrations. Legacy MARKET buys may have null budgets. Historic trades may have null fee fields. Only the five ledger movement types in the migration are accepted.

## Tests

Run `node --import tsx --test tests/reconciliation.test.ts` or `node --import tsx --test --test-concurrency=1 tests/*.test.ts` from backend. The disposable database requirements in tests/README.md apply.
