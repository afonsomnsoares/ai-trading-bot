# Operations

This desk journals every decision before it can change the book. A line in the journal is one JSON object with `at`, `runId`, `type`, and `payload`. Paper is the default. Live stays off until the procedure below is set, and live limited stays off inside that. No LLM can approve a buy, raise a size, or waive a filter kill. Risk is the only stage that approves a size and a stop. The challenger can only clear, reduce, or kill. There is no Geyser client.

The threshold numbers are the code defaults. What each one means, and the fact that a 48–72 hour live paper run has not been done, is in `docs/tuning.md`.

## How to read the journal

Read the newest lines first. The type tells you which stage wrote the line.

| Type | What it means |
| --- | --- |
| `filter` | `decision: kill` is final. A later agent cannot clear it. `pass` only means the hard rules did not fire. |
| `analyst` | A score from 0 to 100. It cannot approve a buy or set a size. |
| `challenger` | `clear`, `reduce`, or `kill`. The score is never higher than the analyst score. There is no `approved` field. |
| `debate` | The note that explains a challenger cut. It cannot clear a hard kill and it cannot approve a buy. |
| `risk` | The only approval. `approved: true` carries the size and the stop. `approved: false` is a refusal. |
| `execution` | `filled`, `rejected`, `prepared`, `confirming`, or `failed`. A paper fill has no signature. |
| `exit-plan` | A tighter trail or a partial take-profit. Risk still decides. The planner is off unless `risk.exitPlanner` is true. |
| `bundle-watch` | The cluster score is up and still under the kill. It is a warning, not a trade. |
| `cluster` | Why that score was given: wallet count, the link (`fee payer`, `funding`, `transfer`, `timing`, or `none`), the sample, and the reason. It is written when a score exists, including when a later filter kill still stands. It is not proof of common ownership. |
| `social` | Why the posts were called shill, organic, mixed, or thin, after at least 3 posts. The breakdown has the post count, the new-account share, duplicate text, and the average account age. Fewer than 3 posts does not write this line. It does not approve a buy and it does not kill. |
| `narrative`, `theme` | A theme showing up on several symbols, or a rotation. Neither is a buy. |
| `shadow` | The paper fill next to the approved order. Nothing was broadcast. |
| `health` | Source errors. The desk marks a source degraded when those errors keep arriving. |

A cluster reason that includes `cluster score` is a confidence figure. It is not proof that the wallets share an owner. Unknown mint authority, freeze authority, or LP status is still a kill.

`filters.profile` of `research` uses the conservative gates, writes the risk line, and then writes an execution line whose reason says the profile observes only. The cash balance does not move. That profile does not paper-fill. Shadow mode, below, still paper-fills.

## How to read the debate

The desk card **Agent debate** shows the latest journal lines whose type is `debate`, `challenger`, `exit-plan`, `theme`, `narrative`, or `shadow`. The card keeps the last eight. The journal keeps every line. Read the newest first, on the desk or in the file.

| Type | What you are looking at |
| --- | --- |
| `debate` | The note for a challenger cut or a challenger kill. It cannot clear a hard kill and it cannot approve a buy. A `clear` does not write this line. |
| `challenger` | `clear`, `reduce`, or `kill`. The score is never higher than the analyst score. There is no `approved` field. |
| `exit-plan` | A tighter trail or a partial take-profit. Risk still decides. The planner is off unless `risk.exitPlanner` is true. |
| `theme` | A theme on several symbols, or a rotation. Not a buy. |
| `narrative` | The social reading for one mint. Not a buy. |
| `shadow` | The paper fill next to the approved order. Nothing was broadcast. |

## When to intervene

Pause from the desk or `npm run pause` when you want new buys stopped and stops left running. Resume is a separate step.

Intervene before the next buy when any of these is true:

- The kill banner is up. Read the reason on the banner and in the journal before a reset. A reset leaves the desk paused.
- A risk line mentions `daily PnL`. New entries are already blocked. Do not raise the daily loss limit to keep buying on the same day. Protective sells still run.
- A live fill has `balanceDeviationPct` at or above `execution.balanceDeviationAlertPct` (default 25). The tick note says `balance deviation` and the webhook text includes it. Compare it with the wallet before the next live buy. The booked reason string stays the one the confirmation path already used.
- Health marks a source degraded, or a health line keeps reporting source errors. Leave the bot on the sources that still answer. Do not treat a missing authority check as a pass. Unknown remains a kill.
- A signature stays in `pendingConfirmations` past `execution.pendingGiveUpMs` (default 10 minutes). It is journaled as failed and is not booked. Clear it by hand only when you already know what the signature did.

`filters.bundleStrict` kills when the cluster score is missing or at or above `bundleStrictScore`, even if the raw bundle percent is under the cap. Leave it off unless you want that extra kill. A score under the line with `alerts.bundleWatch` on is only a `bundle-watch` line.

## Turn live limited on

Live limited applies only when `mode` is `live` and `execution.liveLimited.enabled` is true. Environment variables do not promote a paper config to live. Do this in the live config. `config/live.example.json` is the example, and it ships with live limited off.

1. Set `mode` to `live`.
2. Set `execution.liveLimited.enabled` to true.
3. Set `execution.liveLimited.maxTradeSol` to `0.05`.
4. Set `execution.liveLimited.dailyLossLimitSol` to `0.15`.
5. Set `execution.liveLimited.maxTradesPerDay` to `3`.
6. Keep the existing live confirmations, all of them:
   - `execution.confirmPhrase` is `I_UNDERSTAND_I_CAN_LOSE_EVERYTHING`.
   - `LIVE_TRADING=true`.
   - `CONFIRM_LIVE=I_UNDERSTAND_I_CAN_LOSE_EVERYTHING`.
   - `sources.fixture` is false. Live refuses to boot if the fixture source is on.
7. Leave `execution.signingMode` at `prepare-only` until you mean to broadcast.

While the flag is on, a buy is capped at 0.05 SOL, the daily loss limit is the tighter of `risk.dailyLossLimitSol` and 0.15 SOL, and new live buys stop after 3. Confirmed buys and buys still waiting to confirm both count.

Prepare-only writes the unsigned transaction and does not broadcast. Broadcasting still needs `execution.signingMode` set to `session-key` and `SOLANA_SIGNER_SECRET` in the environment (base58 or a JSON byte array). The key is never written into the repo or the logs.

## Return to prepare-only

1. Set `execution.signingMode` to `prepare-only`.
2. Unset `SOLANA_SIGNER_SECRET`.
3. Set `execution.liveLimited.enabled` to false. That restores the normal size and daily-loss numbers.

The next start should journal prepared transactions again, not signatures.

## Shadow mode

Set `execution.shadow` to true on a paper config. The paper fill is journaled as type `shadow` next to the approved order: `paperSol` and `paperPriceUsd` beside `approvedSizeSol` and `referencePriceUsd`. The note says nothing was broadcast. The line is written only when the process is not in live mode and the paper fill exists.

A 24 hour shadow session has not been run yet.

## Reconciliation limits

A confirmed buy books the whole wallet token balance of that mint, not a delta from zero. A mint the wallet already held is booked in full. The quoted SOL cost is kept. A balance of zero does not open a position. A balance below the quote is a partial fill.

A sell starts from the Jupiter quote and scales only when the token debit is partial. If the token balance does not drop, the sell is not booked. A failed or missing balance read keeps the Jupiter quote.

## Review a journal

`npm run journal-review` counts a journal and prints the counts. It does not change a threshold, write the book, or approve a buy. `--journal <file>` picks the file. Without that flag, the command uses the `journal` path from `--config`, which defaults to `config/paper.example.json` (`data/journal.jsonl`). A missing file is reported and the counts stay at zero.

The report counts `cluster` lines (min, max, average, and a 10-point histogram when `payload.score` is a number), `bundle-watch` lines, filter kills whose rule is `bundle_cluster`, social labels, and challenger `clear` / `reduce` / `kill`. Among reduce and kill, a numeric `analystScore` of at least 70 is counted as a cut the analyst would still have passed. A missing or non-numeric analyst score stays unknown. Compare the counts with `docs/tuning.md`. Those defaults are not tuned until a real journal of at least 48 hours has been reviewed.

## Replay and the track record

Open the desk with `?replay=1`. The live event stream stays off. The slider asks `/api/replay?at=` and rebuilds positions from fills up to that time. That book is an approximation of the journal, not a restored portfolio file.

`npm run track-record` writes `data/track-record.json` and `data/track-record.csv`. Only execution lines with a signature are included, so paper fills stay out. The same export is `GET /api/track-record` and `GET /api/track-record?format=csv`.

## What a wider bundle read costs

`filters.bundleSampleSize` defaults to 24 and cannot exceed 40. `bundleParseSize` defaults to 16 and cannot exceed 24. `bundleFundingLookups` defaults to 0 and cannot exceed 8. The read is one signature list, one parsed batch when parse is above zero, and two calls per funding lookup. The worst case is 18 RPC calls. `filters.clusterRpcBudget` defaults to 0, which means no cap. A positive budget counts only mints this process actually clustered, and a restart clears that count. Past the cap, the slot sample still runs, the cluster score stays unset, and the skip is not a kill unless `bundleStrict` is on. A cached cluster can replace a new read only when its score is higher. Unknown authority and LP answers use `network.unknownCacheMs` (default 30 seconds). Known answers keep the longer cache.
