# Backend integration tests

Run `npm test` from backend with Node 24, the existing npm dependencies, Docker Desktop (Linux containers) and the local postgres:17 image. No .env changes, manual seed or development database are needed. The runner never pulls an image.

Each test file runs in a separate Node process. Use one testDatabase(t) per file and await subtests sequentially. Import database-dependent application modules dynamically only after setup completes. The application caches its Prisma client on first import.

The harness creates a unique container, random credentials, local-only port and temporary data directory. It checks the database and role before deploying migrations with the test-only Prisma config and again before returning the client. Never run the test config manually or pass a development URL. Fixture traders start at zero. Fund them through the ledger so reconcileWallet can check both balances.

The test teardown disconnects Prisma and checks the exact container ID and ownership label before stopping it. Docker removes it automatically. After a forced interruption, inspect `docker ps -a --filter label=cex.test`. Only stop the specific test container after verifying its name and matching cex.test label. Never reset a shared database.

To type-check tests separately from the application build, run

    npx --no-install tsc --ignoreConfig --noEmit --strict --skipLibCheck --module nodenext --target esnext --types node tests/smoke.test.ts tests/prisma.config.ts tests/wallet.test.ts tests/matching.test.ts tests/idempotency.test.ts tests/financial.test.ts tests/contention.test.ts tests/api.test.ts

Run wallet races alone with `node --import tsx --test tests/wallet.test.ts`. A test transaction holds wallet rows until PostgreSQL reports all requests waiting on locks, then releases them. Bids at 80 and asks at 100 avoid fills so balances reflect reservations and withdrawals only.

Run matching and cancellation races alone with `node --import tsx --test tests/matching.test.ts`. These tests hold the trading-pair row and wait for each request to queue before releasing it. Whole-number prices and quantities give exact quote amounts. The checks cover trades, reserves, cancellation refunds, and maker and taker fees.

Run idempotency tests alone with `node --import tsx --test tests/idempotency.test.ts`. Replay regressions enforce one financial operation per key, including concurrent retries, conflicts and legacy MARKET BUY orders. Financial-state and market-broadcast checks fail the suite on duplicate writes or events.

Run the financial tests alone with `node --import tsx --test tests/financial.test.ts`. Rollback scenarios install temporary PostgreSQL triggers only inside the verified disposable database and remove them after each scenario. Regression tests enforce rounded quotes for LIMIT and MARKET fills, skipping zero-quote matches, and full refunds for high-precision MARKET BUY budgets.

Run the contention and API tests alone with `node --import tsx --test tests/contention.test.ts tests/api.test.ts`. The contention tests use PostgreSQL locks and temporary fixture triggers. The API tests bind Express and Socket.IO to a loopback port and use generated test credentials. Regression tests enforce FIFO on timestamp ties, family revocation during logout/refresh races, and execution order in the ticker and public trade history. The smoke suite also validates sequence backfill and defaults using legacy rows in the disposable database.
