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
dashboard/              Paper Desk page (dashboard/index.html)
dashboard/archive/      old React desk, not served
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

A real paper session needs a private Solana RPC (Helius, QuickNode, Triton, or another endpoint you control). The public mainnet URL rate-limits `getAccountInfo` and `getTokenLargestAccounts`. Those fields then stay unknown, and the filter kills the mint. Set `SOLANA_RPC_URL`. Optional backups go in `SOLANA_RPC_FALLBACK_URLS` as a comma-separated list. There is no Geyser client, and one is not planned. The filters already fail closed when an account read is missing, and a premium `SOLANA_RPC_URL` is the supported way to read the chain faster. A Geyser stream would not approve a buy or replace those checks. Mint authorities are cached for 10 minutes and LP owners for 5 minutes. Reads retry with backoff across the URL list. A broadcast is not retried after a timeout, because the first send may already have landed.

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

The page is `dashboard/index.html`. Until the status process answers, it stays empty and offline. It does not invent positions or a rising equity curve. `?sample=1` is the only way to see the built-in sample.

```bash
npm run status
npm run paper
npm run dev --prefix dashboard
```

Open http://127.0.0.1:5173. Sample data is http://127.0.0.1:5173/?sample=1. The status process only listens on `127.0.0.1:8787`. Vite proxies `/api` to it. The page loads `GET /api/desk` and then `GET /api/events`. Pause, Resume, and Kill post to `/api/control`. The first Kill click arms Confirm kill for 4 seconds. Reset kill deletes `runtime/KILL` and leaves the desk paused. `npm run reset-kill -- --i-mean-it` only deletes the kill file.

The live page shows day-start equity as the dashed line, `openedAt` in the Open column, and `lastMarkPriceUsd` as the current price. A missing mark stays "No price". Kill bars are the last 24 hours. A source that has been down for `alerts.sourceDegradedMs` shows as Degraded, with its last timing in milliseconds. While kill is active the banner names `freeze`, `stops`, or `flatten`.

Paper mode is the default and is labeled in the header. If the config is `live`, the page shows a red warning that orders use real funds.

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

Paper fills worsen the spot price by `notional / liquidity`, plus the square of that ratio. A pool under $1,000 also pays an extra 150 bps. The result is still capped at 50%. Entries that would exceed the slippage cap do not fill. Stops still fill, and the journal says when impact was past the cap.

Bundle percent defaults to the largest holder's share of supply. That over-rejects whales. A cluster of distinct fee payers can only raise that figure. The window is one slot, the next slot, or five adjacent slots, and only inside the first 60 minutes. Six or more wallets and at least 40 percent of the sample are required to raise it. The share is of at most 12 recent signatures, not of supply. Wallets that did not trade in that sample are invisible, and a bundle spread wider than five slots is invisible. Coins older than 60 minutes are not re-clustered. `require-source-field` fills a missing source field from the same sample when at least four points exist. A smaller sample stays unknown and is a kill. The cluster is not proof that those wallets share an owner.

`filters.honeypot` is off on `conservative` unless set to `require`. `balanced` and `early` always probe, even when the flag says off. The probe quotes 0.01 SOL of WSOL into the mint and then quotes selling those tokens back. Nothing is signed or broadcast, and it is not an RPC call. The two Jupiter quotes run only after the other hard rules pass, so a mint that is already dead does not pay for them. A missing quote or a return below half the probe is a kill.

A known drop in the dev wallet's balance penalizes the analyst score by at most 8 points. That is not a kill. Set `filters.devSoldKillPct` above zero if a drop of that size should kill, and remember that an unknown figure then kills too. The first balance is cached in `data/dev-balances.json` for 60 seconds so the desk does not reread it every tick. `risk.devSellDropPct` is separate: it can close an open position when the balance falls after entry.

`risk.scoreSizing` defaults to off in the schema. `config/paper.example.json` sets `linear`, which sizes from the minimum up to the profile cap as the score rises from `analyst.minScore` to 100. The hard caps still apply. `risk.maxSameDevSol` defaults to 0. Above zero, open positions that share a dev wallet cannot exceed that much entry cost. `risk.maxSolByTag` defaults to an empty map. A key such as `"pumpfun": 0.3` caps open entry cost for that discovery source. Zero on a key blocks new buys of that source. `risk.trailTightenAfterPct` defaults to 0. Above zero, a trail that has already gained that much gives back `trailTightGivebackPct` instead of the wider trail.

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

`filters.minUniqueBuyers` defaults to 0 (off). When it is above 0, a missing unique-buyer count is a kill. `filters.socialSignals` is `off`, `observe`, or `score`. On `conservative`, off means off. On `balanced`, off means observe. On `early`, off means score. An explicit `observe` or `score` always wins. Observe records a link and does not score or kill on it. Score can nudge the analyst by at most 6 points and cannot kill or approve. `risk.smartMoneyFile` is an optional list of addresses, one per line, merged with `risk.smartMoneyWallets`. Bundle percent still drags the analyst score by at most 6 points.

Profiles, copied from `config/paper.example.json`:

| Profile | File | Curve | Honeypot | Social | Size |
| --- | --- | --- | --- | --- | --- |
| conservative | `config/paper.example.json` | killed until LP is proven | off unless `require` | off | full cap, linear score sizing |
| balanced | `config/paper.balanced.example.json` | open once progress is at least 70% | always on | observe | 0.65 of the cap |
| early | `config/paper.early.example.json` | open while the curve is in progress | always on | score | 0.4 of the cap, tighter bundle cap |

Mint authority and freeze authority still kill in every profile. A known unlocked LP still kills. PumpPortal (`sources.pumpStream`) is on in these paper examples. Dev-sold tracking records a drop and penalizes the score. It kills only when `filters.devSoldKillPct` is above zero.

## Health and alerts

Every `alerts.everyNTicks` (default 10) the process logs a health line and appends one to the journal: source errors, per-source timings, circuit-breaker state, the last RPC error with the URL reduced to its origin, open positions, and pending transactions. A source that fails three times is skipped for two minutes. If it is still open after `alerts.sourceDegradedMs` (default 2 minutes), the alert says how long it has been down. `GET /api/health` returns the same picture from the journal. The dashboard lists each source with its last latency, marks one Degraded after it has been down for several minutes, shows the top kill rules from the last 24 hours, and lists unsigned or unconfirmed transactions. `GET /api/journal` downloads the journal for offline analysis. The header shows the active profile: conservative, balanced, or early.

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

To broadcast, set `execution.signingMode` to `session-key` and provide `SOLANA_SIGNER_SECRET` in the environment (base58 or a JSON byte array). The key is never written into the repo or the logs. The process checks the kill switch again immediately before `sendRawTransaction`, then polls `getSignatureStatuses` until the signature is confirmed, the cluster rejects it, or `confirmTimeoutMs` elapses. The book changes only after confirmation. A timeout leaves the mint in `pendingConfirmations` and the next tick tries again. After `execution.pendingGiveUpMs` (default 10 minutes, zero waits forever) a signature that is still pending is dropped and journaled as failed. The book is not changed. `execution.bookWalletDelta` defaults to true. A confirmed buy stores the wallet token balance and keeps the quoted SOL cost, because this read does not see lamports leave. A balance below the quote is journaled as a partial fill. A balance of zero does not open a position. A confirmed sell stores the tokens that actually left. If only some left, SOL proceeds are scaled from the Jupiter quote and the position stays open for the rest. If the balance does not drop, the sell is not booked. A failed or missing read keeps the Jupiter quote. The balance is the whole wallet, so a mint the wallet already held is booked in full. Drop a stuck signature by hand with:

```bash
npx tsx src/cli.ts clear-confirmation --signature <SIGNATURE> --config config/live.example.json --i-mean-it
```

Priority fees on the Jupiter swap default to `medium` for entries and `high` for exits, capped by `maxPriorityFeeLamports`. Paper exits use a higher priority-fee model than entries, and paper impact includes a 10 bps floor.

If the process dies after journaling a live intent and before an execution line, the next start refuses to trade until you reconcile and clear that gap.

`SOLANA_RPC_URL` overrides the RPC in the config file. The public mainnet endpoint will rate-limit this; use your own.

Before `signingMode` is `session-key`:

- The RPC is a private endpoint you control, not public mainnet.
- `filters.honeypot` is `require`, or the profile is `balanced` or `early`, and a paper tick has already shown a clean round trip and a trap staying killed.
- `execution.bookWalletDelta` is true, and a mocked confirmation where the wallet balance differs from the Jupiter quote has been checked.
- `risk.onKill` is the mode you want. `flatten` does not sell a position that has no price.
- The wallet holds only an amount you can lose. The bot books the whole token balance of a mint, not a delta from zero.
- `npm test` and `npm run typecheck` pass on this checkout.

### Live limited

`execution.liveLimited.enabled` defaults to false. It applies only when `mode` is `live` and that flag is true. Every live confirmation above still has to be set. The block then caps a buy at `maxTradeSol` (default 0.05 SOL), uses the tighter of `risk.dailyLossLimitSol` and `dailyLossLimitSol` (default 0.15 SOL), and stops new live buys after `maxTradesPerDay` (default 3), counting confirmed buys and buys still waiting for confirmation.

A confirmed buy records `balanceDeviationPct` when the wallet token balance differs from the Jupiter quote. A gap at or above `execution.balanceDeviationAlertPct` (default 25) is included in the alert webhook text. It does not change the booked reason string.

`execution.shadow` journals the paper fill next to the approved order. It does not call Jupiter and it does not broadcast.

To leave live limited and go back to prepare-only, set `execution.signingMode` to `prepare-only` and unset `SOLANA_SIGNER_SECRET`. Set `liveLimited.enabled` to false when you also want the normal size and daily-loss numbers.

### Research profile

`filters.profile` of `research` keeps the conservative hard gates, writes the risk decision, and journals an execution rejection. It does not paper-fill.

How to read a journal line, and when to intervene, is in `docs/operations.md`. Replay of one tick is `?replay=1` on the desk. `npm run track-record` writes `data/track-record.json` and `data/track-record.csv` from live fills that carry a signature.

## What is still an approximation

Solid: mint authority, freeze authority, and a known LP burn or lock. Unknown on those is a kill. The honeypot result is two Jupiter quotes, not a signed swap. A confirmed live token amount is the wallet balance when that read returns a number.

Approximate: bundle percent. The default is still the largest holder, raised only by a short sample of fee payers. A configured sample can read more signatures, up to 40, and a cluster score can flag wallets that do not share a fee payer. That score is a confidence figure. It is not a share of supply and it is not proof of common ownership. `filters.bundleStrict` is off unless you turn it on. Live SOL proceeds on a sell still start from the Jupiter quote, then scale when the token debit is partial. Paper impact is a model, including the extra charge on a pool under $1,000.

## Tests

```bash
npm test
npm run typecheck
```

The tests cover hard kills, the live-mode gate, paper slippage, the rule that a killed mint never reaches the executor, forged approvals, the Pump.fun and Jupiter parsers, price refresh for a held mint, AI adjustment bounds, and mocked live confirmation.
