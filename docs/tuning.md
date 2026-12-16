# Tuning

These numbers are the code defaults. They have not been tuned on a reviewed journal. A 48–72 hour live paper run has not been done. There is no observed false-positive rate to quote. Leave the numbers as they are until a real journal of at least 48 hours has been reviewed, with 20–30 cluster cases and 20–30 social cases.

Paper is the default. Live and live limited stay off unless the operator turns them on. `filters.bundleStrict` defaults to false. `filters.profile` of `research` journals and does not paper-fill. No LLM can approve a buy, raise a size, or waive a filter kill. Risk is the only stage that approves a size and a stop. The challenger can only clear, reduce, or kill.

`npm run journal-review` is the count of clusters, shill against organic, and challenger cuts. The procedure for a live-limited session, shadow mode, and reading the debate is in `docs/operations.md`.

## Cluster

A cluster score is a confidence figure. It is not proof that the wallets share an owner, and it is not a share of supply.

- Suspicious means the linked group has 8–20 wallets and the score is at or above 60. Both have to be true.
- A shared fee payer alone is capped at 45. Alone means the fee payer covers the group, fewer than 4 wallets share a funder, and fewer than 3 transfers sit inside the group. A score capped at 45 cannot be suspicious, because suspicious needs 60.
- `filters.bundleStrict` defaults to false. `filters.bundleStrictScore` defaults to 70. With strict on, a missing cluster score, or a score at or above 70, is a kill even when the raw bundle percent is under the cap. Leave strict off unless you want that extra kill.
- `filters.bundleSampleSize` defaults to 24 and cannot exceed 40. `filters.bundleParseSize` defaults to 16 and cannot exceed 24. `filters.bundleFundingLookups` defaults to 0 and cannot exceed 8. Funding lookups at 0 leave a shared funder unknown.
- The read is one signature list, one parsed batch when parse is above zero, and two calls per funding lookup. The worst case is 18 RPC calls.
- `filters.clusterRpcBudget` defaults to 0, which is unlimited. A number above 0 is a process cap. The enricher counts that cost only for a mint it actually clusters, and a restart clears the counter. Once the next mint would pass the cap, funding lookups and the cluster read are skipped, `clusterScore` stays unset, and that skip is not itself a kill. The slot sample for bundle percent still runs. `bundleStrict` still kills on an unknown score, so do not turn strict on with a tight budget unless that kill is intended.

## Social

Advanced reading runs only when there are at least 3 posts. Fewer than 3 posts stays on the 10/40 scorer: a note that matches paid, KOL, ad, or sponsored language scores 10, and any other real note scores 40. That number can nudge the analyst. It does not approve a buy and it does not clear a kill. An empty note adds nothing.

A new account means account age under 14 days. The new-account share is, among posts with a known account age, the fraction under 14 days. If no age is known, the share is unknown.

Shill is either of these:

- New-account share at or above 70%, and duplicated text.
- At least 8 posts of the same text, with weak engagement.

Weak engagement on that second rule means the average of (likes + reposts) / followers is under 0.05, or that ratio is unknown.

Duplicated text means at least one text appears 3 or more times, and the most common text appears at least `min(8, post count)` times. When that is true and neither shill bullet above fires, the label is still `shill` and the score is 28. A full shill bullet scores 12.

Organic requires all of these:

- New-account share under 30%.
- Varied text, so the duplicated-text case above is not met.
- Engagement not weak: the ratio is unknown, or it is at least 0.05.
- At least 4 posts.

This reading does not approve a buy and does not kill by itself.

## Challenger

The challenger runs only on a mint the hard filters already passed. A filter kill returns before this stage, so the challenger cannot clear it.

A challenger kill requires all three:

- Thin liquidity: liquidity is known and below `filters.minLiquidityUsd` times 1.15.
- Top 10 within 5 points of the cap: `top10HolderPct` is known and at or above `filters.maxTop10HolderPct` minus 5.
- Weak narrative: the label is `shill`, or `socialScore` is known and below 25.

The paper example sets `minLiquidityUsd` to 15000 and `maxTop10HolderPct` to 30. Those two config fields have no schema default of their own. The 1.15 and the 5 points are the rules. Do not change them from a guess.

If that kill does not fire:

- A cluster score at or above 55 cuts 12 points.
- Shill alone cuts 15 points. Shill alone means the cluster cut did not fire. The two cuts do not add.

A cut writes `reduce`. No extra reason writes `clear`, and the score stays the analyst score. The score is never raised. None of these actions approve a size or a stop.
