#!/usr/bin/env node
/**
 * hyperliquid-sampler.mjs — PRODUCTION (lane 2, 30 Nov 2026)
 *
 * Measures real Hyperliquid leverage + exact liquidation-price distributions
 * to calibrate the heatmap engine (src/engines/liquidationHeatmap.js).
 * Output: data/hyperliquid-leverage.json, per
 * scripts/hyperliquid-leverage-schema.md (schemaVersion 1).
 *
 * Pipeline:
 *   1. DISCOVERY — GET the static leaderboard file
 *      https://stats-data.hyperliquid.xyz/Mainnet/leaderboard
 *      (~39 MB, ~47k rows), stratified by accountValue into 3 tiers
 *      (<$1k / $1k-$100k / >$100k), equal allocation, within-tier slice
 *      rotated per 10-min cycle (seeded by cycle bucket). Fallback if the
 *      file is unreachable: recentTrades polling (bounded window).
 *   2. FETCH — clearinghouseState ONLY, per wallet (conc 3 default),
 *      20 s timeout, max 1 retry, then drop-and-count stragglers.
 *      NO openOrders in the cycle (stop-loss prevalence measured 0 in
 *      13,343 orders, lane 1; re-probe only as an occasional audit).
 *   3. AGGREGATE — leverage histogram (cross/isolated x value buckets,
 *      global + byCoin), liquidationPx in §5 relative distPct bands
 *      (1pp steps -30%..+30% + overflow), markPrices from allMids.
 *   4. WRITE — atomic (temp file + rename). A failed run exits non-zero
 *      WITHOUT touching the previous good file; the engine's staleness
 *      rule (schema §7) then applies naturally.
 *
 * No new dependencies — plain Node 18+ fetch. No wallet addresses, no
 * per-wallet data, no raw position lists in the output (aggregates only).
 *
 * Usage:
 *   node scripts/hyperliquid-sampler.mjs [--cap 1500] [--conc 3]
 *     [--out data/hyperliquid-leverage.json] [--method leaderboard|recentTrades]
 *     [--fallback-secs 120]
 * Env overrides: HL_CAP, HL_CONC, HL_OUT, HL_METHOD, HL_TIMEOUT_MS,
 *   HL_FALLBACK_SECS.
 */

import fs from 'node:fs';
import path from 'node:path';

const API = 'https://api.hyperliquid.xyz/info';
const LEADERBOARD_URL = 'https://stats-data.hyperliquid.xyz/Mainnet/leaderboard';

// Leverage buckets (fixed edges — do not change between runs).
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
const LEV_LABELS = LEV_BUCKETS.map((_, i) => bucketLabel(i));

// distPct bands: 1pp steps -30..+30, plus two overflow bands per side.
function bandKey(distPct) {
  if (distPct < -30) return 'overflow-lo';
  if (distPct >= 30) return 'overflow-hi';
  const lo = Math.floor(distPct);
  return `${lo}`;
}
function bandBounds(key) {
  if (key === 'overflow-lo') return { distPctLo: null, distPctHi: -30 };
  if (key === 'overflow-hi') return { distPctLo: 30, distPctHi: null };
  const lo = Number(key);
  return { distPctLo: lo, distPctHi: lo + 1 };
}
function bandSortKey(key) {
  if (key === 'overflow-lo') return -31;
  if (key === 'overflow-hi') return 31;
  return Number(key);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Seeded PRNG (xorshift32) — deterministic per cycle bucket, so the
// within-tier slice rotates each 10-min cycle without external state.
function seededRng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}
function seededShuffle(arr, rng) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

async function fetchJson(url, { method = 'GET', body = null, timeoutMs = 20000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const t0 = Date.now();
  try {
    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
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

async function hlInfo(payload, timeoutMs) {
  return fetchJson(API, { method: 'POST', body: payload, timeoutMs });
}

// Retry once with 2 s backoff on 429 / 5xx / network error.
async function hlInfoRetry(payload, timeoutMs, stats) {
  const r1 = await hlInfo(payload, timeoutMs);
  if (r1.status === 200) return { ...r1, retries: 0 };
  if (r1.status === 429) stats.rateLimitEvents++;
  await sleep(2000);
  const r2 = await hlInfo(payload, timeoutMs);
  if (r2.status === 429) stats.rateLimitEvents++;
  return { ...r2, retries: 1 };
}

function parseArgs(argv) {
  const env = (k, d) => (process.env[k] !== undefined && process.env[k] !== '' ? process.env[k] : d);
  const o = {
    cap: Number(env('HL_CAP', 1500)),
    conc: Number(env('HL_CONC', 3)),
    out: env('HL_OUT', 'data/hyperliquid-leverage.json'),
    method: env('HL_METHOD', 'leaderboard'),
    timeoutMs: Number(env('HL_TIMEOUT_MS', 20000)),
    fallbackSecs: Number(env('HL_FALLBACK_SECS', 120)),
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--cap') o.cap = Number(argv[++i]);
    else if (a === '--conc') o.conc = Number(argv[++i]);
    else if (a === '--out') o.out = argv[++i];
    else if (a === '--method') o.method = argv[++i];
    else if (a === '--fallback-secs') o.fallbackSecs = Number(argv[++i]);
  }
  return o;
}

// ---------- DISCOVERY: leaderboard file, stratified by accountValue ----------
async function discoverLeaderboard(cap, stats) {
  const t0 = Date.now();
  const r = await fetchJson(LEADERBOARD_URL, { timeoutMs: 120000 });
  const secs = (Date.now() - t0) / 1000;
  // Shape: {"leaderboardRows": [...]} (NOT a bare array).
  const rows = Array.isArray(r.json) ? r.json
    : (r.json && Array.isArray(r.json.leaderboardRows) ? r.json.leaderboardRows : null);
  if (r.status !== 200 || !rows) {
    throw new Error(`leaderboard download failed: status=${r.status} raw=${r.raw}`);
  }
  stats.leaderboardRows = rows.length;
  stats.leaderboardDownloadSecs = +secs.toFixed(1);

  // Tiers by accountValue; only rows with accountValue > 0 are eligible.
  const tiers = [
    { label: '<$1k', test: (v) => v < 1000, addrs: [] },
    { label: '$1k-$100k', test: (v) => v >= 1000 && v < 100000, addrs: [] },
    { label: '>$100k', test: (v) => v >= 100000, addrs: [] },
  ];
  let eligible = 0;
  for (const row of rows) {
    const v = Number(row.accountValue);
    if (!Number.isFinite(v) || v <= 0) continue;
    eligible++;
    const addr = String(row.ethAddress || '').toLowerCase();
    if (!addr) continue;
    for (const t of tiers) {
      if (t.test(v)) { t.addrs.push(addr); break; }
    }
  }
  stats.discoveredAddresses = eligible;

  // Equal allocation across tiers; redistribute shortfall from thin tiers.
  const cycleBucket = Math.floor(Date.now() / 600000);
  const rng = seededRng(cycleBucket);
  const strata = [];
  let remaining = cap;
  let active = tiers.filter((t) => t.addrs.length > 0);
  const picked = [];
  while (remaining > 0 && active.length > 0) {
    const perTier = Math.ceil(remaining / active.length);
    const nextActive = [];
    for (const t of active) {
      const shuffled = seededShuffle(t.addrs, rng);
      const take = Math.min(perTier, shuffled.length);
      const slice = shuffled.slice(0, take);
      picked.push(...slice.map((a) => ({ address: a, tier: t.label })));
      strata.push({ label: t.label, sampled: take, withPositions: 0 });
      remaining -= take;
      if (take < perTier) {
        // tier exhausted; its shortfall is redistributed next round
      } else {
        nextActive.push(t);
      }
    }
    active = nextActive;
    if (remaining > 0 && active.length === 0) break;
  }
  // Merge strata rows per tier (loop above appends one row per tier).
  const strataByLabel = {};
  for (const s of strata) {
    strataByLabel[s.label] = strataByLabel[s.label] || { label: s.label, sampled: 0, withPositions: 0 };
    strataByLabel[s.label].sampled += s.sampled;
  }
  stats.strata = Object.values(strataByLabel);
  console.log(`[discover] leaderboard: ${rows.length} rows, ${eligible} with accountValue>0, ` +
    `download ${secs.toFixed(1)}s, sampled ${picked.length} ` +
    `(${stats.strata.map((s) => `${s.label}:${s.sampled}`).join(', ')})`);
  return picked;
}

// ---------- DISCOVERY FALLBACK: recentTrades polling (bounded window) ----------
async function discoverRecentTrades(cap, windowSecs, stats) {
  console.log(`[discover] FALLBACK: polling recentTrades BTC/ETH/SOL for ${windowSecs}s ...`);
  const users = new Set();
  const seenTid = new Set();
  const t0 = Date.now();
  const coins = ['BTC', 'ETH', 'SOL'];
  let calls = 0;
  while (Date.now() - t0 < windowSecs * 1000 && users.size < cap) {
    for (const coin of coins) {
      const r = await hlInfoRetry({ type: 'recentTrades', coin }, 20000, stats);
      calls++;
      if (r.status !== 200 || !Array.isArray(r.json)) { stats.errors++; continue; }
      for (const t of r.json) {
        if (seenTid.has(t.tid)) continue;
        seenTid.add(t.tid);
        for (const u of t.users || []) users.add(String(u).toLowerCase());
      }
      if (Date.now() - t0 >= windowSecs * 1000 || users.size >= cap) break;
    }
    if (Date.now() - t0 < windowSecs * 1000 && users.size < cap) await sleep(1200);
  }
  stats.discoveryWindowSecs = windowSecs;
  stats.discoveredAddresses = users.size;
  console.log(`[discover] fallback: ${users.size} unique addresses from ${calls} calls`);
  return [...users].slice(0, cap).map((a) => ({ address: a, tier: null }));
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const startedAt = new Date().toISOString();
  const stats = {
    startedAt, cap: opts.cap, concurrency: opts.conc,
    rateLimitEvents: 0, errors: 0, retries: 0,
    discoveredAddresses: 0, leaderboardRows: null, leaderboardDownloadSecs: null,
    discoveryWindowSecs: 0, strata: null,
    fetch: { walletsAttempted: 0, walletsOk: 0, walletsWithPositions: 0, msTotal: 0, msMax: 0, secondsTotal: 0 },
  };

  // ---------- 1. DISCOVERY ----------
  let sampled;
  let method = opts.method;
  try {
    if (method === 'leaderboard') {
      sampled = await discoverLeaderboard(opts.cap, stats);
    } else {
      sampled = await discoverRecentTrades(opts.cap, opts.fallbackSecs, stats);
    }
  } catch (e) {
    if (method === 'leaderboard') {
      console.error(`[discover] leaderboard failed (${e.message}) — falling back to recentTrades`);
      method = 'recentTrades-discovery';
      sampled = await discoverRecentTrades(opts.cap, opts.fallbackSecs, stats);
    } else {
      throw e;
    }
  }
  if (method === 'leaderboard') method = 'leaderboard-stratified';
  if (!sampled.length) {
    console.error('[fatal] discovery produced 0 addresses; leaving previous file untouched');
    process.exit(1);
  }

  // ---------- 2. FETCH clearinghouseState ----------
  console.log(`[fetch] clearinghouseState x${sampled.length} conc=${opts.conc} timeout=${opts.timeoutMs}ms ...`);
  const fetchT0 = Date.now();
  const states = new Array(sampled.length).fill(null);
  let idx = 0;
  async function worker() {
    while (idx < sampled.length) {
      const i = idx++;
      const r = await hlInfoRetry({ type: 'clearinghouseState', user: sampled[i].address }, opts.timeoutMs, stats);
      stats.fetch.walletsAttempted++;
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
  await Promise.all(Array.from({ length: Math.min(opts.conc, sampled.length) }, worker));
  const fetchSecs = (Date.now() - fetchT0) / 1000;
  stats.fetch.secondsTotal = +fetchSecs.toFixed(1);
  const fetchPer100 = stats.fetch.walletsOk
    ? +((fetchSecs / stats.fetch.walletsOk) * 100).toFixed(1) : null;
  console.log(`[fetch] ok=${stats.fetch.walletsOk}/${stats.fetch.walletsAttempted} in ${fetchSecs.toFixed(1)}s ` +
    `(${(stats.fetch.walletsOk / Math.max(fetchSecs, 0.01)).toFixed(2)}/s, avg ${(stats.fetch.msTotal / Math.max(stats.fetch.walletsAttempted, 1)).toFixed(0)}ms, max ${stats.fetch.msMax}ms)`);

  // ---------- 3a. markPrices (allMids, once) ----------
  const mids = await hlInfoRetry({ type: 'allMids' }, opts.timeoutMs, stats);
  if (mids.status !== 200 || !mids.json) {
    console.error('[fatal] allMids failed; leaving previous file untouched');
    process.exit(1);
  }
  // allMids returns a flat {COIN: "px"} object (sometimes nested under .mids).
  const midsObj = mids.json.mids && typeof mids.json.mids === 'object' ? mids.json.mids : mids.json;
  const markOf = (coin) => {
    const v = Number(midsObj[coin]);
    return Number.isFinite(v) && v > 0 ? v : null;
  };

  // ---------- 3b. AGGREGATE ----------
  const withPos = [];
  for (let i = 0; i < sampled.length; i++) {
    const st = states[i];
    if (!st || !Array.isArray(st.assetPositions)) continue;
    const positions = st.assetPositions.map((ap) => ap.position).filter(Boolean);
    if (positions.length > 0) {
      withPos.push({ tier: sampled[i].tier, positions });
      if (sampled[i].tier && stats.strata) {
        const s = stats.strata.find((x) => x.label === sampled[i].tier);
        if (s) s.withPositions++;
      }
    }
  }
  stats.fetch.walletsWithPositions = withPos.length;

  const levHist = { cross: new Array(LEV_BUCKETS.length).fill(0), isolated: new Array(LEV_BUCKETS.length).fill(0) };
  const levValues = [];
  const perCoinLev = {}; // coin -> {cross:[], isolated:[], values:[]}
  const liqByCoin = {}; // coin -> {long: [{distPct, notionalUsd}], short: [...], notionalTotal}
  const coinsSeen = new Set();
  let totalNotional = 0;
  let positionsTotal = 0;

  for (const w of withPos) {
    for (const p of w.positions) {
      positionsTotal++;
      coinsSeen.add(p.coin);
      const lev = p.leverage || {};
      const lv = Number(lev.value);
      const type = lev.type === 'isolated' ? 'isolated' : 'cross';
      if (Number.isFinite(lv) && lv > 0) {
        levHist[type][bucketIdx(lv)]++;
        levValues.push(lv);
        const pc = perCoinLev[p.coin] || (perCoinLev[p.coin] = {
          cross: new Array(LEV_BUCKETS.length).fill(0),
          isolated: new Array(LEV_BUCKETS.length).fill(0), values: [],
        });
        pc[type][bucketIdx(lv)]++;
        pc.values.push(lv);
      }
      const szi = Number(p.szi);
      const entry = Number(p.entryPx);
      const liq = Number(p.liquidationPx);
      const notional = Math.abs(szi * entry);
      const notionalUsd = Number.isFinite(notional) ? notional : 0;
      totalNotional += notionalUsd;
      if (Number.isFinite(liq) && liq > 0 && Number.isFinite(szi) && szi !== 0) {
        const mark = markOf(p.coin);
        if (mark != null) {
          const c = liqByCoin[p.coin] || (liqByCoin[p.coin] = { long: [], short: [], notionalTotal: 0 });
          const distPct = (liq - mark) / mark * 100;
          (szi > 0 ? c.long : c.short).push({ distPct, notionalUsd });
          c.notionalTotal += notionalUsd;
        }
      }
    }
  }

  // Guard: never replace a good file with a near-empty one. Thresholds are
  // absolute in production (cap 1500) but scale down for small test caps.
  const minWalletsOk = Math.min(50, Math.max(1, Math.ceil(opts.cap * 0.5)));
  const minPositions = Math.min(50, Math.max(1, opts.cap));
  if (stats.fetch.walletsOk < minWalletsOk || positionsTotal < minPositions) {
    console.error(`[fatal] too little usable data (walletsOk=${stats.fetch.walletsOk}, positions=${positionsTotal}); leaving previous file untouched`);
    process.exit(1);
  }

  levValues.sort((a, b) => a - b);
  const median = levValues.length ? levValues[Math.floor(levValues.length / 2)] : null;
  const mean = levValues.length ? levValues.reduce((a, b) => a + b, 0) / levValues.length : null;
  const totalLev = levValues.length;
  const crossN = levHist.cross.reduce((a, b) => a + b, 0);
  const isoN = levHist.isolated.reduce((a, b) => a + b, 0);

  // byCoin: BTC, ETH, SOL at minimum; other coins with total >= 50.
  const byCoin = {};
  const coinNotional = {};
  for (const [coin, c] of Object.entries(liqByCoin)) coinNotional[coin] = c.notionalTotal;
  // Notional per coin also counts positions without a usable liqPx; recompute
  // totals from perCoinLev for the byCoin eligibility threshold instead.
  const byCoinKeys = new Set(['BTC', 'ETH', 'SOL']);
  for (const [coin, pc] of Object.entries(perCoinLev)) {
    if (pc.values.length >= 50) byCoinKeys.add(coin);
  }
  for (const coin of byCoinKeys) {
    const pc = perCoinLev[coin];
    if (!pc || !pc.values.length) continue;
    const vals = pc.values.slice().sort((a, b) => a - b);
    const tot = vals.length;
    byCoin[coin] = {
      buckets: LEV_LABELS,
      cross: pc.cross,
      isolated: pc.isolated,
      total: tot,
      median: vals[Math.floor(tot / 2)],
      mean: +(vals.reduce((a, b) => a + b, 0) / tot).toFixed(2),
    };
  }

  // liquidationPx: top 12 coins by sampled notional (always including
  // BTC/ETH/SOL if present), only if long+short count >= 20.
  const ranked = Object.entries(liqByCoin)
    .sort((a, b) => b[1].notionalTotal - a[1].notionalTotal)
    .map(([coin]) => coin);
  const topCoins = new Set(ranked.slice(0, 12));
  for (const c of ['BTC', 'ETH', 'SOL']) if (liqByCoin[c]) topCoins.add(c);
  // If the forced inclusions push past 12, drop the lowest-notional extras.
  let liqCoins = [...topCoins];
  if (liqCoins.length > 12) {
    const forced = ['BTC', 'ETH', 'SOL'].filter((c) => liqByCoin[c]);
    const rest = ranked.filter((c) => !forced.includes(c)).slice(0, 12 - forced.length);
    liqCoins = [...forced, ...rest];
  }

  const markPrices = {};
  const liquidationPx = {};
  for (const coin of liqCoins) {
    const sides = liqByCoin[coin];
    const totalCount = sides.long.length + sides.short.length;
    if (totalCount < 20) continue; // thin-sample guard (schema §5)
    const mark = markOf(coin);
    if (mark == null) continue;
    markPrices[coin] = mark;
    liquidationPx[coin] = {};
    for (const side of ['long', 'short']) {
      const arr = sides[side];
      const bandsMap = {};
      for (const rec of arr) {
        const k = bandKey(rec.distPct);
        const b = bandsMap[k] || (bandsMap[k] = { count: 0, notionalUsd: 0 });
        b.count++;
        b.notionalUsd += rec.notionalUsd;
      }
      const bands = Object.keys(bandsMap)
        .sort((a, b) => bandSortKey(a) - bandSortKey(b))
        .map((k) => ({
          ...bandBounds(k),
          count: bandsMap[k].count,
          notionalUsd: +bandsMap[k].notionalUsd.toFixed(2),
        }));
      liquidationPx[coin][side] = {
        count: arr.length,
        notionalUsd: +arr.reduce((s, r) => s + r.notionalUsd, 0).toFixed(2),
        bands,
      };
    }
  }
  // markPrices also covers byCoin coins (engine may need the anchor there).
  for (const coin of Object.keys(byCoin)) {
    if (markPrices[coin] == null) {
      const m = markOf(coin);
      if (m != null) markPrices[coin] = m;
    }
  }

  const elapsedSecs = +((Date.now() - new Date(startedAt).getTime()) / 1000).toFixed(1);
  const output = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    source: 'hyperliquid-api',
    method,
    sample: {
      discoveredAddresses: stats.discoveredAddresses,
      sampledWallets: sampled.length,
      walletsOk: stats.fetch.walletsOk,
      walletsWithPositions: stats.fetch.walletsWithPositions,
      walletsWithPositionsPct: stats.fetch.walletsOk
        ? +(100 * stats.fetch.walletsWithPositions / stats.fetch.walletsOk).toFixed(1) : 0,
      positionsTotal,
      totalNotionalUsd: +totalNotional.toFixed(2),
      coins: [...coinsSeen].sort(),
      discoveryWindowSecs: stats.discoveryWindowSecs,
      ...(stats.leaderboardRows != null ? { leaderboardRows: stats.leaderboardRows } : {}),
      ...(stats.leaderboardDownloadSecs != null ? { leaderboardDownloadSecs: stats.leaderboardDownloadSecs } : {}),
      ...(stats.strata ? { strata: stats.strata } : {}),
      rateLimitEvents: stats.rateLimitEvents,
      errors: stats.errors,
      elapsedSecs,
      fetchSecondsPer100Wallets: fetchPer100,
    },
    markPrices,
    leverage: {
      buckets: LEV_LABELS,
      cross: levHist.cross,
      isolated: levHist.isolated,
      total: totalLev,
      crossSharePct: totalLev ? +(100 * crossN / totalLev).toFixed(1) : 0,
      isolatedSharePct: totalLev ? +(100 * isoN / totalLev).toFixed(1) : 0,
      median,
      mean: mean == null ? null : +mean.toFixed(2),
      byCoin,
    },
    liquidationPx,
    // openOrders are NOT fetched in the 10-min cycle (lane 1 measured 0
    // trigger orders in 13,343 open orders). Section kept per schema §6;
    // re-probe only as an occasional audit.
    stopLoss: {
      walletsWithTriggerOrders: 0,
      triggerOrdersTotal: 0,
      stopLossOrders: 0,
      takeProfitOrders: 0,
      otherTriggerOrders: 0,
      distanceBucketsPct: { '0-0.5%': 0, '0.5-1%': 0, '1-2%': 0, '2-5%': 0, '5-10%': 0, '10%+': 0 },
      levels: [],
    },
    coverage: {
      minWalletsWithPositions: 100,
      minPositions: 500,
      maxAgeSecs: 1800,
      stale: false,
    },
  };

  // ---------- 4. ATOMIC WRITE ----------
  const outPath = path.resolve(opts.out);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const tmpPath = `${outPath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(output, null, 2));
  fs.renameSync(tmpPath, outPath);
  console.log(`\n[wrote] ${outPath} (${(fs.statSync(outPath).size / 1024).toFixed(1)} KB)`);
  console.log(JSON.stringify({
    method, sampled: sampled.length, walletsOk: stats.fetch.walletsOk,
    withPositions: stats.fetch.walletsWithPositions,
    positions: positionsTotal, totalNotionalUsd: +totalNotional.toFixed(0),
    levMedian: median, levMean: mean == null ? null : +mean.toFixed(2),
    cross: crossN, isolated: isoN, liqCoins: Object.keys(liquidationPx),
    elapsedSecs, rateLimitEvents: stats.rateLimitEvents, errors: stats.errors,
  }, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
