# Schema: `data/hyperliquid-positions.json` (production)

**Status:** lane 1, 30 Nov 2026. Producer:
`scripts/hyperliquid-sampler.mjs` (same run that writes
`data/hyperliquid-leverage.json` — one discovery + one
clearinghouseState pass feeds both files, so the positions file costs no
extra wallet fetches). Consumer: the heatmap engine lane
(`src/engines/liquidationHeatmap.js`, lane 2) — this contract is BINDING.

**Purpose:** give the engine REAL per-position liquidation prices
(`liquidationPx` + `entryPx` + leverage + margin, per coin per side) and a
24-hour band history, so liquidation clusters are placed from measured
positions instead of from the leverage-mix estimate. The leverage file
(`hyperliquid-leverage-schema.md`) keeps the aggregated histograms; this
file keeps the raw points behind them (top 12 coins only).

## 1. Top-level fields

```json
{
  "schemaVersion": 1,
  "generatedAt": "2026-11-30T14:42:16.065Z",  // UTC ISO-8601, same run as the leverage file
  "source": "hyperliquid-api",
  "method": "leaderboard-stratified",          // or "recentTrades-discovery" (fallback),
                                                // or "leaderboard-census" (9-shard census, §8)
  "sample": { ... },                            // §2, same shape as leverage schema §2
  "markPrices": { "BTC": 59201.5, "ETH": 1642.65 },  // §3
  "positions": { ... },                         // §4, the real positions
  "history": [ ... ],                           // §5, BTC 24 h band history
  "stopLoss": { ... },                          // §6, fresh bounded probe
  "coverage": { ... }                           // §7, same as leverage schema §7
}
```

Rules:

- **No wallet addresses, no per-wallet data** — positions are pooled per
  coin/side with no wallet linkage. (Verified: `0x[0-9a-f]{40}` matches 0
  in the local fixture.)
- Numbers are JSON numbers. `notionalUsd` rounded to 2 decimals.
- `liqPx` / `entryPx` rounded to **6 significant digits** (trims the API's
  10+ decimal tail, e.g. `"39688.2829595192"` → `39688.3`, while keeping
  full relative precision for low-price coins — a fixed 2dp rounding
  would destroy a `$0.04567` liquidation price).
- File target **< 300 KB**. Measured 30 Nov 2026 (local cap-400 run):
  9.5 KB at 81 positions + 2 history entries; extrapolated to cap 5000
  with a full 144-entry history ≈ **128 KB** (§4 sizing). The file is
  written **compact** (no pretty-printing) — pretty-printing would
  roughly double it.
- Atomic write (temp + rename), same as the leverage file. A failed run
  exits non-zero WITHOUT touching either previous good file.

## 2. `sample` — same shape as leverage schema §2, plus three fields

Identical to the leverage file's `sample` (same run, same values, same
`strata`, `rateLimitEvents`, `errors`, `elapsedSecs`,
`fetchSecondsPer100Wallets`), with two differences:

1. `rateLimitEvents` / `errors` here ALSO include the stop-loss probe's
   counters (the leverage file's keep their old meaning —
   clearinghouseState pass only — so its output stays unchanged).
2. Three extra honesty fields about the positions filter (§4):

```json
"sample": {
  "discoveredAddresses": 42897,
  "sampledWallets": 402,
  "walletsOk": 402,
  "walletsWithPositions": 70,
  "walletsWithPositionsPct": 17.4,
  "positionsTotal": 198,              // ALL positions seen (any coin)
  "positionsWithLiqPx": 115,          // ... of which have a finite liquidationPx + usable entryPx/lev
  "positionsExcludedNoLiqPx": 83,     // ... of which have liquidationPx null (no defined liq price)
  "positionsExcludedOther": 0,        // ... of which lack usable entryPx/lev despite a liqPx
  "totalNotionalUsd": 41848308.32,
  "coins": ["AAVE", "ADA", "..."],    // every coin seen in ANY position
  ...
}
```

## 3. `markPrices` — anchor for the positions

`allMids` fetched once at generation time. One entry per coin present in
`positions`. A coin with positions but no mark is DROPPED from
`positions` (the engine cannot place its `liqPx` without a mark) — this
is near-impossible in practice (`allMids` covers all listed perps).

## 4. `positions` — real positions, top 12 coins by sampled notional

```json
"positions": {
  "BTC": {
    "long": [
      { "liqPx": 39688.3, "entryPx": 59691.0, "notionalUsd": 1504321.55,
        "lev": 40, "margin": "cross" }
    ],
    "short": [ ... ]
  },
  "ETH": { "long": [ ... ], "short": [ ... ] }
}
```

- One entry per REAL position (no bucketing by price range, no sampling
  within a coin). Fields: `liqPx` (exact liquidation price, 6 sig figs),
  `entryPx`, `notionalUsd` = `|szi × entryPx|` (2dp), `lev` =
  `leverage.value` (number), `margin` = `"cross"` | `"isolated"`.
- **Coin selection:** top 12 coins by sampled with-liq notional, always
  including BTC/ETH/SOL if present (same forced-inclusion trim as the
  leverage file). Unlike the leverage file there is NO ≥20 thin-sample
  guard — a real position is a real position, even on a thin coin.
- **Exclusion (honest, counted in `sample` §2):** positions whose
  `liquidationPx` is `null` are NOT in this file — they have no defined
  liquidation price (common for low-leverage cross positions: ~40% of
  positions in the 30 Nov 2026 leaderboard sample, 83/198 in the local
  cap-400 run; 135/339 in a recentTrades probe the same day). A position
  with a `liqPx` but no usable `entryPx`/leverage is also excluded
  (`positionsExcludedOther`). The file therefore describes "positions
  that can liquidate at a defined price", NOT "all open positions" —
  the engine must not treat the absence of a coin/side here as "no
  open interest there".
- **Identical-liqPx merge (size safety valve, NOT range bucketing):**
  entries with IDENTICAL (`liqPx`, `margin`, `lev`) are merged into one:
  `notionalUsd` summed, `entryPx` = notional-weighted mean. Same
  liquidation price + same leverage + same margin = the same risk
  point, so nothing material is lost. Exact duplicates are rare, so
  this saves little in practice; it exists so the file cannot blow up
  on a pathological cycle. No entry is ever bucketed by price range.
- **Sizing (measured, not assumed).** Local cap-400 run, 30 Nov 2026:
  80 emitted positions, positions block 7,103 bytes = **88.8 B/entry**
  compact. Scaling linearly to cap 5000 (×12.44 sampled wallets):
  ~995 entries ≈ 86 KB. History (144 BTC entries, §5) ≈ 38 KB.
  Overhead (sample/markPrices/stopLoss/coverage) ≈ 3 KB.
  **Total at cap 5000 ≈ 128 KB < 300 KB.** Headroom ≈ 2.3×. If a future
  cycle ever threatens the budget, the honest levers in order are:
  (a) merge identical liqPx (already on), (b) drop the lowest-notional
  coins below top 12 (already the rule), (c) shorten history — never
  silently subsample positions within a coin.

## 5. `history` — BTC band history, 144 entries (24 h @ 10 min)

```json
"history": [
  { "t": 1796049736, "markPx": 59201.5,
    "long":  { "-12": 418729.17, "-1": 5707456.8, "-31": 849631.83 },
    "short": { "3": 46760.67, "31": 2963168.36 } }
]
```

- **BTC only, mandatory.** ETH/SOL are optional per the lane contract
  and are OMITTED for size (see §4 sizing — adding them would roughly
  triple history bytes for coins the engine's BTC-first heatmap does
  not need yet; add them later if the budget allows).
- One entry per cycle: `t` = unix seconds, `markPx` = BTC mark at
  generation, `long`/`short` = `{band: notionalUsd}` where
  `band` = integer `floor(distPct)`, `distPct=(liqPx-markPx)/markPx*100`,
  range -30..30; overflow below → key `"-31"`, above → `"31"`.
  `notionalUsd` = Σ positions in that band (2dp). Only non-empty bands
  are emitted. Positions counted here are the same with-liq BTC
  positions as in `positions.BTC` (before the top-12 trim — BTC is
  always in the top 12 in practice).
- **Accumulation:** each run reads the previous file (if present and
  `schemaVersion === 1`), appends this cycle, dedupes by `t`, trims to
  the last **144** entries. A missing/unreadable previous file starts
  history fresh (1 entry) — no failure. A cycle with no BTC positions
  appends nothing (old history is kept). **Missing cycles = absent
  entries — never interpolated or backfilled.**
- Engine use: the history is the trend input (how the liquidation
  wall moved over 24 h); the current `positions` block is the
  point-in-time input. A history shorter than 144 simply means the
  file is young — the engine must not assume 24 h of coverage until
  `history.length === 144`.

## 6. `stopLoss` — FRESH bounded probe (replaces the stale 0/13,343)

Same shape as leverage schema §6, plus `walletsProbed`,
`ordersScanned`, `probedAt`:

```json
"stopLoss": {
  "walletsWithTriggerOrders": 0,
  "triggerOrdersTotal": 0,
  "stopLossOrders": 0,
  "takeProfitOrders": 0,
  "otherTriggerOrders": 0,
  "distanceBucketsPct": { "0-0.5%": 0, "0.5-1%": 0, "1-2%": 0,
                          "2-5%": 0, "5-10%": 0, "10%+": 0 },
  "levels": [ { "coin": "BTC", "triggerPx": 58000.0, "entryPx": 59580.2,
                "distancePct": 2.65 } ],
  "walletsProbed": 70,
  "ordersScanned": 596,
  "probedAt": "2026-11-30T14:42:16.064Z"
}
```

- **Why bounded, not full:** a full `openOrders` fetch over all wallets
  with positions does NOT fit the 10-min cycle at cap 5000 (~1,000
  wallets × ~26 s/100 = ~4.3 min on top of ~5.2 min of
  clearinghouseState). The probe covers a bounded prefix of the
  wallets-with-positions list (default 200, `HL_SL_PROBE_CAP` /
  `--sl-probe-cap`), in sampled order, conc 3 — ~1 min worst case.
  `walletsProbed` + `probedAt` record exactly what was covered, so a
  "0 triggers" verdict is always scoped: "0 in N wallets / M orders
  probed at <time>", never a census claim.
- **Classification** (same as leverage schema §6): trigger =
  `triggerPx != null` or `orderType === "Trigger"`. SL vs TP is
  decided against the wallet's open position on that coin: a
  reduce-only order on the opposite side of the position, with
  `triggerPx` between entry and the liquidation side, is a stop-loss;
  on the profit side, a take-profit. Orders with no matching open
  position, non-reduce-only triggers, or unparseable prices are
  `otherTriggerOrders` and are NOT put in `levels`. `distancePct` =
  `|triggerPx-entryPx|/entryPx*100`; `distanceBucketsPct` counts the
  SL+TP orders only. `levels` capped at 200.
- **The leverage file's `stopLoss` stays zeros by design** — the fresh
  probe lives ONLY here, so the leverage output is unchanged.
- **Measured 30 Nov 2026 (fresh re-probe, lane 1):** two local runs,
  cap 400: run 1 probed 70/70 wallets with positions, 596 orders,
  **0 triggers**; run 2 probed 71/71, 569 orders, **0 triggers**.
  Combined: **141 wallets, 1,165 orders, 0 trigger orders — SL layer
  stays 0.** (Prior reference: 0/13,343 orders, lane 1 prototype.)

## 7. `coverage` — staleness contract (same as leverage schema §7)

```json
"coverage": {
  "minWalletsWithPositions": 100,
  "minPositions": 500,
  "maxAgeSecs": 1800,
  "stale": false
}
```

Same engine rules as the leverage file: missing/stale file → fall back
to the assumed mix / no exact-liquidation overlay; thin sample
(`walletsWithPositions < 100` OR `positionsTotal < 500`) → use the
leverage mix but do not use `positions` clusters. NOTE: at small test
caps the sampler still writes the file (the write guard scales down),
so a local cap-400 file is THIN by this contract (`walletsWithPositions`
70 < 100) — the engine must apply the thin-sample rule to it, and lane
2 must test against the production cap-5000 file, not the local one.

## 8. Census mode (1 Dec 2026 — 9 parallel shards)

Since 1 Dec 2026 the file is a **census, not a sample**: every 10 min,
9 parallel GitHub Actions matrix jobs fetch `clearinghouseState` for
**every** eligible leaderboard wallet (~43k, `accountValue > 0`,
round-robin split `i % 9 === shard`), and one merge job assembles both
output files from the shard fragments (see leverage schema §12 for the
full design: stagger 20 s, 429 second retry, merge guards, `sample.shards`).

Differences from the old 5,000-wallet sample, specific to this file:

- `method` is `"leaderboard-census"`.
- `sample.sampledWallets` is the census attempted total (~43k);
  `sample.positionsTotal` is now ~35–40k positions per cycle (was ~4.6k),
  `positionsWithLiqPx` ~60–65% of those. **File size grows with the
  census and the 300 KB target in §1/§4 no longer holds: measured
  1 Dec 2026, the 5k-sample file is 110 KB for 1,238 emitted entries
  (2,700 with-liq positions, identical-liqPx merge on); at ~8.6x
  census scale that extrapolates to ~10.5k entries ≈ 950 KB–1.1 MB.**
  This is accepted, not silently worked around: the §4 lever order
  forbids subsampling positions within a coin, and the merge rule
  (identical liqPx only) is unchanged. The engine fetches this file on
  a 5-minute cache, so ~1 MB per fetch is fine; the git-history cost
  (one commit per 10-min cycle) is the price of a real census. The
  leverage file (`hyperliquid-leverage.json`) stays small — it is
  aggregates only (fixed-size histograms + bounded bands).
- `sample.shards` (same block as leverage schema §2) records per-shard
  coverage; `sample.rateLimitEvents` is summed across shards + the
  stop-loss probe, as before.
- `sample.shards` (same block as leverage schema §2) records per-shard
  coverage; `sample.rateLimitEvents` is summed across shards + the
  stop-loss probe, as before.
- The stop-loss probe (§6) still probes a bounded prefix (default 200)
  of the wallets-with-positions list — in census mode that list is in
  deterministic shard order (shard 0 first), so the probe covers the
  first 200 with-position wallets of shard 0's slice, not a cross-shard
  spread. The probe's `walletsProbed` + `probedAt` still scope the
  verdict honestly; the probe is an audit sample, not a census claim.
- History (§5) is unchanged: the merge job reads the previous file from
  the repo checkout, appends this cycle, trims to 144.
