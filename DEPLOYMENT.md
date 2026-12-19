# VelocityX deployment checklist

This is a paper-trading demonstration. All balances are simulated. No custody or blockchain transfers are supported.

## Release layout

Use Node 22.18 or a compatible newer Node 22 release. Deploy two services from the same reviewed commit. Set their working directories to backend and frontend. Each has its own package-lock.json. Use one persistent backend process with WebSocket upgrades and one PostgreSQL database. Tickets, rate counters and Socket.IO rooms are in memory.

Review git status before publishing. Include untracked application files, migrations, environment templates and tests. Exclude local credentials and build output. The former local Compose password may exist in Git history. Use fresh, independent credentials for every remote service.

## Backend

- Set NODE_ENV=production and use the host's PORT. Set FRONTEND_URL to the exact public HTTPS origin without a path or trailing slash. Leave CLIENT_URL unset. Use a random JWT_SECRET generated from at least 32 random bytes, and the provider's PostgreSQL DATABASE_URL with its required TLS settings. Keep these values in the hosting provider's secret store.
- Build from backend with npm ci --include=dev and npm run build. The install step generates the Prisma client. Keep the Prisma CLI and tsx available to release jobs.
- Verify the database identity and take a restorable backup before updating an existing database. Run npm run db:deploy once in the release job. Allow time for sequence backfills and constraint validation. Investigate any failures before serving traffic.
- For a fresh demo database run npm run db:seed to initialize BTC, ETH, USDT and the three trading pairs. This also updates existing pair settings, so review before re-running on an established database. Run npm run reconcile and check for zero discrepancies.
- Start with npm start. Probe /healthz for process liveness and /readyz for access to the Trade execution sequence. Readiness does not verify every migration or seeded market.
- For local Compose, set POSTGRES_PASSWORD in backend/.env to match the existing local volume. Changing an environment value does not rotate a stored PostgreSQL password.

## Frontend

Set BACKEND_ORIGIN and PUBLIC_SOCKET_ORIGIN to the backend HTTPS origin without /api. Use npm ci, npm run build and npm start or the hosting provider's Next.js runtime. Serve both services over HTTPS. Confirm that the host forwards Set-Cookie and supports WebSocket upgrades. Do not put database credentials or JWT secrets in the frontend.

## Traffic limits

Fixed one-minute windows apply per backend process. The API allows 1,200 requests per peer address. Login and registration share 60 attempts per peer and 10 per normalized email. Funding allows 20 operations per account. Placement and cancellation each allow 60 per account. Stream tickets allow 30 per account. WebSocket handshakes allow 120 per peer and market subscription changes allow 60 per socket.

The direct peer can be a shared proxy or the Next.js server. Configure per-visitor throttling at the public edge and monitor 429 responses. Do not trust arbitrary forwarded IP headers. Additional instances require shared counters, ticket storage and socket coordination.

## Verification

Run npm run lint and npm run build in frontend. From backend, with Docker running and postgres:17 available, run npm run build followed by the complete suite.

```sh
node --import tsx --test --test-concurrency=1 tests/*.test.ts ../frontend/tests/*.integration.mjs
```

Before sharing a public link, verify the deployed health endpoints, login, cookie refresh, two-account matching, cancellation, private updates, reconnect and logout. A fresh database has no orders. Use two demo accounts to demonstrate fills. If release checks fail, stop traffic and review the schema before reverting application versions. Never reset a populated database.

## Optional paper-market simulator

Enable only against a demo database with all three seeded markets. Set SIMULATION_ENABLED=true on the single backend and restart it. The default is disabled. A valid public market subscription starts one shared loop. After five minutes without any public market subscribers it cancels its own resting quotes and pauses. Normal shutdown attempts the same cleanup. If interrupted abruptly, start the enabled backend in off mode to clear remaining quotes.

Run commands in the backend directory on the same instance as the server. These set local overrides in ignored .simulation.json. No public control endpoint is exposed.

| Command | Effect |
| --- | --- |
| npm run simulate | Force activity while this command runs. Ctrl+C returns to auto. A lost lease expires after ten seconds. |
| npm run simulate -- --duration=30 | Force activity for 30 minutes, then return to auto. |
| npm run simulate -- on | Stay on until overridden, including across restarts with persistent storage. |
| npm run simulate -- off | Pause even if visitors are connected and cancel bot quotes. |
| npm run simulate -- auto | Restore visitor control. |

One maker and one taker use non-login demo accounts. Each receives a single ledger grant of 100 BTC, 3,000 ETH and 10,000,000 USDT. No automatic top-ups occur. Quotes move around synthetic centres of 50,000 BTC/USDT, 2,500 ETH/USDT and 20 BTC/ETH. Each cycle visits one pair in rotation and targets 12 levels per side. The next cycle starts about 1.2 seconds after completion. These are simulated prices, not external quotes. Orders can execute against visitors and leave permanent trades, fees and ledger entries. Monitor storage and balances. Pausing does not reverse fills. A timed override can expire while a visitor is still present, in which case auto mode continues trading.

## Railway release

Select the reviewed omkar-trade branch and set the API service root to /backend. The Dockerfile installs locked dependencies and generates the client at build time. Run a single replica. Keep the PostgreSQL service private and reference its DATABASE_URL in the API service. Generate a fresh JWT_SECRET in the hosting environment. Use the exact deployed browser origin for FRONTEND_URL. Until the frontend exists, https://frontend.example.invalid is a reserved placeholder that prevents unapproved browser origins from subscribing.

For the first deployment to a new, verified empty demo database, run this pre-deploy command.

```sh
npm run db:deploy && npm run db:seed && npm run reconcile
```

For later releases remove the seed step. Keep the Dockerfile start command, probe /readyz and expose only the API via HTTPS. Test /healthz, /readyz, /api/trading-pairs and a public Socket.IO subscription. Set SIMULATION_ENABLED=true only on the intended demo release. Keep the user database separate from local development. No local account credentials or balances should be copied.
