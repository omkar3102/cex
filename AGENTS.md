# CEX Backend — Agent instructions and project handover

Last updated: 2026-12-15

## Current status and objective

This is a portfolio-level spot centralized exchange (CEX), not a derivatives exchange or a production-ready financial platform. Core backend functionality is approximately 90% complete (informal estimate, not measured coverage). The current phase is **backend testing and hardening**, not major feature development. Start with a read-only audit, then concurrency and double-spending tests.

This document reflects prior development conversations and manual test outputs, not a fresh inspection of the repository. Verify every implementation detail against the actual source, schema, migrations and package scripts. Report discrepancies before changing code.

## Working rules

- Preserve the existing architecture and working behavior. Prefer small, targeted changes over rewrites.
- First inspect the repository and report findings; wait for approval before implementing fixes or tests.
- Never reset, truncate, seed over, or run destructive migrations against the existing development database. Do not run integration tests until a separate disposable test database is configured and its identity verified. Do not assume an environment variable named TEST is sufficient isolation.
- Do not expose secrets, tokens or connection strings. Do not commit, push, deploy, or install dependencies without approval.
- Use existing package manager and scripts. Inspect current Git status; preserve unrelated changes.
- Explain each issue, affected file/function, proposed fix, and why it matters. Work in small phases; report commands, actual test results, failures and remaining risks. Do not claim tests passed unless executed successfully.
- The developer wants to learn backend engineering; explain significant financial and concurrency decisions.

## Architecture and stack

- Node.js, Express, TypeScript, PostgreSQL (Docker), Prisma, Socket.IO; separate Next.js frontend.
- Repository has backend/ and frontend/ directories. Confirm exact paths and scripts locally.
- Prisma 7.x (previously reported 7.10.1), PrismaPg adapter, generated client previously at src/generated/prisma. ESM/NodeNext with .js import extensions.
- Routes → middleware → controller → service → repository → Prisma → PostgreSQL.
- Modules include auth, user, asset, wallet, ledger, trading-pair, order, matching-engine, trade, fee-wallet, admin and socket. Confirm names in source.
- Use Prisma.Decimal for financial calculations; never convert monetary values to JS Number for arithmetic.

## Implemented functionality (reported)

### Authentication and assets
- Registration/login, bcrypt, normalized email, JWT access tokens (15 minutes), HttpOnly refresh cookies, hashed refresh tokens, session families, rotation, reuse detection, logout/revocation and authentication middleware.
- BTC (8 decimals), ETH (18), USDT (6); wallets initialized for users. Trading pairs include BTC/USDT, ETH/USDT and reportedly BTC/ETH.
- Wallet available and locked balances; ledger deposit, withdrawal, lock, unlock, history and cursor pagination. Idempotency keys and conditional balance updates; transaction-client support.
- Deposits/withdrawals are internal accounting only. No real blockchain custody, deposit confirmation or withdrawal broadcasting is implemented. Audit access control for simulated funding endpoints before any public deployment.

### Orders and matching
- LIMIT BUY/SELL, order retrieval/history, cancellation of OPEN/PARTIALLY_FILLED orders, idempotent placement, partial-fill-aware fund release.
- LIMIT BUY reserves price × quantity (rounded up to quote precision); LIMIT SELL reserves base quantity.
- Matching uses opposite-side resting LIMIT orders, price-time priority, resting order execution price, self-trade exclusion, multiple matches and partial fills. Raw SQL matching queries use FOR UPDATE and deterministic ordering by price, createdAt, id. Pair-level serialization was reported; verify implementation and lock order.
- MARKET BUY accepts quoteAmount only; MARKET SELL accepts quantity only. Market price is null. Market BUY locks quote budget; MARKET SELL locks base quantity. Neither rests in the book. Market-to-market matching is prohibited.
- Market BUY matches lowest asks first; MARKET SELL matches highest bids first. Unused budget/base is unlocked. Current behavior: FILLED for fully consumed request, EXPIRED for unfilled remainder or no liquidity. Market BUY quantity is set to executable base quantity, so quantity may equal filledQuantity even when status is EXPIRED. Verify rounding/dust semantics rather than silently changing this contract.
- Order fields include side, type, status, price, quantity, filledQuantity, quoteAmount, tradingPairId, userId and idempotencyKey. Confirm schema.

### Trade settlement and market data
- Planned matches validated before execution; trade records, order fill updates, settlement and fees run within a transaction. LIMIT BUY price improvement refunded. Buyer receives base; seller receives quote. Reported maker/taker fee is 0.1% each, rounded down to received asset precision; fee wallet collects fees. Admin fee endpoint checks DB role.
- Quote trade amount is price × quantity rounded down to quote asset precision. Verify all validation uses the same rounding convention; exact unrounded equality in executePlannedMatches is a potential issue, not a confirmed bug.
- Public aggregated order book (bids descending, asks ascending), public trade history, authenticated user history, ticker (last price, change, percentage, high/low, 24h volumes). Reported ticker change uses earliest trade within rolling 24h rather than exact boundary price; no trades gives null price statistics and zero volume.
- Socket.IO market rooms market:${symbol}, subscribe/unsubscribe, initial book/ticker snapshots, live trade/book/ticker events after commit. Public trade payload excludes user/order IDs; idempotent replays should not duplicate events. Verify.

## Financial invariants to protect

- Available and locked balances must never be negative; total wallet balance equals their sum.
- Ledger movements must reconcile with wallet changes. LOCK/UNLOCK preserve total funds.
- For trades, base and quote debits must equal credits including fees; deposits/withdrawals are explicit external accounting movements.
- No order overfill, duplicate settlement, self-trade, or execution outside LIMIT price bounds. Price-time priority must be preserved under concurrency.
- Cancellation/expiry must release only the remaining reservation belonging to that order. Never consume another order's reservation.
- All order, trade, ledger, fee and wallet mutations must commit atomically or roll back together.
- Idempotency must distinguish exact replay from key reuse with different payload/user/operation, including concurrent requests.
- Respect asset/pair precision, minimum executable quantities and dust; avoid zero-value trades and budget overspend.

## Manual verification completed

These are historical observations, not an automated test suite or a guarantee of current behavior.

| Scenario | Observed result |
|---|---|
| Auth refresh rotation/reuse | Reuse returned 401 in manual test |
| Ledger deposit/withdraw/lock/unlock | Basic flows exercised; lock/unlock verified |
| LIMIT orders and cancellation | Placement, matching, partial fills, cancellation and settlement exercised |
| MARKET BUY full fill | 100 USDT → 0.002 BTC gross across two 50 USDT trades; FILLED |
| MARKET SELL full fill | 0.001 BTC at 49,000 → 49 USDT gross; FILLED; fees verified |
| MARKET BUY partial liquidity | 200 USDT budget, 150 spent, 50 unlocked; 0.003 BTC gross; EXPIRED; ledger verified |
| MARKET SELL no liquidity | ETH lock and equal unlock observed; full API response not retained |
| MARKET SELL partial liquidity | 0.006 BTC requested, 0.005 filled, 0.001 unlocked; EXPIRED |

Latest test (2026-12-14): MARKET SELL BTC/USDT order 64eb97ea-6375-4f84-8232-b8fddd5662bb consumed five bids of 0.001 BTC each at 20000, 5000, 3000, 2000, 1000 USDT, in that order. Gross proceeds 31 USDT; expected seller net 30.969 USDT at 0.1% fee. First trade settlement and order LOCK/UNLOCK directly verified. Seller BTC available changed from 0.99759999 to 0.99259999, locked remained zero after completion. Full per-trade ledger output was truncated and pre-test USDT balance was unavailable, so aggregate USDT and fee-wallet reconciliation were not independently verified. Do not treat this as exhaustive coverage. Prices were intentionally artificial test data.

## Testing and hardening roadmap

### Phase 1 — Read-only audit (NEXT ACTION)

Inspect schema, migrations, transaction boundaries, wallet conditional updates, lockFunds, placeOrder, cancelOrder, matching queries, executePlannedMatches, settleTrade, fee handling and idempotency. Identify isolation level, lock ordering, deadlock/retry behavior and cross-pair wallet contention. Inspect existing test tooling and database configuration. Report prioritized findings with file/line references, evidence, proposed tests and minimal fixes. No edits or database writes in this phase.

### Phase 2 — Isolated automated test setup

After approval, configure a disposable PostgreSQL test database distinct from development, with explicit safety guards, deterministic fixtures and migrations. Select test runner based on existing tooling (do not assume Jest/Vitest). Test actual PostgreSQL transactions, not just mocked Prisma. Document how to run tests and clean up only test-owned resources.

### Phase 3 — Concurrency and idempotency (first implementation priority)

- Concurrent BUY orders each requiring 80 USDT from a wallet funded with 100 USDT: at most one succeeds; expected one success under valid fixtures; no negative balance, orphan order or ledger entry. Verify remaining available and locked balances.
- Concurrent withdrawals and order placement against same wallet; simultaneous orders across different pairs sharing an asset wallet.
- Concurrent incoming orders targeting the same resting order: no overfill or duplicate settlement.
- Cancellation racing with matching: consistent final status, fills and reservation release.
- Simultaneous identical idempotency keys: one logical operation; conflicting payload/user must not leak data or duplicate mutations.
- Test lock contention/deadlocks and bounded retry behavior where appropriate. Use synchronization/barriers where practical, repeat races, and assert database state rather than relying only on HTTP responses.

### Phase 4 — Atomicity and financial consistency

- Force failures after fund lock, trade creation, partial settlement and fee credit; verify all related mutations roll back and no pre-commit socket event escapes.
- Reconcile wallet deltas, ledger, trade quantities and fee wallet balances for full/partial fills, cancellations and price improvement.
- Audit decimal rounding, quote precision, cumulative reservation rounding, tiny quantities, zero quote amounts, dust and market BUY budget boundaries.
- Verify all market cases: no liquidity on both sides, insufficient funds, partial fills at multiple prices, full fills, residual refund, self-trade exclusion and no resting MARKET orders.
- Verify FIFO at equal price and order book consistency.

### Phase 5 — Security and API reliability

Audit authentication, refresh rotation races, authorization/ownership, admin and funding endpoints, validation, rate limiting, CORS/cookie/CSRF settings as applicable, error mapping, secret handling and logging. Verify socket input validation and event behavior. Add regression tests for confirmed issues.

### Phase 6 — Final verification and deployment preparation

Run full automated suite and TypeScript build using actual repository scripts; review diff, API documentation, environment configuration, logging and deployment readiness. Frontend integration and deployment remain separate work. Real blockchain integration is outside current scope. Do not label the exchange production-ready based on passing portfolio tests.

## Progress tracking

Update this section after each approved phase with date, files changed, commands executed, test counts/results, confirmed fixes, open issues and next action. Keep historical observations distinct from newly verified results.

- 2026-12-15: Core feature development largely complete; main manual market-order scenarios exercised. Automated concurrency, rollback, financial audit, security and integration testing pending. Next: Phase 1 read-only audit.

- 2026-12-15 Phase 1 audit completed. The execution quote rounding mismatch and ledger replay validation issues remain open. No business logic changes.
- 2026-12-15 Phase 2 completed. Updated backend/package.json and added backend/tests/{database.ts,prisma.config.ts,fixtures.ts,smoke.test.ts,README.md}. Run npm test from backend using Node 24, existing tsx and local Docker postgres:17. Two tests passed (identity rejection and migrated disposable database with reconciled deposit). Targeted TypeScript no-emit check passed. No development database access. See backend/tests/README.md for isolation rules. Next pending approval is Phase 3A wallet concurrency, starting with two concurrent 80 USDT reservations against 100 USDT. Concurrency and rollback remain unverified.
- 2026-12-15 Phase 3A completed. Added backend/tests/wallet.test.ts and updated backend/tests/README.md. npm test passed 11/11 initially and 12/12 after adding simultaneous users (includes parent test and two smoke tests). Targeted tsc --noEmit passed. No test containers remained. Wallet lock barrier verified overlap. Two 80 USDT BUYs against 100 produced one open order, one lock, 20 available and 80 locked. Withdrawal races, shared assets, duplicate 40-unit funding operations, five three-way rounds and four orders across two users passed. Service-level tests only, no execution liquidity. Duplicate withdrawal with insufficient remaining funds still needs Phase 3C. No business code changes. Next pending approval is Phase 3B matching and cancellation concurrency.

- 2026-12-15 Phase 3B completed for same-pair matching and cancellation. Added backend/tests/matching.test.ts and updated backend/tests/README.md. npm test passed 22/22. The matching file passed 10/10 on a fresh rerun (nine scenarios and the parent test). Targeted tsc --noEmit passed. Both runs removed their temporary containers. Tests queued requests on the trading-pair row, verified one fill for competing takers, cancellation before and after fills, duplicate cancellations, and MARKET versus LIMIT in both arrival orders. Checked wallet and ledger reconciliation and fee wallet totals. Changes are limited to tests and documentation. Strict equal-price FIFO admission, cross-pair settlement contention and forced rollback remain open. Phase 3C idempotency awaits approval.

- 2026-12-15 Phase 3C added backend/tests/idempotency.test.ts and updated backend/tests/README.md. npm test reported 31 passed, zero unexpected failures and six expected failures across 37 tests. The targeted TypeScript check passed and Docker removed the test containers. LIMIT and cancellation replays, ordinary funding replays, request conflicts and single-mutation assertions passed. Confirmed outstanding defects are small deposit and withdrawal replay, deposit accepting a matching UNLOCK key, duplicate withdrawal losing the balance check, concurrent cross-pair key conflict lacking a 409, and MARKET BUY replay rejecting its original budget because createOrder omits quoteAmount. The financial-state and broadcast checks are enforced independently of the TODO assertions. All changes are in tests and documentation. Targeted idempotency fixes and Phase 4 await review.

- 2026-12-15 Phase 4 rollback and financial tests added in backend/tests/financial.test.ts. Targeted tsc --noEmit passed. npm test reported 56 passed, zero unexpected failures and eight expected failures across 64 tests. All 12 injected faults rolled back complete financial state and emitted no market broadcasts, including multi-fill, refund, cancellation and commit failures. Financial checks covered cumulative LIMIT rounding, independent reservations, market refunds and quantity steps, settled fee rounding, BTC/ETH, dust, precision validation and database overflow. Confirmed two financial defects. Positive rounded quotes can fail in execution and an expired MARKET BUY with 123456789012345678.123456 USDT and zero fills left 0.003456 USDT locked. Both have TODO assertions. Dust coverage checks zero-value settlement and rollback; the intended lifecycle of residual dust still needs a decision. No production code edits. Remaining test work includes strict FIFO, cross-pair settlement contention and deadlock or timeout behavior, and Phase 5 auth, API and WebSockets.

- 2026-12-15 Remaining concurrency and Phase 5 integration coverage added in backend/tests/contention.test.ts and backend/tests/api.test.ts. Targeted tsc --noEmit passed. The final npm test run reported 70 passed, zero unexpected failures and 11 TODOs across 81 tests, with no remaining test containers. Observed both cross-pair trades reconcile shared fees under contention, a real deadlock rolls back its victim, and a PostgreSQL lock timeout rolls back the order and reservation. The deadlock victim returned an error. Distinct timestamps preserve FIFO, while a forced tie demonstrates the documented UUID fallback. Strict FIFO on ties is a policy decision. HTTP tests cover auth, role and ownership, cookie and origin configuration, session reuse and logout. Socket.IO uses real loopback clients for snapshots, room isolation, committed trade and cancellation events, and replay suppression. Two new defects were reproduced: logout racing with rotation leaves one active successor, and tied trade timestamps can make ticker lastPrice select the wrong fill. A first ticker fixture showed trades within one transaction can have distinct stored times through Prisma, so the regression creates an explicit timestamp tie. Coverage does not include deployed proxy or TLS settings, load limits, or arbitrary snapshot/live-event interleavings. Source behavior is unchanged. Fixes await review.

- 2026-12-15 Financial fix batch completed. Matching, execution and settlement share quote rounding at the quote asset precision. LIMIT planning skips zero-quote fills and execution and settlement reject them. Reservation, fill, fee and refund arithmetic use a local 90-significant-digit Decimal constructor, with asset rounding still applied at the existing boundaries. LIMIT and MARKET settle the rounded one-satoshi trade, valid liquidity after dust still fills, and the large empty MARKET BUY refunds all digits. Backend and targeted test tsc --noEmit passed. npm test reported 72 passed, zero unexpected failures and nine TODOs across 81 tests. Docker removed its test containers. No schema or development data changes. Existing stranded funds, if any, were outside this batch. Idempotency, logout and ticker fixes and the strict FIFO policy remain open.

- 2026-12-15 Idempotency fix batch completed. Deposit and withdrawal share replay validation for wallet owner, asset, amount, operation type and reference. Rechecks after rollback handle a competing withdrawal that consumed the remaining available funds and a concurrent unique-key conflict across markets. New MARKET BUY orders persist quoteAmount in the existing column. Legacy orders with a null quoteAmount verify the original budget from the matching LOCK ledger entry. All six prior idempotency TODOs now pass, and a new test verifies a legacy order that spent 80 from a 100 USDT budget. Backend and test tsc --noEmit passed. Targeted idempotency suite passed 16/16. Full npm test reported 79 passes, zero unexpected failures and three TODOs across 82 tests. Docker test containers were removed. No migrations or development data changes. Remaining TODOs cover the logout race, ticker ordering and the strict FIFO policy.

- 2026-12-15 Completed the remaining three tracked fixes. Refresh rotation and logout take the same transaction-scoped refresh-family lock. Logout revokes the family even if rotation already issued a successor. Separate login families are preserved. Access JWTs continue to expire on their existing schedule. Matching uses the PostgreSQL order admission sequence after price, and ticker and trade history use the trade execution sequence. The generated Prisma client was regenerated and internal sequence fields are excluded from API responses. The ordering migration preserves historical createdAt/UUID order during backfill and assigns sequences under the existing pair lock for new rows. Targeted backend and test tsc --noEmit passed. Focused tests passed 17/17. Final npm test passed 80/80 with no TODOs. Disposable migration validation covered a fresh database and a populated pre-migration schema. No development database migration or data write. Review and apply the pending migration to a verified target before running the updated backend there. The migration takes exclusive locks on Order and Trade during backfill.

## Frontend development

- 2026-12-15 Backend core completed for portfolio scope. The user confirmed the development ordering migration and Prisma status. Frontend phases 1 and 2 now have a static spot terminal preview in frontend/src/app/trade/[symbol] and frontend/src/components/trading. The home route opens BTC-USDT. Next.js App Router, TypeScript, Tailwind CSS, self-hosted Inter, Lucide and TradingView Lightweight Charts support the preview. The exchange brand is VelocityX with an angular VX mark. The Demo data badge covers the entire UI. Sample prices, chart, balances and order activity are local. Order submission opens a preview only. User actions reset on reload. npm run lint, tsc --noEmit, and npm run build passed. Browser checks covered desktop, mobile and MARKET BUY preview.
- Next review phase is authentication and session integration. Preserve cookie credentials and coordinate refresh calls across requests. After that, connect the trading pair selector and ticker, order book and trades to REST and Socket.IO. The backend currently exposes recent trades and no OHLCV endpoint. Plan candle aggregation based on exchange trades. Wallet valuation needs a reliable exchange conversion price. Keep simulated funding explicit and reuse idempotency keys for actual retries. No frontend work requires database resets.

- 2026-12-15 Frontend phase 3 completed. frontend/src/components/account.tsx, components/trading/terminal.tsx, app/globals.css, services/auth.api.ts and app/api/[scope]/[action]/route.ts connect registration, login, session checks, refresh and logout. Set BACKEND_ORIGIN in ignored frontend/.env.local to the Express origin without /api. The session endpoint returns user ID only. No backend edits. npm run lint and npm run build passed after correcting Web Locks typing and effect cleanup. From backend, node --import tsx --test ../frontend/tests/auth.integration.mjs passed 1/1 using disposable PostgreSQL, Express, Next and a simulated cookie jar. Eight concurrent checks shared one refresh. Browser verified signed-out forms only. Cross-tab rotation needs browser testing. Market data, balances and orders remain simulated. Next review is public market data.
