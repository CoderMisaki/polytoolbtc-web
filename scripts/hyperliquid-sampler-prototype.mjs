#!/usr/bin/env node
/**
 * hyperliquid-sampler-prototype.mjs — PROTOTYPE (lane 1, 30 Nov 2026)
 *
 * Goal: measure whether real Hyperliquid leverage / liquidation-price data
 * can replace the assumed LEVERAGE_MIX in src/engines/liquidationHeatmap.js.
 *
 * Pipeline (prototype):
 *   1. DISCOVERY — poll recentTrades (BTC + ETH + SOL) for a fixed window,
 *      accumulate unique trader addresses (each trade carries `users: [a,b]`).
 *      (Leaderboard file is the better production source — see notes below —
 *      but recentTrades is the path this prototype measures.)
 *   2. SAMPLE — take the first N unique addresses (cap configurable).
 *   3. FETCH — clearinghouseState per wallet (concurrency 2, measured safe),
 *      then openOrders ONLY for wallets that actually hold positions.
 *   4. AGGREGATE — leverage histogram (cross/isolated x value buckets),
 *      exact liquidationPx histogram per coin, stop-loss (trigger-order)
 *      level histogram, plus honesty/coverage stats.
 *   5. WRITE — a fixture JSON in the production schema shape
 *      (see hyperliquid-leverage-schema.md) to <out> (default:
 *      scripts/hyperliquid-leverage-fixture.json).
 *
 * No new dependencies — plain Node 18+ fetch. Rate-limit safe by design:
 * Hyperliquid allows 1,200 weight/min/IP; clearinghouseState weighs 2
 * (=> ~600/min theoretical). Observed bottleneck is latency, not 429s:
 * never saw a 429 in probing; sequential ~0.3-4s/req (egress variance),
 * concurrency 2 fastest, concurrency 4+ slower. Backoff on 429/5xx.
 *
 * Usage:
 *   node scripts/hyperliquid-sampler-prototype.mjs [--discover-secs 180]
 *     [--cap 200] [--conc 2] [--out scripts/hyperliquid-leverage-fixture.json]
 *     [--seed 0x...,...]   (extra wallets always included, e.g. bandar list)
 *
 * LEADERBOARD NOTE (verified 30 Nov 2026): POST {"type":"leaderboard"} to
 * /info is NOT a real endpoint — it 422s ("Failed to deserialize...").
 * The app leaderboard is a static file:
 *   GET https://stats-data.hyperliquid.xyz/Mainnet/leaderboard
 *   ~39 MB, 47,133 rows (30 Nov 2026), 42,913 with accountValue > 0,
 *   each row: {ethAddress, accountValue, displayName,
 *   windowPerformances: [[day|week|month|allTime, {pnl, roi, vlm}]]}.
 * Production should prefer this file as the discovery source (stratified
 * sampling by accountValue, no polling, no recency bias) and keep
 * recentTrades only as a fallback. Download took ~25s from this VM.
 */

const API = 'https://api.hyperliquid.xyz/info';

// Leverage buckets for the histogram (value = leverage multiplier).
const LEV_BUCKETS = [1, 2, 3, 5, 10, 15, 20, 25, 30, 40, 50, 75, 100];
const LEV_EDGES = [...LEV_BUCKETS, Infinity]; // bucket i = [edge[i], edge[i+1])

function bucketIdx(lev) {
  for (let i = 0; i < LEV_BUCKETS.length; i++) {
    if (lev < LEV_EDGES[i + 1]) return i;
  }
  return LEV_BUCKETS.length - 1;
}
function bucketLabel(i) {
  const lo = LEV_BUCKETS[i];
  const hi = LEV_EDGES[i + 1];
  return Number.isFinite(hi) ? `${lo}-${hi}x` : `${lo}+x`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function hlInfo(payload, timeoutMs = 20000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const t0 = Date.now();
  try {
    const res = await fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* keep raw */ }
    return { status: res.status, ms: Date.now() - t0, json, raw: text.slice(0, 200) };
  } catch (e) {
    return { status: 'ERR', ms: Date.now() - t0, json: null, raw: String(e).slice(0, 160) };
  } finally {
    clearTimeout(timer);
  }
}

// Retry once with backoff on 429 / 5xx / network error.
async function hlInfoRetry(payload, timeoutMs = 20000) {
  const r1 = await hlInfo(payload, timeoutMs);
  if (r1.status === 200) return { ...r1, retries: 0 };
  await sleep(2000);
  const r2 = await hlInfo(payload, timeoutMs);
  return { ...r2, retries: 1 };
}

function parseArgs(argv) {
  const o = { discoverSecs: 180, cap: 200, conc: 2, out: 'scripts/hyperliquid-leverage-fixture.json', seed: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--discover-secs') o.discoverSecs = Number(argv[++i]);
    else if (a === '--cap') o.cap = Number(argv[++i]);
    else if (a === '--conc') o.conc = Number(argv[++i]);
    else if (a === '--out') o.out = argv[++i];
    else if (a === '--seed') o.seed = argv[++i].split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  }
  return o;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const startedAt = new Date().toISOString();
  const stats = {
    startedAt, discoverSecs: opts.discoverSecs, cap: opts.cap, concurrency: opts.conc,
    rateLimitEvents: 0, errors: 0, retries: 0,
    discovery: { calls: 0, uniqueTrades: 0, uniqueAddresses: 0, perCoin: {} },
    fetch: { walletsAttempted: 0, walletsOk: 0, walletsWithPositions: 0, msTotal: 0, msAvg: 0, msMax: 0 },
    openOrders: { walletsAttempted: 0, walletsOk: 0, ordersTotal: 0, triggerOrders: 0, walletsWithTrigger: 0, msTotal: 0, msMax: 0 },
  };

  // ---------- 1. DISCOVERY: recentTrades polling ----------
  console.log(`[discover] polling recentTrades BTC/ETH/SOL for ${opts.discoverSecs}s ...`);
  const users = new Set(opts.seed);
  const seenTid = new Set();
  const perCoin = {};
  const t0 = Date.now();
  const coins = ['BTC', 'ETH', 'SOL'];
  let round = 0;
  while (Date.now() - t0 < opts.discoverSecs * 1000) {
    for (const coin of coins) {
      const r = await hlInfoRetry({ type: 'recentTrades', coin });
      stats.discovery.calls++;
      if (r.status === 429) stats.rateLimitEvents++;
      if (r.status !== 200 || !Array.isArray(r.json)) { stats.errors++; continue; }
      perCoin[coin] = perCoin[coin] || { calls: 0, uniqueTrades: 0, uniqueUsers: 0 };
      perCoin[coin].calls++;
      const coinUsers = new Set();
      for (const t of r.json) {
        if (seenTid.has(t.tid)) continue;
        seenTid.add(t.tid);
        stats.discovery.uniqueTrades++;
        perCoin[coin].uniqueTrades++;
        for (const u of t.users || []) { users.add(u.toLowerCase()); coinUsers.add(u.toLowerCase()); }
      }
      perCoin[coin].uniqueUsers = (perCoin[coin].uniqueUsers || 0) + coinUsers.size;
      if (Date.now() - t0 >= opts.discoverSecs * 1000) break;
    }
    round++;
    if (round % 10 === 0) console.log(`[discover] ${Math.round((Date.now() - t0) / 1000)}s: ${users.size} unique addresses, ${stats.discovery.uniqueTrades} trades`);
    if (Date.now() - t0 < opts.discoverSecs * 1000) await sleep(1200);
  }
  stats.discovery.uniqueAddresses = users.size;
  stats.discovery.perCoin = perCoin;
  console.log(`[discover] done: ${users.size} unique addresses from ${stats.discovery.uniqueTrades} trades in ${stats.discovery.calls} calls`);

  // ---------- 2. SAMPLE ----------
  const sample = [...users].slice(0, opts.cap);
  console.log(`[sample] cap=${opts.cap} sampled=${sample.length} (seed included: ${opts.seed.length})`);

  // ---------- 3. FETCH clearinghouseState ----------
  console.log(`[fetch] clearinghouseState x${sample.length} conc=${opts.conc} ...`);
  const fetchT0 = Date.now();
  const states = new Array(sample.length).fill(null);
  let idx = 0;
  async function worker() {
    while (idx < sample.length) {
      const i = idx++;
      const r = await hlInfoRetry({ type: 'clearinghouseState', user: sample[i] });
      stats.fetch.walletsAttempted++;
      if (r.status === 429) stats.rateLimitEvents++;
      if (r.retries) stats.retries += r.retries;
      if (r.status === 200 && r.json) {
        stats.fetch.walletsOk++;
        states[i] = r.json;
      } else {
        stats.errors++;
      }
      stats.fetch.msTotal += r.ms;
      if (r.ms > stats.fetch.msMax) stats.fetch.msMax = r.ms;
    }
  }
  await Promise.all(Array.from({ length: Math.min(opts.conc, sample.length) }, worker));
  const fetchSecs = (Date.now() - fetchT0) / 1000;
  stats.fetch.msAvg = stats.fetch.walletsAttempted ? stats.fetch.msTotal / stats.fetch.walletsAttempted : 0;
  stats.fetch.secondsTotal = +fetchSecs.toFixed(1);
  stats.fetch.walletsPerSec = +(stats.fetch.walletsOk / Math.max(fetchSecs, 0.01)).toFixed(3);
  console.log(`[fetch] ok=${stats.fetch.walletsOk}/${stats.fetch.walletsAttempted} in ${fetchSecs.toFixed(1)}s (${stats.fetch.walletsPerSec}/s, avg ${stats.fetch.msAvg.toFixed(0)}ms, max ${stats.fetch.msMax}ms)`);

  // ---------- 4. openOrders ONLY for wallets with positions ----------
  const withPos = [];
  for (let i = 0; i < sample.length; i++) {
    const st = states[i];
    if (!st || !Array.isArray(st.assetPositions)) continue;
    const positions = st.assetPositions.map((ap) => ap.position).filter(Boolean);
    if (positions.length > 0) withPos.push({ address: sample[i], positions });
  }
  stats.fetch.walletsWithPositions = withPos.length;
  console.log(`[orders] ${withPos.length} wallets hold positions; fetching openOrders for those only ...`);
  const ooT0 = Date.now();
  const triggerLevels = []; // {coin, side, triggerPx, markPx, distancePct}
  let ooIdx = 0;
  async function ooWorker() {
    while (ooIdx < withPos.length) {
      const w = withPos[ooIdx++];
      const r = await hlInfoRetry({ type: 'openOrders', user: w.address }, 30000);
      stats.openOrders.walletsAttempted++;
      if (r.status === 429) stats.rateLimitEvents++;
      if (r.retries) stats.retries += r.retries;
      if (r.status === 200 && Array.isArray(r.json)) {
        stats.openOrders.walletsOk++;
        stats.openOrders.ordersTotal += r.json.length;
        let hasTrigger = false;
        for (const o of r.json) {
          // Trigger (stop-loss / take-profit) orders carry triggerPx and/or
          // orderType === 'Trigger' at top level. Plain limit orders have
          // neither. TP vs SL is NOT marked in the order itself — classify
          // by direction vs the wallet's open position on that coin:
          //   reduceOnly sell below entry on a long  => stop-loss
          //   reduceOnly sell above entry on a long  => take-profit
          //   (mirrored for shorts). Orders without a matching open
          //   position on that coin are classified 'unknown'.
          const isTrigger = o.triggerPx != null || o.orderType === 'Trigger' || o.triggerCondition != null;
          if (!isTrigger) continue;
          stats.openOrders.triggerOrders++;
          hasTrigger = true;
          const pos = w.positions.find((p) => p.coin === o.coin);
          const entry = pos ? Number(pos.entryPx) : NaN;
          const szi = pos ? Number(pos.szi) : NaN;
          const tp = Number(o.triggerPx);
          let kind = 'unknown';
          if (pos && Number.isFinite(entry) && Number.isFinite(tp) && Number.isFinite(szi) && szi !== 0) {
            const isSell = o.side === 'A';
            if (szi > 0) kind = (isSell && tp < entry) ? 'stop-loss' : (isSell && tp > entry) ? 'take-profit' : 'other-trigger';
            else kind = (!isSell && tp > entry) ? 'stop-loss' : (!isSell && tp < entry) ? 'take-profit' : 'other-trigger';
          }
          triggerLevels.push({ coin: o.coin, side: o.side, triggerPx: tp, entryPx: entry || null, kind, reduceOnly: !!o.reduceOnly, isPositionTpsl: !!o.isPositionTpsl });
        }
        if (hasTrigger) stats.openOrders.walletsWithTrigger++;
      } else {
        stats.errors++;
      }
      stats.openOrders.msTotal += r.ms;
      if (r.ms > stats.openOrders.msMax) stats.openOrders.msMax = r.ms;
    }
  }
  await Promise.all(Array.from({ length: Math.min(opts.conc, Math.max(withPos.length, 1)) }, ooWorker));
  const ooSecs = (Date.now() - ooT0) / 1000;
  stats.openOrders.secondsTotal = +ooSecs.toFixed(1);
  console.log(`[orders] ok=${stats.openOrders.walletsOk}/${stats.openOrders.walletsAttempted} orders=${stats.openOrders.ordersTotal} triggers=${stats.openOrders.triggerOrders} walletsWithTrigger=${stats.openOrders.walletsWithTrigger} in ${ooSecs.toFixed(1)}s (max ${stats.openOrders.msMax}ms)`);

  // ---------- 5. AGGREGATE ----------
  const levHist = { cross: new Array(LEV_BUCKETS.length).fill(0), isolated: new Array(LEV_BUCKETS.length).fill(0) };
  const levValues = [];
  const liqByCoin = {}; // coin -> {long: [{liqPx, notionalUsd}], short: [...]}
  const positionsSeen = [];
  let totalNotional = 0;
  for (const w of withPos) {
    for (const p of w.positions) {
      const lev = p.leverage || {};
      const lv = Number(lev.value);
      const type = lev.type === 'isolated' ? 'isolated' : 'cross';
      if (Number.isFinite(lv) && lv > 0) {
        levHist[type][bucketIdx(lv)]++;
        levValues.push(lv);
      }
      const szi = Number(p.szi);
      const entry = Number(p.entryPx);
      const liq = Number(p.liquidationPx);
      const notional = Math.abs(szi * entry);
      if (Number.isFinite(notional)) totalNotional += notional;
      if (Number.isFinite(liq) && liq > 0 && Number.isFinite(szi) && szi !== 0) {
        const c = liqByCoin[p.coin] || (liqByCoin[p.coin] = { long: [], short: [] });
        const rec = { liqPx: liq, notionalUsd: notional, leverage: lv, marginType: type };
        (szi > 0 ? c.long : c.short).push(rec);
      }
      positionsSeen.push({ coin: p.coin, side: szi > 0 ? 'long' : 'short', szi, entryPx: entry, leverage: lv, marginType: type, liquidationPx: liq });
    }
  }
  levValues.sort((a, b) => a - b);
  const median = levValues.length ? levValues[Math.floor(levValues.length / 2)] : null;
  const mean = levValues.length ? levValues.reduce((a, b) => a + b, 0) / levValues.length : null;
  const totalLev = levValues.length;
  const crossN = levHist.cross.reduce((a, b) => a + b, 0);
  const isoN = levHist.isolated.reduce((a, b) => a + b, 0);

  // Liquidation-price histogram per coin: relative distance from current
  // mark (use median entry as anchor is wrong; use per-coin mark from
  // allMids would be ideal — prototype uses the position's own entryPx as
  // reference and also emits absolute liqPx buckets in $ steps).
  // Simpler, engine-friendly: absolute liqPx values grouped per coin in
  // 0.5% bands around the coin's median liqPx is NOT stable across runs,
  // so the fixture stores the raw per-position list (capped) + banded
  // counts in fixed $ bands per coin derived from the data itself.
  const liqHist = {};
  for (const [coin, sides] of Object.entries(liqByCoin)) {
    liqHist[coin] = {};
    for (const side of ['long', 'short']) {
      const arr = sides[side];
      if (!arr.length) { liqHist[coin][side] = { count: 0, notionalUsd: 0, bands: [] }; continue; }
      const pxs = arr.map((r) => r.liqPx).sort((a, b) => a - b);
      const lo = pxs[0], hi = pxs[pxs.length - 1];
      const nBands = 20;
      const step = (hi - lo) / nBands || 1;
      const bands = [];
      for (let b = 0; b < nBands; b++) {
        const bLo = lo + b * step, bHi = bLo + step;
        const inBand = arr.filter((r) => r.liqPx >= bLo && (b === nBands - 1 ? r.liqPx <= bHi : r.liqPx < bHi));
        bands.push({ lo: +bLo.toFixed(4), hi: +bHi.toFixed(4), count: inBand.length, notionalUsd: +inBand.reduce((s, r) => s + r.notionalUsd, 0).toFixed(2) });
      }
      liqHist[coin][side] = {
        count: arr.length,
        notionalUsd: +arr.reduce((s, r) => s + r.notionalUsd, 0).toFixed(2),
        minLiqPx: lo, maxLiqPx: hi,
        medianLiqPx: pxs[Math.floor(pxs.length / 2)],
        bands,
      };
    }
  }

  // Stop-loss level histogram: distance of SL triggerPx from entryPx, in %.
  const slBuckets = { '0-0.5%': 0, '0.5-1%': 0, '1-2%': 0, '2-5%': 0, '5-10%': 0, '10%+': 0 };
  const slList = [];
  for (const t of triggerLevels) {
    if (t.kind !== 'stop-loss' || !Number.isFinite(t.triggerPx) || !Number.isFinite(t.entryPx) || t.entryPx <= 0) continue;
    const d = Math.abs(t.triggerPx - t.entryPx) / t.entryPx * 100;
    slList.push({ coin: t.coin, triggerPx: t.triggerPx, entryPx: t.entryPx, distancePct: +d.toFixed(3) });
    if (d < 0.5) slBuckets['0-0.5%']++;
    else if (d < 1) slBuckets['0.5-1%']++;
    else if (d < 2) slBuckets['1-2%']++;
    else if (d < 5) slBuckets['2-5%']++;
    else if (d < 10) slBuckets['5-10%']++;
    else slBuckets['10%+']++;
  }

  const elapsedSecs = +((Date.now() - new Date(startedAt).getTime()) / 1000).toFixed(1);
  const fixture = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    source: 'hyperliquid-api-prototype',
    method: 'recentTrades-discovery',
    sample: {
      discoveredAddresses: stats.discovery.uniqueAddresses,
      sampledWallets: sample.length,
      walletsOk: stats.fetch.walletsOk,
      walletsWithPositions: stats.fetch.walletsWithPositions,
      walletsWithPositionsPct: stats.fetch.walletsOk ? +(100 * stats.fetch.walletsWithPositions / stats.fetch.walletsOk).toFixed(1) : 0,
      positionsTotal: positionsSeen.length,
      totalNotionalUsd: +totalNotional.toFixed(2),
      coins: Object.keys(liqByCoin),
      discoveryWindowSecs: opts.discoverSecs,
      rateLimitEvents: stats.rateLimitEvents,
      errors: stats.errors,
      elapsedSecs,
      fetchSecondsPer100Wallets: stats.fetch.walletsOk ? +((stats.fetch.secondsTotal / stats.fetch.walletsOk) * 100).toFixed(1) : null,
    },
    leverage: {
      buckets: LEV_BUCKETS.map((_, i) => bucketLabel(i)),
      cross: levHist.cross,
      isolated: levHist.isolated,
      total: totalLev,
      crossSharePct: totalLev ? +(100 * crossN / totalLev).toFixed(1) : 0,
      isolatedSharePct: totalLev ? +(100 * isoN / totalLev).toFixed(1) : 0,
      median: median,
      mean: mean == null ? null : +mean.toFixed(2),
    },
    liquidationPx: liqHist,
    stopLoss: {
      walletsWithTriggerOrders: stats.openOrders.walletsWithTrigger,
      triggerOrdersTotal: stats.openOrders.triggerOrders,
      stopLossOrders: slList.length,
      takeProfitOrders: triggerLevels.filter((t) => t.kind === 'take-profit').length,
      otherTriggerOrders: triggerLevels.filter((t) => t.kind === 'other-trigger' || t.kind === 'unknown').length,
      distanceBucketsPct: slBuckets,
      levels: slList.slice(0, 200),
    },
    // Raw per-position list (capped, for engine-lane inspection only;
    // production file should NOT ship raw wallet addresses).
    _positionsSample: positionsSeen.slice(0, 500),
    _probeStats: stats,
  };

  const fs = await import('node:fs');
  const path = await import('node:path');
  const outPath = path.resolve(opts.out);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(fixture, null, 2));
  console.log(`\n[wrote] ${outPath}`);
  console.log(JSON.stringify({
    sampled: sample.length, walletsOk: stats.fetch.walletsOk,
    withPositions: stats.fetch.walletsWithPositions,
    positions: positionsSeen.length, totalNotionalUsd: +totalNotional.toFixed(0),
    levMedian: median, levMean: mean == null ? null : +mean.toFixed(2),
    cross: crossN, isolated: isoN,
    triggers: stats.openOrders.triggerOrders, slOrders: slList.length,
    elapsedSecs, rateLimitEvents: stats.rateLimitEvents, errors: stats.errors,
  }, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
