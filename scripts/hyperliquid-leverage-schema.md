# Schema: `data/hyperliquid-leverage.json` (production)

**Status:** lane-1 proposal, 30 Nov 2026. Prototype sampler:
`scripts/hyperliquid-sampler-prototype.mjs`. Real fixture from the prototype run:
`scripts/hyperliquid-leverage-fixture.json` (690 KB, generated 30 Nov 2026 ~20:20 WIB).
Engine lane: build the reader against the fixture; the production file follows
this schema, with the two deltas noted in §6.

**Purpose:** replace the assumed `LEVERAGE_MIX` in
`src/engines/liquidationHeatmap.js` (5x:15% 10x:30% 20x:30% 50x:20% 100x:5%)
with measured Hyperliquid leverage + exact `liquidationPx` distributions.
The heatmap's standing-OI and dOI flows stay as-is; only the leverage mix
and (for the coins covered) the liquidation-price placement become data-driven.

## 1. Top-level fields

```json
{
  "schemaVersion": 1,
  "generatedAt": "2026-11-30T13:20:00.000Z",   // UTC ISO-8601, job run time
  "source": "hyperliquid-api",
  "method": "leaderboard-stratified",          // or "recentTrades-discovery" (fallback),
                                                // or "leaderboard-census" (9-shard census, §12)
  "sample": { ... },                            // §2 honesty/coverage
  "markPrices": { "BTC": 59598.0, "ETH": 1980.5 },  // §3, allMids at generation
  "leverage": { ... },                          // §4
  "liquidationPx": { "BTC": { "long": {...}, "short": {...} } },  // §5
  "stopLoss": { ... },                          // §6
  "coverage": { ... }                           // §7 staleness contract
}
```

Rules:

- **No wallet addresses, no per-wallet data, no raw position lists** in the
  production file (privacy + size). Aggregates only.
- Numbers are JSON numbers (not strings — the API returns strings; the job
  converts). `notionalUsd` rounded to 2 decimals.
- File target **< 300 KB**: `liquidationPx` only for the top 12 coins by
  sampled notional (always including BTC, ETH, SOL if present), and only
  non-empty bands are emitted.

## 2. `sample` — honesty / coverage fields

```json
"sample": {
  "discoveredAddresses": 47133,     // leaderboard rows, or unique recentTrades users
  "sampledWallets": 1500,           // wallets actually fetched
  "walletsOk": 1498,                // clearinghouseState 200 with parseable body
  "walletsWithPositions": 1320,
  "walletsWithPositionsPct": 88.1,
  "positionsTotal": 14800,
  "totalNotionalUsd": 4200000000.00,
  "coins": ["BTC", "ETH", "SOL", "..."],   // every coin seen in any position
  "discoveryWindowSecs": 0,         // recentTrades method only; 0 for leaderboard
  "leaderboardRows": 47133,         // leaderboard method only
  "leaderboardDownloadSecs": 25,    // leaderboard method only
  "strata": [                       // leaderboard method: one row per account-value tier
    { "label": "<$1k", "sampled": 300, "withPositions": 210 },
    { "label": "$1k-$100k", "sampled": 600, "withPositions": 540 },
    { "label": ">$100k", "sampled": 600, "withPositions": 590 }
  ],
  "rateLimitEvents": 0,             // count of HTTP 429 responses seen (after retries)
  "errors": 2,                      // non-200 / timeout / unparseable, after 1 retry
  "elapsedSecs": 380,               // whole job run
  "fetchSecondsPer100Wallets": 24.1, // clearinghouseState only, measured
  // Census mode only (§12): per-shard coverage. Absent in single-job mode.
  "shards": {
    "total": 9, "present": 9, "missing": [],
    "perShard": [
      { "index": 0, "attempted": 4767, "ok": 4767,
        "rateLimitEvents": 0, "errors": 0, "fetchSecs": 221.9 }
    ]
  }
}
```

## 3. `markPrices` — anchor for the relative bands

`allMids` (`{"type":"allMids"}`) fetched once at generation time, one entry
per coin present in `liquidationPx`. The engine needs the mark to interpret
`distPct` bands (§5). If a coin's mark is missing, that coin is dropped.

## 4. `leverage` — measured mix (the calibration)

```json
"leverage": {
  "buckets": ["1-2x","2-3x","3-5x","5-10x","10-15x","15-20x","20-25x",
              "25-30x","30-40x","40-50x","50-75x","75-100x","100+x"],
  "cross":    [3, 31, 602, 589, 684, 6, 121, 21, 3, 32, 0, 0, 0],
  "isolated": [2, 2, 9, 12, 23, 2, 11, 5, 2, 11, 0, 0, 0],
  "total": 2171,
  "crossSharePct": 96.4,
  "isolatedSharePct": 3.6,
  "median": 5,
  "mean": 7.98,
  "byCoin": {
    "BTC": { "buckets": [...same 13 labels...], "cross": [...], "isolated": [...],
             "total": 120, "median": 10, "mean": 11.4 },
    "ETH": { "...": "..." },
    "SOL": { "...": "..." }
  }
}
```

- Bucket edges are **fixed** (do not change between runs): `[1,2,3,5,10,15,20,
  25,30,40,50,75,100,∞)`. Bucket `i` = leverage in `[edge[i], edge[i+1])`.
  A position counts once, by its `leverage.value`; `leverage.type`
  decides the `cross` vs `isolated` array.
- `byCoin` is emitted for BTC, ETH, SOL at minimum (top 3 by notional if
  different); other coins may be added if their `total >= 50`.
- **Measured prototype values (30 Nov 2026, n=2,171 positions, recentTrades
  sample — see bias warning in §8):** median **5x**, mean **7.98x**,
  cross **96.4%** / isolated **3.6%**; ~87% of cross positions sit at
  3–15x; 20x+ is only ~8.5%; 50x+ ~1.5%. The old assumed mix (20x:30%,
  50x:20%, 100x:5%) overstates high leverage by roughly an order of
  magnitude. The engine should use `byCoin` when the chart coin is covered,
  else the global mix.

## 5. `liquidationPx` — exact liquidation prices, relative bands

One entry per covered coin (top 12 by sampled notional, §1), per side:

```json
"liquidationPx": {
  "BTC": {
    "long": {
      "count": 30,
      "notionalUsd": 92613766.45,
      "bands": [
        { "distPctLo": -12, "distPctHi": -11, "count": 4, "notionalUsd": 12000000.00 },
        { "distPctLo": -9,  "distPctHi": -8,  "count": 9, "notionalUsd": 31000000.00 }
      ]
    },
    "short": { "count": 90, "notionalUsd": 215000000.00, "bands": [ ... ] }
  }
}
```

- `distPct = (liquidationPx - markPx) / markPx * 100`, using the coin's
  `markPrices` entry. Long liquidations are normally negative (below mark),
  shorts positive — but **do not assume the sign**: a cross-margin position
  with a large balance can liquidate on the "wrong" side of the mark, and
  the band for its actual `distPct` is where it belongs.
- Bands are **1 percentage point wide, from -30% to +30%**, plus two
  overflow bands per side: `{"distPctLo": null, "distPctHi": -30, ...}`
  (further below) and `{"distPctLo": 30, "distPctHi": null, ...}` (further
  above). Only non-empty bands are emitted.
- `count` = positions whose exact `liquidationPx` falls in the band;
  `notionalUsd` = Σ |szi × entryPx| for those positions.
- Engine mapping: each band maps to the engine grid level(s) whose price
  range overlaps `[mark*(1+lo/100), mark*(1+hi/100)]`; the band's notional
  is the dollars that would liquidate if price reaches that band. Bands
  outside the engine's current `[lo, hi]` price window are ignored.
- A coin is emitted only if `long.count + short.count >= 20` (thin-sample
  guard); otherwise the engine falls back to the leverage-mix path for it.

## 6. `stopLoss` — trigger-order levels (expect mostly empty)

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
                "distancePct": 2.65 } ]
}
```

- Trigger orders are identified in `openOrders` by `triggerPx != null` or
  `orderType === "Trigger"`. SL vs TP is **not** marked by the API — classify
  against the wallet's open position on that coin: a reduce-only order on
  the opposite side of the position, with `triggerPx` between entry and the
  liquidation side, is a stop-loss; on the profit side, a take-profit.
  Orders with no matching open position on that coin are `otherTriggerOrders`
  and are NOT put in `levels`.
- **Measured prototype values: 0 trigger orders in 13,343 open orders
  across 179 wallets with positions (and 0/11 in the earlier bandar-wallet
  probe).** Stop-loss orders are effectively absent from this population
  (recentTrades sample skews to MM/grid wallets with thousands of plain
  limit orders). **Production recommendation: DO NOT fetch `openOrders` in
  the 10-min cycle** — it costs ~26 s per 100 wallets with positions and
  returns multi-thousand-order payloads for ~zero signal. Keep this section
  in the schema (fields stay, values usually 0) and re-probe it only as an
  occasional audit (e.g. weekly, on a leaderboard-stratified sample that
  includes small retail wallets).
- `levels` is capped at 200 entries.

## 7. `coverage` — staleness contract (engine fallback rule)

```json
"coverage": {
  "minWalletsWithPositions": 100,
  "minPositions": 500,
  "maxAgeSecs": 1800,
  "stale": false
}
```

Engine rules (the Actions job writes `coverage` as above; the engine
enforces the rest):

1. **Missing file** → fall back to the built-in assumed `LEVERAGE_MIX`,
   label the heatmap "estimasi" (current behaviour). No error UI.
2. **Stale file** (`Date.now() - generatedAt > maxAgeSecs`, i.e. 30 min =
   3 missed 10-min cycles) → same fallback as missing, plus a
   "data leverage basi" note in the legend/source line if the UI has one.
3. **Thin sample** (`walletsWithPositions < minWalletsWithPositions` OR
   `positionsTotal < minPositions`) → use the file's `leverage` mix (it is
   still the best available measurement) but **do not use**
   `liquidationPx` clusters for any coin; flag coverage warning in
   `sample` (the engine reads the numbers, it does not need a flag field).
4. **Healthy file** → engine uses `leverage.byCoin[chartCoin]` if present
   (else global `leverage`), and `liquidationPx[chartCoin]` bands for the
   exact-liquidation overlay; the heatmap keeps its "estimasi" label for
   the dOI/standing-OI parts, and labels the leverage/liquidation parts
   "data Hyperliquid (sampel n=…)" with the sample size.
5. The job must **never write a partial file**: write to a temp file and
   atomic-rename; a failed run leaves the previous good file in place
   (staleness rule then applies naturally).

## 8. Discovery methods (what the Actions job should do)

### Primary: leaderboard file (RECOMMENDED)

- `GET https://stats-data.hyperliquid.xyz/Mainnet/leaderboard` — static
  JSON, ~39 MB, **47,133 rows on 30 Nov 2026** (42,913 with
  `accountValue > 0`), each row `{ethAddress, accountValue, displayName,
  windowPerformances: [[day|week|month|allTime, {pnl, roi, vlm}]]}`.
  Download took **~25 s** from this VM. No key, no rate limit observed.
- Sampling: **stratified by accountValue** (e.g. 3 tiers: <$1k, $1k–$100k,
  >$100k; equal or value-weighted allocation per tier — the job decides and
  records it in `sample.strata`). This avoids the recentTrades activity
  bias (§9) and gives a stable, reproducible address pool per cycle
  (optionally rotate the within-tier slice each cycle).
- `POST {"type":"leaderboard"}` to `/info` is **NOT a real endpoint** —
  it 422s ("Failed to deserialize the JSON body into the target type") for
  every parameter variant tried (bare, `timeWindow: day/allTime`,
  `window`, `user`). Do not use it.

### Fallback: recentTrades polling (prototype path)

- `POST /info {"type":"recentTrades","coin":"BTC"}` returns the **10 most
  recent trades**; each trade has `{coin, side, px, sz, time, hash, tid,
  users: [addrA, addrB]}`. Poll BTC+ETH+SOL round-robin.
- Measured: **239 unique addresses from 423 trades in 180 s** (138 calls);
  BTC-only polling gave 122 unique in 90 s. Growth is roughly linear
  (~1.3 new addresses/s across 3 coins) with no saturation in 3 min.
- **Does not scale to 1,000–2,000 wallets in a 10-min cycle**: at the
  measured rate it would take ~13–25 min of polling just to discover the
  addresses. Use only if the leaderboard file is unreachable.

## 9. Measured performance / limits (30 Nov 2026, this VM via egress proxy)

| Measurement | Value |
|---|---|
| `clearinghouseState` sequential | avg ~480 ms, max 6.2 s (egress variance), **0× 429 in 200+ calls** |
| `clearinghouseState` conc 2 | **24.1 s / 100 wallets** (4.15 wallets/s) — fastest tested; conc 4 slower, conc 1 much slower on this VM (variance-dominated) |
| `openOrders` (positions wallets only) | ~26 s / 100 wallets, payloads up to 3,831 orders / 8 s for one MM wallet — **dropped from production cycle (§6)** |
| `recentTrades` discovery | ~1.3 new addresses/s (3 coins) — too slow for 1k+ samples |
| Leaderboard file download | ~25 s for 38.9 MB / 47,133 rows |
| Rate-limit weight budget (docs) | 1,200 weight/min/IP; `clearinghouseState` weighs 2 → 600/min theoretical; latency, not weight, is the binding constraint |
| Prototype run totals (cap 200) | 275.7 s end-to-end (180 s discovery + 48.3 s fetch + 47.2 s orders), 0 errors, 0 rate-limit events |

**Scaling to 1,000–2,000 wallets / 10-min cycle:**

- Fetch alone at VM speed: 1,000 wallets ≈ **4.0 min**, 1,500 ≈ **6.0 min**,
  2,000 ≈ **8.0 min** (conc 2). Fits in 10 min, but with little headroom at
  2,000 — and GitHub Actions egress is likely faster than this VM's proxy,
  so measure on the runner before raising the cap.
- **Recommended production cap: 1,500 wallets/cycle, concurrency 3**
  (re-measure conc 2 vs 3 vs 4 on the Actions runner; this VM's optimum
  was 2 but latency there is proxy-dominated), 1 retry with 2 s backoff on
  429/5xx/timeout, 20 s per-request timeout.
- Blockers at 2,000: no hard API block observed, but (a) fetch time eats
  ~80% of the cycle, leaving no room for retries or a slow runner;
  (b) `clearinghouseState` latency has a long tail (max 6.2 s seen) —
  a few stragglers at conc 2 can add minutes; use per-request timeout +
  drop-and-count (do not retry stragglers more than once).

## 10. Bias warning (read before trusting the numbers)

The prototype sample is **not a random sample of Hyperliquid traders**:

- recentTrades discovery over-samples hyperactive wallets: **179/200
  sampled wallets held positions (89.5%)**, averaging **12.1 positions**
  each and **$684.5M total notional** — this is MM/grid-bot territory,
  not retail. The long/short split is also moment-specific (sample was
  heavily short: BTC 30 long vs 90 short at ~20:20 WIB 30 Nov 2026,
  during a down-move).
- The leaderboard-stratified production sample will differ (more small
  retail wallets, fewer 12-position MMs). Expect the leverage median/mean
  and the long/short balance to move when the method changes — that is a
  feature (better coverage), not a regression. Record `method` in every
  file so the engine/UI can say which population the numbers describe.
- `liquidationPx` bands describe the sample's positions at generation
  time; positions open/close constantly, so the file is a 10-min snapshot,
  not a census. The staleness rule (§7) is what keeps it honest.

## 11. Fixture vs production deltas (engine lane, read this)

The fixture `scripts/hyperliquid-leverage-fixture.json` was written by the
prototype and differs from this schema in exactly these ways:

1. `liquidationPx[].<side>.bands` use **absolute min–max $ bands** (20 bands
   spanning the sample's min–max liqPx per coin/side), NOT the relative
   `distPct` bands of §5. A single 1x outlier stretches the whole range
   (e.g. BTC long min liq $15,190). **Do not copy the absolute-band
   approach**; the production job must emit §5 relative bands. The fixture
   is still valid for building the reader (same nesting, same
   `count`/`notionalUsd` fields).
2. The fixture carries `_positionsSample` (500 raw positions) and
   `_probeStats` (full probe counters) — **debug-only, never in production**.
3. The fixture's `method` is `recentTrades-discovery`; production is
   `leaderboard-stratified`. Its `leverage.byCoin` is absent (global mix
   only) — production adds it.
4. The fixture has no `markPrices` and no `coverage` block — production
   must include both.

## 12. Census mode (1 Dec 2026 — 9 parallel shards)

Since 1 Dec 2026 the file is a **census, not a sample**: every 10 min,
9 parallel GitHub Actions matrix jobs fetch `clearinghouseState` for
**every** eligible leaderboard wallet (~43k, `accountValue > 0`,
round-robin split `i % 9 === shard`), and one merge job assembles both
output files from the shard fragments
(`scripts/hyperliquid-sampler.mjs --shard N --shards 9 --fragment-out …`
and `--from-fragments …`). The aggregation / probe / build / atomic-write
path is **shared** with the old single-job sampler — one code path, so
the output shape is unchanged; only these things differ:

- `method` is `"leaderboard-census"`. The engine's legend maps unknown
  method strings through verbatim, so it displays as "leaderboard-census".
- `sample.sampledWallets` is the census attempted total (~43k), not 5,000.
  `sample.strata` now counts the FULL eligible population per tier
  (sampled = all eligible in that tier).
- `sample.shards` (§2) records per-shard coverage: `total` (9),
  `present`, `missing` (shard indices with no fragment), and `perShard`
  (attempted/ok/rateLimitEvents/errors/fetchSecs each). A missing shard
  means a partial census — the file still writes (see guards below) and
  the gap is visible here, never silent.
- `sample.elapsedSecs` covers the whole census cycle (earliest shard
  start → merge finish); `fetchSecondsPer100Wallets` is the SLOWEST
  shard's wall time per 100 wallets (parallel time, not a sum).
- `sample.rateLimitEvents` is summed across shards (+ the stop-loss
  probe, positions file only, as before). Watch it per cycle: the
  1 Dec 2026 rate-limit test (run 46519475860) measured 166x 429
  (0.39%) over 42,898 wallets with 38 wallets lost (0.09%) — a short
  global throttle burst at ~90 s of aggregate load, not a hard limit.
  Shards stagger their start by 20 s each and retry 429s a second time
  (5 s backoff) to soften it. **If 429s exceed 1% of wallets attempted
  in a cycle, that is a signal to review (fewer shards / lower conc),
  not an automatic change** — the decision stays with the operator.
- Merge guards (a failed merge never touches the previous good files):
  at least 5 of 9 fragments present, `walletsOk >= 50%` of the expected
  coverage (eligible × present/total), and `positionsTotal >= 500`.
- `coverage` (§7) is unchanged; the thin-sample rule still applies
  (it should never trigger on a census file — if it does, the file is
  a partial census and the engine treats it accordingly).
- The old single-job stratified mode still exists in the sampler
  (no `--shard` / `--from-fragments` flags) and is used for local
  testing; its output keeps `method: "leaderboard-stratified"`.
