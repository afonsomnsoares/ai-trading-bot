# Operations

This desk journals every decision before it can change the book. A line in the journal is one JSON object with `at`, `runId`, `type`, and `payload`. Paper is the default. Live stays off until the checks in the README are set, and live limited stays off inside that.

## How to read the journal

Read the newest lines first. The type tells you which stage wrote the line.

| Type | What it means |
| --- | --- |
| `filter` | `decision: kill` is final. A later agent cannot clear it. `pass` only means the hard rules did not fire. |
| `analyst` | A score from 0 to 100. It cannot approve a buy or set a size. |
| `challenger` | `clear`, `reduce`, or `kill`. The score is never higher than the analyst score. There is no `approved` field. |
| `debate` | The note that explains a challenger cut. It does not override a filter kill. |
| `risk` | The only approval. `approved: true` carries the size and the stop. `approved: false` is a refusal. |
| `execution` | `filled`, `rejected`, `prepared`, `confirming`, or `failed`. A paper fill has no signature. |
| `exit-plan` | A tighter trail or a partial take-profit. Risk still decides. The planner is off unless `risk.exitPlanner` is true. |
| `bundle-watch` | The cluster score is up and still under the kill. It is a warning, not a trade. |
| `narrative`, `theme` | A theme showing up on several symbols, or a rotation. Neither is a buy. |
| `shadow` | The paper fill next to the approved order. Nothing was broadcast. |
| `health` | Source errors. The desk marks a source degraded when those errors keep arriving. |

A cluster reason that includes `cluster score` is a confidence figure. It is not proof that the wallets share an owner. Unknown mint authority, freeze authority, or LP status is still a kill.

`filters.profile` of `research` uses the conservative gates, writes the risk line, and then writes an execution line whose reason says the profile observes only. The cash balance does not move.

## When to intervene

Pause from the desk or `npm run pause` when you want new buys stopped and stops left running. Resume is a separate step.

Reset a kill only after you have read the reason on the banner and in the journal. A reset leaves the desk paused.

Do not raise the daily loss limit to keep buying on the same day. The risk line that mentions `daily PnL` means new entries are already blocked. Protective sells still run.

When Health says a source is failing, leave the bot on the sources that still answer. Do not treat a missing authority check as a pass. Unknown remains a kill.

On a live fill, compare `balanceDeviationPct` with the wallet. At or above `execution.balanceDeviationAlertPct` (default 25) the tick note says `balance deviation` and the webhook text includes it. Look at the wallet before the next live buy. The booked reason string stays the one the confirmation path already used.

A signature that stays in `pendingConfirmations` past `execution.pendingGiveUpMs` (default 10 minutes) is journaled as failed and is not booked. Clear it by hand only when you already know what the signature did.

`filters.bundleStrict` kills when the cluster score is missing or at or above `bundleStrictScore`, even if the raw bundle percent is under the cap. Leave it off unless you want that extra kill. A score under the line with `alerts.bundleWatch` on is only a `bundle-watch` line.

## Live limited, then back to prepare-only

Live limited applies only when `mode` is `live` and `execution.liveLimited.enabled` is true. The live confirmations in the README are still required. While it is on, a buy is capped at `maxTradeSol` (default 0.05 SOL), the daily loss limit is the tighter of the normal limit and `dailyLossLimitSol` (default 0.15 SOL), and new live buys stop after `maxTradesPerDay` (default 3). Confirmed buys and buys still waiting to confirm both count.

Turn it on in `config/live.example.json` by setting `enabled` to true. Keep `signingMode` at `prepare-only` until you mean to broadcast. Broadcasting still needs `session-key` and `SOLANA_SIGNER_SECRET`.

To go back to prepare-only, set `signingMode` to `prepare-only` and unset `SOLANA_SIGNER_SECRET`. Set `liveLimited.enabled` to false when you also want the normal size and daily-loss numbers. The next start should journal prepared transactions again, not signatures.

## Replay and the track record

Open the desk with `?replay=1`. The live event stream stays off. The slider asks `/api/replay?at=` and rebuilds positions from fills up to that time. That book is an approximation of the journal, not a restored portfolio file.

`npm run track-record` writes `data/track-record.json` and `data/track-record.csv`. Only execution lines with a signature are included, so paper fills stay out. The same export is `GET /api/track-record` and `GET /api/track-record?format=csv`.

## What a wider bundle read costs

`filters.bundleSampleSize` defaults to 24 and cannot exceed 40. `bundleParseSize` defaults to 16 and cannot exceed 24. `bundleFundingLookups` defaults to 0 and cannot exceed 8. The read is one signature list, one parsed batch when parse is above zero, and two calls per funding lookup. The worst case is 18 RPC calls. A cached cluster can replace a new read only when its score is higher. Unknown authority and LP answers use `network.unknownCacheMs` (default 30 seconds). Known answers keep the longer cache.
