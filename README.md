# Solana meme-coin agent desk

Paper trading is the default. This process does not hold your main wallet, and it will not broadcast a transaction unless you opt into live mode and then separately choose a session key.

The desk is a safety-first paper trader with an opt-in live path. Discovery, fail-closed filters, risk limits, paper fills, and the dashboard are in place. A private RPC is required before a public-source session can get past the authority checks. The default profile is conservative: a bonding-curve coin is killed until LP burn or lock is proven. `filters.profile` can be `balanced` or `early` when you want that trade-off explicitly. Live mode can book the wallet balance after confirmation when `execution.bookWalletDelta` is true. The default still books the Jupiter quote.

This is not financial advice. Meme coins regularly go to zero. A passing filter is not a reason to risk money you cannot lose.

## How a trade is allowed to happen

No single stage both finds a coin and approves it.

```text
sources → Scout → Filter → Analyst → Risk → Executor → Journal
                 └ kill ──→ Journal
                              └ reject → Journal
```

| Stage | Can do | Cannot do |
| --- | --- | --- |
| Scout | List new mints from DexScreener, Pump.fun, Raydium, GeckoTerminal | Score or approve |
| Filter | Kill on hard rules | Be overridden by a later stage |
| Analyst | Score survivors from 0 to 100 | Approve, size, or waive a kill |
| Risk | Approve a size, or refuse. Also the only stage that can approve a stop | Skip the daily loss limit |
| Executor | Paper-fill, or prepare a Jupiter swap, or broadcast with a session key | Act without a risk approval |
| Logger | Append every decision | Change one |

Mint authority, freeze authority, and LP status are always checked. Unknown data is a kill. There is no config flag that turns those checks off.

The executor re-checks the approval at runtime: wrong agent, mint mismatch, expiry, replay, pause, or the kill switch all refuse the order. An analyst object cannot be cast into a fill.

## Layout

```text
config/                 paper, fixture, and live examples
src/agents/             scout, filter, analyst, risk, narrator, logger
src/execution/          paper fills, Jupiter quote/swap, executor
src/sources/            one module per venue, plus RPC enrichment
src/orchestrator.ts     one tick: exits first, then new candidates
src/index.ts            wires the process and the live-mode gate
src/cli.ts              kill, pause, resume
src/statusServer.ts     loopback JSON for the dashboard
dashboard/              React desk UI
data/                   journal and paper book (gitignored)
runtime/KILL            sticky kill switch (gitignored)
```

## Setup

Node.js 20 or newer.

```bash
cp .env.example .env
npm install
npm test
npm run fixture:once
```

`fixture:once` stays offline. It should kill the active-mint and thin-pool examples, and paper-buy the clean example at 0.25 SOL.

`npm run paper` uses the public data sources. Expect most coins to be killed. That is the filter doing its job. With `filters.profile` set to `conservative` (the default), Pump.fun coins still on the bonding curve are killed until something proves the LP is burned or locked. `balanced` allows an in-progress curve only after `balancedMinProgressPct` (default 70). `early` allows an in-progress curve, caps bundle share more tightly, sizes at `earlySizeScale` (default 0.4) of the normal maximum, and requires a honeypot round trip. Mint authority and freeze authority still kill in every profile. A completed curve, or an LP that is known to be unlocked, still kills. Bonding-curve `complete` and progress are recorded and are not LP-burn proof.

`frontend-api-v3.pump.fun/coins` returns 404. The Pump source tries that configured URL and, on 404, 403, 429, or a 5xx, falls back to Jupiter Token API v2 `GET /tokens/v2/recent`, keeping only `launchpad: "pump.fun"`. Curve progress is read from the on-chain bonding-curve account when the RPC answers. Jupiter audit flags are not treated as revoked mint or freeze authority.

A real paper session needs a private Solana RPC (Helius, QuickNode, Triton, or another endpoint you control). The public mainnet URL rate-limits `getAccountInfo` and `getTokenLargestAccounts`. Those fields then stay unknown, and the filter kills the mint. Set `SOLANA_RPC_URL`. Optional backups go in `SOLANA_RPC_FALLBACK_URLS` as a comma-separated list. There is no Geyser client. A premium `SOLANA_RPC_URL` is the supported way to read the chain faster. Mint authorities are cached for 10 minutes and LP owners for 5 minutes. Reads retry with backoff across the URL list. A broadcast is not retried after a timeout, because the first send may already have landed.

Held positions are re-priced every tick once the cached mark is older than `network.priceMaxAgeMs` (10 seconds). The price path is DexScreener, then Jupiter price v3. It does not wait for the mint to show up in scout again.

Logs are JSON. Set `LOG_PRETTY=1` for a local console.

A paper session that can get past the authority checks:

```bash
# offline: kills two fixture mints and paper-buys CLEAN for 0.25 SOL
npm run fixture:once

# public sources, your RPC. Replace YOUR_KEY in config/paper.private-rpc.example.json
# or export SOLANA_RPC_URL. One tick:
SOLANA_RPC_URL="https://mainnet.helius-rpc.com/?api-key=YOUR_KEY" npm run paper:once
```

`paper:once` discovers from DexScreener, Pump (via the Jupiter fallback when `/coins` 404s), Raydium, and GeckoTerminal, then enriches each mint over the RPC. A coin is bought only when every hard rule is known and passing, the score clears 70, and risk sizes it. New Pump.fun curve coins still die on LP until burn or lock is proven. That is expected. Raydium pools with `burnPercent >= 95` are the ones that can carry LP evidence.

## Dashboard

The UI lives in `dashboard/`. Until the status process answers, the page shows an empty paper book and says the feed is offline. It does not invent positions or a rising equity curve. `?sample=1` is the only way to see the built-in sample.

```bash
npm run status
npm run paper
npm run dev --prefix dashboard
```

Open http://127.0.0.1:5173. The status process only listens on `127.0.0.1:8787`. Vite proxies `/api` to it. `GET /api/health` is the same snapshot reduced to mode, control, failing sources, top kill rules, and pending transactions. The page shows that strip when any of those are present. The page opens `/api/events` for live snapshots and falls back to polling `/api/desk` every 2 seconds. Pause and kill from the page write the same `runtime/` files the trading loop already watches. The page does not clear a kill. Use `npm run reset-kill -- --i-mean-it` for that.

Each tick that can mark every open position writes an `equity` journal line and stores the last price on the portfolio. The curve and unrealized PnL come from those marks. A missing price leaves that position unmarked instead of inventing a PnL.

Paper mode is the default and is labeled in the header. If the config is `live`, the page shows a red warning that swaps can be prepared or broadcast. Live trading still needs the environment gates in the section below. The client is `dashboard/src/data/client.ts`.

## Risk defaults

Edit `config/paper.example.json`. The process warns at startup when a value is looser than the desk's conservative baseline. It does not silently clamp your numbers, except that authority and LP checks cannot be disabled.

| Control | Default |
| --- | --- |
| Profile | `conservative`. `balanced` and `early` are explicit and smaller |
| Max position | 0.25 SOL, scaled by the profile |
| Max share of book | 5% |
| Max open positions | 3 |
| Stop loss | 15% from the fill |
| Trail | arms after +12%, then exits on a 12% giveback |
| Daily loss | 0.5 SOL of new entries. Stops still run |
| Entry slippage | 100 bps, then the paper fill is refused |
| Starting paper equity | 10 SOL, only when no portfolio file exists |

A corrupt portfolio file is not replaced with a fresh 10 SOL. Fix or delete it yourself.

Paper fills worsen the spot price by `notional / liquidity`, plus the square of that ratio, so a thin pool is worse than a straight line. The result is still capped at 50%. Entries that would exceed the slippage cap do not fill. Stops still fill, and the journal says when impact was past the cap.

Bundle percent defaults to the largest holder's share of supply. That over-rejects whales and can miss a bundle of many small wallets. A same-slot cluster in the first 30 minutes, or an adjacent-slot cluster of wallets in the first 60 minutes, can only raise that figure. It cannot lower it. Coins younger than 60 minutes also spend one parsed-transaction read of at most 12 signatures so those wallets can be counted. Older coins skip that read. `require-source-field` still kills a mint with no bundle figure, including when our own cluster calculation did not produce one.

`filters.honeypot` defaults to off. `require`, and the `early` profile, quote 0.01 SOL of WSOL into the mint and then quote selling those tokens back. Nothing is signed or broadcast. Two Jupiter quote calls run only after the other hard rules pass. A missing quote or a return below half the probe is a kill. The extra latency is those two HTTP round trips.

A known drop in the dev wallet's balance penalizes the analyst score by at most 8 points. That is not a kill. Set `filters.devSoldKillPct` above zero if a drop of that size should kill, and remember that an unknown figure then kills too. The first balance is cached in `data/dev-balances.json` for 60 seconds so the desk does not reread it every tick. `risk.devSellDropPct` is separate: it can close an open position when the balance falls after entry.

`risk.scoreSizing` defaults to off, so a passing score takes the profile cap. `linear` sizes from the minimum up to that cap as the score rises from `analyst.minScore` to 100. `risk.maxSameDevSol` defaults to 0. Above zero, open positions that share a dev wallet cannot exceed that much entry cost. `risk.trailTightenAfterPct` defaults to 0. Above zero, a trail that has already gained that much gives back `trailTightGivebackPct` instead of the wider trail.

`filters.trustedLockerOwners` starts empty. Add a locker only after you have verified that owner yourself.

## Stop the process

```bash
npm run pause          # no new buys; stops still run
npm run resume
npm run kill           # sticky. Behavior follows risk.onKill.
npm run reset-kill -- --i-mean-it
```

`risk.onKill` defaults to `freeze`: no buys and no stops, and the process will not start while the kill file exists. Positions stay open. `stops` blocks new buys and keeps running stops, including across a restart. `flatten` blocks new buys and sends a full sell for each position that has a price. A missing price is not treated as a sell. Clear the file with `npm run reset-kill -- --i-mean-it`.

Ctrl-C stops this process only. It does not write `runtime/KILL`.

If a price for an open position is missing three ticks in a row, entries are paused. Stops are skipped for that mint until a price exists, because a missing price is not treated as a crash.

## AI scoring

Off unless `ai.enabled` is true and `XAI_API_KEY` is set. The quantitative score stays the base. The model may move it by at most `ai.maxAdjustment` points, and never by more than 15. The result is cached per mint (`ai.cacheMs`, default 10 minutes). A timeout or a bad payload leaves the base score. The model cannot approve, size, or waive a hard kill, because it runs only after the filter has passed and it has no approval field.

```bash
# config/paper.ai.example.json turns the scorer and the narrator on
XAI_API_KEY=... npm run paper:ai
```

The narrator stays optional and non-binding. Its prompt includes the score factors, filter notes or kill reasons, the risk size, the profile, the honeypot result, any dev-sold percent, and the model adjustment with its reason. That reason is also stored on the analyst line. Commentary that says "approved" is stored and ignored.

`filters.minUniqueBuyers` defaults to 0 (off). When it is above 0, a missing unique-buyer count is a kill. `filters.socialSignals` is `off`, `observe`, or `score`. Observe records a link and does not score or kill on it. Score can nudge the analyst by at most 6 points and cannot kill or approve. `risk.smartMoneyFile` is an optional list of addresses, one per line, merged with `risk.smartMoneyWallets`. Bundle percent still drags the analyst score by at most 6 points. The clusters that can raise that percent are described above.

## Health and alerts

Every `alerts.everyNTicks` (default 10) the process logs a health line and appends one to the journal: source errors, per-source timings, circuit-breaker state, the last RPC error with the URL reduced to its origin, open positions, and pending transactions. A source that fails three times is skipped for two minutes. If it is still open after `alerts.sourceDegradedMs` (default 2 minutes), the alert says how long it has been down. `GET /api/health` returns the same picture from the journal. The dashboard lists failing sources, how long a source has been failing, the top kill rules, and unsigned or unconfirmed transactions. `GET /api/journal` downloads the journal for offline analysis. The header shows the active profile: conservative, balanced, or early.

`ALERT_WEBHOOK_URL` receives a JSON body with `content` and `text` on fills, a daily-loss block, the kill switch, and source or RPC failures on the health interval. A webhook failure does not stop the desk. Per-mint filter kills are not sent one by one.

## Optional commentary

Set `narrator.enabled` to true and `XAI_API_KEY` in `.env`. Comments go to `https://api.x.ai/v1` using the `grok-4.7` model. The call happens after risk and after execution. If the model says to buy more, the text is stored and ignored. Leave the narrator off and the desk still trades on the quantitative rules.

## Live mode

Do this only with a separate wallet funded with an amount you can lose. The defaults build an unsigned Jupiter transaction and do not broadcast it.

All of the following are required. Setting the environment variables does not upgrade a paper config.

1. `config.mode` is `live` (see `config/live.example.json`).
2. `execution.confirmPhrase` is `I_UNDERSTAND_I_CAN_LOSE_EVERYTHING`.
3. `LIVE_TRADING=true`
4. `CONFIRM_LIVE=I_UNDERSTAND_I_CAN_LOSE_EVERYTHING`
5. The fixture source is off.

```bash
# still prepare-only: writes runtime/outbox/<decisionId>.json and does not broadcast
npm run live
```

`signingMode` of `prepare-only` stores the quote and, when `execution.publicKey` is set, an unsigned swap. That mint is marked pending so the next tick does not stack another unsigned buy. After you sign elsewhere, or after you throw the transaction away:

```bash
npx tsx src/cli.ts clear-pending --mint <MINT> --config config/live.example.json --i-mean-it
```

To broadcast, set `execution.signingMode` to `session-key` and provide `SOLANA_SIGNER_SECRET` in the environment (base58 or a JSON byte array). The key is never written into the repo or the logs. The process checks the kill switch again immediately before `sendRawTransaction`, then polls `getSignatureStatuses` until the signature is confirmed, the cluster rejects it, or `confirmTimeoutMs` elapses. The book changes only after confirmation. A timeout leaves the mint in `pendingConfirmations` and the next tick tries again. After `execution.pendingGiveUpMs` (default 10 minutes, zero waits forever) a signature that is still pending is dropped and journaled as failed. The book is not changed. Set `execution.bookWalletDelta` to true to book a confirmed buy from the wallet balance when that read returns a number. If the read fails, the book keeps the Jupiter quote. Drop a stuck signature by hand with:

```bash
npx tsx src/cli.ts clear-confirmation --signature <SIGNATURE> --config config/live.example.json --i-mean-it
```

Priority fees on the Jupiter swap default to `medium` for entries and `high` for exits, capped by `maxPriorityFeeLamports`. Paper exits use a higher priority-fee model than entries, and paper impact includes a 10 bps floor.

If the process dies after journaling a live intent and before an execution line, the next start refuses to trade until you reconcile and clear that gap.

`SOLANA_RPC_URL` overrides the RPC in the config file. The public mainnet endpoint will rate-limit this; use your own.

## Tests

```bash
npm test
npm run typecheck
```

The tests cover hard kills, the live-mode gate, paper slippage, the rule that a killed mint never reaches the executor, forged approvals, the Pump.fun and Jupiter parsers, price refresh for a held mint, AI adjustment bounds, and mocked live confirmation.
