#!/usr/bin/env node
/**
 * hyperliquid-sampler.mjs — PRODUCTION (lane 2, 30 Nov 2026; lane 1
 * positions extension, 30 Nov 2026)
 *
 * Measures real Hyperliquid leverage + exact liquidation-price distributions
 * to calibrate the heatmap engine (src/engines/liquidationHeatmap.js).
 * Outputs (both schemaVersion 1, written atomically from ONE fetch pass):
 *   - data/hyperliquid-leverage.json — aggregates only
 *     (scripts/hyperliquid-leverage-schema.md)
 *   - data/hyperliquid-positions.json — REAL per-position liquidation
 *     prices (top 12 coins by sampled notional) + 24 h band history
 *     (scripts/hyperliquid-positions-schema.md)
 * The two files share one discovery + clearinghouseState pass, so a
 * positions run costs no extra wallet fetches — only a bounded
 * openOrders stop-loss probe (default 200 wallets with positions).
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
 *      NO openOrders in the cycle for the leverage file (stop-loss
 *      prevalence measured 0 in 13,343 orders, lane 1; re-probe only
 *      as an occasional audit) — but a BOUNDED openOrders probe
 *      (default 200 wallets with positions) feeds the positions
 *      file's stopLoss block, so the probe stays fresh every cycle
 *      without blowing the 10-min budget.
 *   3. AGGREGATE — leverage histogram (cross/isolated x value buckets,
 *      global + byCoin), liquidationPx in §5 relative distPct bands
 *      (1pp steps -30%..+30% + overflow), markPrices from allMids;
 *      PLUS raw real positions (top 12 coins by sampled notional,
 *      only positions with a finite liquidationPx) and a BTC
 *      24 h band history (144 x 10-min entries) for the positions file.
 *   4. WRITE — both outputs built fully in memory first, then atomic
 *      (temp file + rename) each. A failed run exits non-zero
 *      WITHOUT touching either previous good file; the engine's
 *      staleness rule (schema §7) then applies naturally.
 *
 * No new dependencies — plain Node 18+ fetch. No wallet addresses, no
 * per-wallet data, no raw position lists in the output (aggregates only).
 *
 * Usage:
 *   node scripts/hyperliquid-sampler.mjs [--cap 5000] [--conc 3]
 *     [--out data/hyperliquid-leverage.json]
 *     [--positions-out data/hyperliquid-positions.json] [--no-positions]
 *     [--sl-probe-cap 200]
 *     [--method leaderboard|recentTrades] [--fallback-secs 120]
 * Env overrides: HL_CAP, HL_CONC, HL_OUT, HL_POSITIONS_OUT,
 *   HL_SL_PROBE_CAP, HL_METHOD, HL_TIMEOUT_MS, HL_FALLBACK_SECS.
 *   HL_POSITIONS_OUT="" (empty) disables the positions file.
 *
 * CENSUS MODE (1 Dec 2026, 9 shards — see hyperliquid-leverage.yml):
 *   Shard job:  node scripts/hyperliquid-sampler.mjs --shard N --shards 9
 *                  --fragment-out fragments/shard-N.json [--shard-cap 100]
 *     Downloads the leaderboard, takes every eligible wallet with
 *     index % 9 === N (round-robin, tiers balanced), fetches
 *     clearinghouseState exactly like the single-job mode, and writes a
 *     shard FRAGMENT (raw positions of wallets with positions + counters)
 *     — NO aggregation, NO data/*.json writes. --shard-cap limits the
 *     shard's wallet list (local testing only; production leaves it 0).
 *     The shard job staggers its start (workflow sleeps N*20 s) and the
 *     fetch retries a 429 a SECOND time (5 s backoff) — rate-limit test
 *     1 Dec 2026 (run 46519475860): 42,898 wallets, 99.91% ok, 166x 429
 *     (0.39%), 38 wallets lost (0.09%), no hard limit.
 *   Merge job:  node scripts/hyperliquid-sampler.mjs --from-fragments fragments
 *     Reconstructs the full wallet set from the fragments and runs the
 *     SAME aggregation / probe / build / atomic-write path as the
 *     single-job mode (one code path — no duplicated aggregation).
 *     method becomes "leaderboard-census"; sample.shards records
 *     per-shard coverage (present/missing/rateLimitEvents). Requires
 *     >= HL_MIN_SHARDS (default 5) fragments and walletsOk >=
 *     HL_MIN_OK_PCT (default 50)% of the expected coverage, else it
 *     exits non-zero WITHOUT touching the previous good files.
 * Env: HL_SHARD_INDEX, HL_SHARD_COUNT, HL_FRAGMENT_OUT,
 *   HL_FROM_FRAGMENTS, HL_SHARD_CAP, HL_MIN_SHARDS, HL_MIN_OK_PCT.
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

// Round to 6 significant digits: trims the API's 10+ decimal tail
// (e.g. liqPx "39688.2829595192" -> 39688.3) while keeping full relative
// precision for low-price coins (0.04567 stays 0.04567 — a fixed 2dp
// rounding would destroy it). Used for liqPx/entryPx in the positions file.
function roundSig(x, sig = 6) {
  if (!Number.isFinite(x) || x === 0) return x;
  const m = Math.pow(10, sig - 1 - Math.floor(Math.log10(Math.abs(x))));
  return Math.round(x * m) / m;
}

// History band key: integer floor(distPct), range -30..30;
// below -> "-31", above -> "31" (positions-schema §3).
function historyBandKey(distPct) {
  if (distPct < -30) return '-31';
  if (distPct > 30) return '31';
  return String(Math.floor(distPct));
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

// Retry once with 2 s backoff on 429 / 5xx / network error — PLUS a
// SECOND retry (5 s backoff) ONLY for 429 (census sharding, 1 Dec 2026:
// the global throttle burst at ~90 s of aggregate load is short-lived,
// so a longer second backoff recovers most of the wallets the first
// retry missed). Every 429 RESPONSE is counted in rateLimitEvents.
async function hlInfoRetry(payload, timeoutMs, stats) {
  const r1 = await hlInfo(payload, timeoutMs);
  if (r1.status === 200) return { ...r1, retries: 0 };
  if (r1.status === 429) stats.rateLimitEvents++;
  await sleep(2000);
  const r2 = await hlInfo(payload, timeoutMs);
  if (r2.status === 429) {
    stats.rateLimitEvents++;
    await sleep(5000);
    const r3 = await hlInfo(payload, timeoutMs);
    if (r3.status === 429) stats.rateLimitEvents++;
    return { ...r3, retries: 2 };
  }
  return { ...r2, retries: 1 };
}

function parseArgs(argv) {
  const env = (k, d) => (process.env[k] !== undefined && process.env[k] !== '' ? process.env[k] : d);
  const o = {
    cap: Number(env('HL_CAP', 5000)),
    conc: Number(env('HL_CONC', 3)),
    out: env('HL_OUT', 'data/hyperliquid-leverage.json'),
    positionsOut: env('HL_POSITIONS_OUT', 'data/hyperliquid-positions.json'),
    slProbeCap: Number(env('HL_SL_PROBE_CAP', 200)),
    method: env('HL_METHOD', 'leaderboard'),
    timeoutMs: Number(env('HL_TIMEOUT_MS', 20000)),
    fallbackSecs: Number(env('HL_FALLBACK_SECS', 120)),
    shardIndex: Number(env('HL_SHARD_INDEX', -1)),
    shardCount: Number(env('HL_SHARD_COUNT', 1)),
    fragmentOut: env('HL_FRAGMENT_OUT', ''),
    fromFragments: env('HL_FROM_FRAGMENTS', ''),
    shardCap: Number(env('HL_SHARD_CAP', 0)),
    minShards: Number(env('HL_MIN_SHARDS', 5)),
    minOkPct: Number(env('HL_MIN_OK_PCT', 50)),
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--cap') o.cap = Number(argv[++i]);
    else if (a === '--conc') o.conc = Number(argv[++i]);
    else if (a === '--out') o.out = argv[++i];
    else if (a === '--positions-out') o.positionsOut = argv[++i];
    else if (a === '--no-positions') o.positionsOut = '';
    else if (a === '--sl-probe-cap') o.slProbeCap = Number(argv[++i]);
    else if (a === '--method') o.method = argv[++i];
    else if (a === '--fallback-secs') o.fallbackSecs = Number(argv[++i]);
    else if (a === '--shard') o.shardIndex = Number(argv[++i]);
    else if (a === '--shards') o.shardCount = Number(argv[++i]);
    else if (a === '--fragment-out') o.fragmentOut = argv[++i];
    else if (a === '--from-fragments') o.fromFragments = argv[++i];
    else if (a === '--shard-cap') o.shardCap = Number(argv[++i]);
    else if (a === '--min-shards') o.minShards = Number(argv[++i]);
    else if (a === '--min-ok-pct') o.minOkPct = Number(argv[++i]);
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

// Tier label shared with the shard discovery below (same thresholds as
// discoverLeaderboard's tiers — keep them in sync).
function tierLabel(v) {
  if (v < 1000) return '<$1k';
  if (v < 100000) return '$1k-$100k';
  return '>$100k';
}

// ---------- DISCOVERY: census shard (round-robin over ALL eligible) ----------
// Same leaderboard download as discoverLeaderboard, but NO sampling cap
// and NO stratification: this shard takes every eligible wallet whose
// leaderboard index satisfies i % shardCount === shardIndex. Round-robin
// balances tiers across shards whatever the file's ordering is. NO
// recentTrades fallback here: a fallback would produce a different
// wallet set than the census partition, so a failed download exits
// non-zero and the shard simply contributes no fragment (the merge
// tolerates missing shards). shardCap > 0 slices the shard's list —
// local testing only; production leaves it 0 (full census).
async function discoverLeaderboardShard(shardIndex, shardCount, shardCap, stats) {
  const t0 = Date.now();
  const r = await fetchJson(LEADERBOARD_URL, { timeoutMs: 120000 });
  const secs = (Date.now() - t0) / 1000;
  const rows = Array.isArray(r.json) ? r.json
    : (r.json && Array.isArray(r.json.leaderboardRows) ? r.json.leaderboardRows : null);
  if (r.status !== 200 || !rows) {
    throw new Error(`leaderboard download failed: status=${r.status} raw=${r.raw}`);
  }
  stats.leaderboardRows = rows.length;
  stats.leaderboardDownloadSecs = +secs.toFixed(1);
  const eligible = [];
  for (const row of rows) {
    const v = Number(row.accountValue);
    if (!Number.isFinite(v) || v <= 0) continue;
    const addr = String(row.ethAddress || '').toLowerCase();
    if (!addr) continue;
    eligible.push({ address: addr, tier: tierLabel(v) });
  }
  stats.discoveredAddresses = eligible.length;
  let mine = eligible.filter((_, i) => i % shardCount === shardIndex);
  if (shardCap > 0) mine = mine.slice(0, shardCap);
  console.log(`[discover] shard ${shardIndex}/${shardCount}: leaderboard ${rows.length} rows, ` +
    `${eligible.length} eligible, mine=${mine.length}, download ${secs.toFixed(1)}s`);
  return mine;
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

// ---------- SHARD FRAGMENT (census mode) ----------
// A fragment carries ONLY what the merge needs to reproduce the
// aggregation exactly: per wallet with positions, the position fields
// the aggregation reads (coin, szi, entryPx, liquidationPx,
// leverage.value/type) — same shape/types as the API returns — plus
// per-shard counters. Wallets without positions are NOT listed (they
// contribute nothing to the aggregates); their counts live in the
// stats block. No markPrices here — the merge fetches allMids once.
// A fragment is written atomically, only on shard success.
function buildFragment({ shardIndex, shardCount, sampled, states, stats }) {
  const strataMap = {};
  const wallets = [];
  for (let i = 0; i < sampled.length; i++) {
    const st = states[i];
    const tier = sampled[i].tier;
    const s = strataMap[tier] || (strataMap[tier] = { label: tier, sampled: 0, withPositions: 0 });
    s.sampled++;
    if (!st || !Array.isArray(st.assetPositions)) continue;
    const positions = st.assetPositions.map((ap) => ap.position).filter(Boolean);
    if (!positions.length) continue;
    s.withPositions++;
    wallets.push({
      address: sampled[i].address,
      tier,
      positions: positions.map((p) => ({
        coin: p.coin,
        szi: p.szi,
        entryPx: p.entryPx,
        liquidationPx: p.liquidationPx,
        leverage: p.leverage ? { value: p.leverage.value, type: p.leverage.type } : null,
      })),
    });
  }
  return {
    schemaVersion: 1,
    kind: 'hl-shard-fragment',
    shardIndex, shardCount,
    startedAt: stats.startedAt,
    finishedAt: new Date().toISOString(),
    leaderboardRows: stats.leaderboardRows,
    eligibleAddresses: stats.discoveredAddresses,
    leaderboardDownloadSecs: stats.leaderboardDownloadSecs,
    fetchSecs: stats.fetch.secondsTotal,
    attempted: stats.fetch.walletsAttempted,
    ok: stats.fetch.walletsOk,
    errors: stats.errors,
    retries: stats.retries,
    rateLimitEvents: stats.rateLimitEvents,
    msTotal: stats.fetch.msTotal,
    msMax: stats.fetch.msMax,
    strata: Object.values(strataMap),
    wallets,
  };
}

// Read shard-*.json fragments from a directory (downloaded artifacts).
// Invalid/unreadable files are skipped with a warning; duplicates by
// shardIndex are deduped (first wins); result is sorted by shardIndex
// so the merge order is deterministic. A missing directory = no
// fragments (the caller then fails its min-shards guard).
function loadFragments(dir) {
  let files = [];
  try {
    files = fs.readdirSync(dir)
      .filter((f) => f.startsWith('shard-') && f.endsWith('.json'))
      .sort();
  } catch {
    return [];
  }
  const frags = [];
  for (const f of files) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      if (!j || j.schemaVersion !== 1 || j.kind !== 'hl-shard-fragment' || !Array.isArray(j.wallets)) {
        console.error(`[fragments] skipping invalid ${f}`);
        continue;
      }
      frags.push(j);
    } catch (e) {
      console.error(`[fragments] skipping unreadable ${f}: ${e.message}`);
    }
  }
  const seen = new Set();
  const uniq = [];
  for (const j of frags.sort((a, b) => a.shardIndex - b.shardIndex)) {
    if (seen.has(j.shardIndex)) continue;
    seen.add(j.shardIndex);
    uniq.push(j);
  }
  return uniq;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const shardMode = opts.shardCount > 1;
  const fragmentMode = Boolean(opts.fromFragments);
  if (shardMode && fragmentMode) {
    console.error('[fatal] --shard and --from-fragments are mutually exclusive');
    process.exit(1);
  }
  if (shardMode && (opts.shardIndex < 0 || opts.shardIndex >= opts.shardCount)) {
    console.error(`[fatal] shard index ${opts.shardIndex} out of range for ${opts.shardCount} shards`);
    process.exit(1);
  }
  if (shardMode && !opts.fragmentOut) {
    console.error('[fatal] shard mode requires --fragment-out');
    process.exit(1);
  }
  // startedAt is the merge's own start in normal mode; in fragment mode
  // it is overwritten with the earliest shard's start, so elapsedSecs
  // covers the whole census cycle (shard start -> merge finish).
  let startedAt = new Date().toISOString();
  // states/sampled: fetch results in normal/shard mode, reconstructed
  // from fragments in fragment mode. shardSummary is set only in
  // fragment mode and spread into both outputs' sample blocks.
  let states = null;
  let shardSummary = null;
  const stats = {
    startedAt, cap: opts.cap, concurrency: opts.conc,
    rateLimitEvents: 0, errors: 0, retries: 0,
    discoveredAddresses: 0, leaderboardRows: null, leaderboardDownloadSecs: null,
    discoveryWindowSecs: 0, strata: null,
    fetch: { walletsAttempted: 0, walletsOk: 0, walletsWithPositions: 0, msTotal: 0, msMax: 0, secondsTotal: 0 },
  };

  // ---------- 1. DISCOVERY ----------
  // Three modes: fragment (merge — reconstruct from shard fragments,
  // no discovery/fetch), shard (round-robin census partition), normal
  // (single-job stratified sample, unchanged).
  let sampled;
  let method = opts.method;
  if (fragmentMode) {
    const frags = loadFragments(opts.fromFragments);
    const total = frags.length ? frags[0].shardCount : opts.shardCount;
    if (frags.length < opts.minShards) {
      console.error(`[fatal] only ${frags.length}/${total} shard fragments present (min ${opts.minShards}); leaving previous files untouched`);
      process.exit(1);
    }
    sampled = [];
    states = [];
    const strataMap = {};
    let discovered = 0, lbRows = 0, lbSecs = 0;
    let attempted = 0, ok = 0, errors = 0, retries = 0, rle = 0, msTotal = 0, msMax = 0, fetchSecsMax = 0;
    let earliestStart = null;
    const perShard = [];
    const missing = [];
    for (let s = 0; s < total; s++) {
      const f = frags.find((x) => x.shardIndex === s);
      if (!f) { missing.push(s); continue; }
      perShard.push({
        index: s, attempted: f.attempted, ok: f.ok,
        rateLimitEvents: f.rateLimitEvents, errors: f.errors, fetchSecs: f.fetchSecs,
      });
      discovered = Math.max(discovered, f.eligibleAddresses || 0);
      lbRows = Math.max(lbRows, f.leaderboardRows || 0);
      lbSecs = Math.max(lbSecs, f.leaderboardDownloadSecs || 0);
      attempted += f.attempted; ok += f.ok; errors += f.errors;
      retries += f.retries; rle += f.rateLimitEvents;
      msTotal += f.msTotal || 0; msMax = Math.max(msMax, f.msMax || 0);
      fetchSecsMax = Math.max(fetchSecsMax, f.fetchSecs || 0);
      if (f.startedAt && (!earliestStart || f.startedAt < earliestStart)) earliestStart = f.startedAt;
      for (const st of f.strata || []) {
        const m = strataMap[st.label] || (strataMap[st.label] = { label: st.label, sampled: 0, withPositions: 0 });
        m.sampled += st.sampled;
        // withPositions is NOT summed here: section 3b fills it from the
        // reconstructed sampled/states, exactly like the single-job mode
        // (the fragments' withPositions counts are informational only —
        // summing them AND letting 3b count would double-count).
      }
      for (const w of f.wallets) {
        sampled.push({ address: w.address, tier: w.tier });
        states.push({ assetPositions: w.positions.map((p) => ({ position: p })) });
      }
    }
    stats.discoveredAddresses = discovered;
    stats.leaderboardRows = lbRows;
    stats.leaderboardDownloadSecs = lbSecs;
    stats.strata = Object.values(strataMap);
    stats.fetch.walletsAttempted = attempted;
    stats.fetch.walletsOk = ok;
    stats.fetch.msTotal = msTotal;
    stats.fetch.msMax = msMax;
    stats.fetch.secondsTotal = +fetchSecsMax.toFixed(1);
    stats.errors = errors;
    stats.retries = retries;
    stats.rateLimitEvents = rle;
    stats.sampledTotal = attempted;
    if (earliestStart) startedAt = earliestStart;
    method = 'leaderboard-census';
    shardSummary = { total, present: frags.length, missing, perShard };
    console.log(`[merge] ${frags.length}/${total} shards present (missing: ${missing.join(',') || 'none'}), ` +
      `attempted=${attempted} ok=${ok} rateLimitEvents=${rle} errors=${errors}`);
  } else if (shardMode) {
    try {
      sampled = await discoverLeaderboardShard(opts.shardIndex, opts.shardCount, opts.shardCap, stats);
    } catch (e) {
      console.error(`[fatal] shard discovery failed (${e.message}); no fragment written`);
      process.exit(1);
    }
    method = 'leaderboard-census';
    if (!sampled.length) {
      console.error('[fatal] shard discovery produced 0 addresses; no fragment written');
      process.exit(1);
    }
  } else {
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
  }

  // ---------- 2. FETCH clearinghouseState (skipped in fragment mode) ----------
  // fetchPer100: wall-clock seconds per 100 wallets. In fragment mode
  // the shards fetched in parallel, so it is the SLOWEST shard's time
  // per 100 wallets — the parallel wall time, not a sum.
  let fetchPer100 = null;
  if (fragmentMode) {
    fetchPer100 = stats.fetch.walletsOk
      ? +((stats.fetch.secondsTotal / stats.fetch.walletsOk) * 100).toFixed(1) : null;
  } else {
    console.log(`[fetch] clearinghouseState x${sampled.length} conc=${opts.conc} timeout=${opts.timeoutMs}ms ...`);
    const fetchT0 = Date.now();
    states = new Array(sampled.length).fill(null);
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
    fetchPer100 = stats.fetch.walletsOk
      ? +((fetchSecs / stats.fetch.walletsOk) * 100).toFixed(1) : null;
    console.log(`[fetch] ok=${stats.fetch.walletsOk}/${stats.fetch.walletsAttempted} in ${fetchSecs.toFixed(1)}s ` +
      `(${(stats.fetch.walletsOk / Math.max(fetchSecs, 0.01)).toFixed(2)}/s, avg ${(stats.fetch.msTotal / Math.max(stats.fetch.walletsAttempted, 1)).toFixed(0)}ms, max ${stats.fetch.msMax}ms)`);
    if (shardMode) {
      // Shard job ends here: write the fragment, no aggregation, no
      // data/*.json writes. The merge job does the rest.
      const frag = buildFragment({
        shardIndex: opts.shardIndex, shardCount: opts.shardCount,
        sampled, states, stats,
      });
      const fragPath = path.resolve(opts.fragmentOut);
      fs.mkdirSync(path.dirname(fragPath), { recursive: true });
      const fragTmp = `${fragPath}.tmp.${process.pid}`;
      fs.writeFileSync(fragTmp, JSON.stringify(frag));
      fs.renameSync(fragTmp, fragPath);
      console.log(`[wrote] ${fragPath} (${(fs.statSync(fragPath).size / 1024).toFixed(1)} KB, ` +
        `${frag.wallets.length} wallets with positions)`);
      console.log(JSON.stringify({
        mode: 'shard', shardIndex: opts.shardIndex, shardCount: opts.shardCount,
        attempted: frag.attempted, ok: frag.ok, withPositions: frag.wallets.length,
        rateLimitEvents: frag.rateLimitEvents, errors: frag.errors,
        fetchSecs: frag.fetchSecs,
      }, null, 2));
      return;
    }
  }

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
      withPos.push({ tier: sampled[i].tier, address: sampled[i].address, positions });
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
  // Raw positions for the positions file: only positions with a finite
  // liquidationPx > 0 can liquidate at a defined price. Positions with
  // liquidationPx null (common for low-leverage cross: ~40% in the
  // 30 Nov probe) have no liquidation price and are EXCLUDED, counted
  // in excludedNoLiqPx — the file documents the exclusion, it does not
  // silently pretend those positions do not exist.
  const rawPositions = {}; // coin -> {long: [...], short: [...]}
  let positionsWithLiqPx = 0;
  let excludedNoLiqPx = 0;
  let excludedOther = 0; // no usable entryPx / szi / leverage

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
        // Raw position for the positions file (needs a usable entryPx
        // and leverage too; mark is NOT required here — the entry
        // carries liqPx/entryPx, the engine re-derives distPct).
        if (Number.isFinite(entry) && entry > 0 && Number.isFinite(lv) && lv > 0) {
          positionsWithLiqPx++;
          const rp = rawPositions[p.coin] || (rawPositions[p.coin] = { long: [], short: [], notionalTotal: 0 });
          (szi > 0 ? rp.long : rp.short).push({
            liqPx: roundSig(liq), entryPx: roundSig(entry),
            notionalUsd: +notionalUsd.toFixed(2), lev: lv, margin: type,
          });
          rp.notionalTotal += notionalUsd;
        } else {
          excludedOther++;
        }
      } else {
        excludedNoLiqPx++;
      }
    }
  }

  // Guard: never replace a good file with a near-empty one. Thresholds are
  // absolute in production (cap 5000) but scale down for small test caps.
  // In fragment mode the census guard applies instead: a partial census
  // (missing shards) is still usable, but a merge covering less than
  // minOkPct of its expected wallets — or fewer than 500 positions
  // (the coverage contract's minPositions) — is not.
  let minWalletsOk, minPositions;
  if (fragmentMode) {
    const expected = stats.discoveredAddresses * (shardSummary.present / shardSummary.total);
    minWalletsOk = Math.ceil(expected * (opts.minOkPct / 100));
    minPositions = 500;
  } else {
    minWalletsOk = Math.min(50, Math.max(1, Math.ceil(opts.cap * 0.5)));
    minPositions = Math.min(50, Math.max(1, opts.cap));
  }
  if (stats.fetch.walletsOk < minWalletsOk || positionsTotal < minPositions) {
    console.error(`[fatal] too little usable data (walletsOk=${stats.fetch.walletsOk} < ${minWalletsOk}, positions=${positionsTotal} < ${minPositions}); leaving previous file untouched`);
    process.exit(1);
  }

  // Wallets actually fetched, for the sample blocks. In fragment mode
  // `sampled` holds only the wallets WITH positions (that is all the
  // fragments carry); the attempted total lives in stats.sampledTotal.
  const sampledWalletsForSample = stats.sampledTotal ?? sampled.length;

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

  // ---------- 3c. STOP-LOSS PROBE (bounded, in-cycle audit) ----------
  // A full openOrders fetch over all wallets with positions does NOT fit
  // the 10-min cycle at cap 5000 (~1,000 wallets x ~26 s/100 = ~4.3 min
  // on top of ~5.2 min of clearinghouseState). Probe a bounded prefix
  // (default 200 wallets with positions, ~1 min worst case) and record
  // the coverage honestly (walletsProbed + probedAt). The LEVERAGE
  // file's stopLoss stays zeros by design — the fresh probe lives here,
  // in the positions file, so the leverage output stays byte-identical
  // in shape to before.
  // Probe counters are kept SEPARATE from `stats`: the leverage file's
  // sample.rateLimitEvents/errors must keep their old meaning
  // (clearinghouseState pass only) so its output stays identical in
  // shape. The positions file's sample adds the probe counters on top.
  const probeStats = { rateLimitEvents: 0, errors: 0 };
  async function probeStopLoss() {
    const empty = {
      walletsWithTriggerOrders: 0, triggerOrdersTotal: 0,
      stopLossOrders: 0, takeProfitOrders: 0, otherTriggerOrders: 0,
      distanceBucketsPct: { '0-0.5%': 0, '0.5-1%': 0, '1-2%': 0, '2-5%': 0, '5-10%': 0, '10%+': 0 },
      levels: [], walletsProbed: 0, ordersScanned: 0, probedAt: new Date().toISOString(),
    };
    if (!opts.slProbeCap || opts.slProbeCap <= 0) return empty;
    const candidates = withPos.slice(0, opts.slProbeCap);
    if (!candidates.length) return empty;
    console.log(`[stoploss] probing openOrders x${candidates.length} wallets with positions ...`);
    const t0 = Date.now();
    const buckets = { '0-0.5%': 0, '0.5-1%': 0, '1-2%': 0, '2-5%': 0, '5-10%': 0, '10%+': 0 };
    const bucketOf = (d) => (d < 0.5 ? '0-0.5%' : d < 1 ? '0.5-1%' : d < 2 ? '1-2%' : d < 5 ? '2-5%' : d < 10 ? '5-10%' : '10%+');
    const res = { ...empty, distanceBucketsPct: buckets };
    let probed = 0, scanned = 0, probeErrors = 0;
    const walletsWithTriggers = new Set();
    let qi = 0;
    async function worker() {
      while (qi < candidates.length) {
        const w = candidates[qi++];
        const r = await hlInfoRetry({ type: 'openOrders', user: w.address }, opts.timeoutMs, probeStats);
        if (r.status !== 200 || !Array.isArray(r.json)) { probeErrors++; probeStats.errors++; continue; }
        probed++;
        const orders = r.json;
        scanned += orders.length;
        // Map coin -> open positions of this wallet (usually 1 per coin).
        const posByCoin = {};
        for (const p of w.positions) posByCoin[p.coin] = p;
        for (const o of orders) {
          const isTrigger = o.triggerPx != null || o.orderType === 'Trigger';
          if (!isTrigger) continue;
          res.triggerOrdersTotal++;
          walletsWithTriggers.add(w.address);
          const p = posByCoin[o.coin];
          const triggerPx = Number(o.triggerPx);
          const entryPx = p ? Number(p.entryPx) : NaN;
          // Reduce-only order on the opposite side of the position:
          // side 'A' (ask/sell) reduces a long, 'B' (bid/buy) a short.
          const opposite = p && ((Number(p.szi) > 0 && o.side === 'A') || (Number(p.szi) < 0 && o.side === 'B'));
          const reduceOnly = o.reduceOnly === true;
          if (p && opposite && reduceOnly && Number.isFinite(triggerPx) && Number.isFinite(entryPx) && entryPx > 0) {
            const isLong = Number(p.szi) > 0;
            const distPct = Math.abs(triggerPx - entryPx) / entryPx * 100;
            // SL: trigger between entry and the liquidation side.
            // TP: trigger on the profit side.
            const isSL = isLong ? triggerPx < entryPx : triggerPx > entryPx;
            if (isSL) res.stopLossOrders++; else res.takeProfitOrders++;
            buckets[bucketOf(distPct)]++;
            if (res.levels.length < 200) {
              res.levels.push({ coin: o.coin, triggerPx: roundSig(triggerPx), entryPx: roundSig(entryPx), distancePct: +distPct.toFixed(2) });
            }
          } else {
            res.otherTriggerOrders++;
          }
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(3, candidates.length) }, worker));
    res.walletsWithTriggerOrders = walletsWithTriggers.size;
    res.walletsProbed = probed;
    res.ordersScanned = scanned;
    res.probedAt = new Date().toISOString();
    console.log(`[stoploss] probed=${probed}/${candidates.length} orders=${scanned} ` +
      `triggers=${res.triggerOrdersTotal} SL=${res.stopLossOrders} TP=${res.takeProfitOrders} ` +
      `other=${res.otherTriggerOrders} errors=${probeErrors} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    return res;
  }

  // ---------- 3d. POSITIONS OUTPUT (schema: hyperliquid-positions-schema.md) ----------
  function buildPositionsOutput(stopLoss, generatedAt) {
    // Top 12 coins by sampled with-liq notional (BTC/ETH/SOL always if
    // present), same forced-inclusion trim as the leverage file — but
    // WITHOUT its >=20 thin-sample guard: a real position is a real
    // position, even on a thin coin.
    const rankedPos = Object.entries(rawPositions)
      .sort((a, b) => b[1].notionalTotal - a[1].notionalTotal)
      .map(([coin]) => coin);
    const topPos = new Set(rankedPos.slice(0, 12));
    for (const c of ['BTC', 'ETH', 'SOL']) if (rawPositions[c]) topPos.add(c);
    let posCoins = [...topPos];
    if (posCoins.length > 12) {
      const forced = ['BTC', 'ETH', 'SOL'].filter((c) => rawPositions[c]);
      const rest = rankedPos.filter((c) => !forced.includes(c)).slice(0, 12 - forced.length);
      posCoins = [...forced, ...rest];
    }
    const positions = {};
    const posMarkPrices = {};
    let mergedGroups = 0;
    for (const coin of posCoins) {
      const mark = markOf(coin);
      if (mark == null) continue; // engine cannot place liqPx without a mark
      posMarkPrices[coin] = mark;
      positions[coin] = {};
      for (const side of ['long', 'short']) {
        // Merge entries with IDENTICAL (liqPx, margin, lev): same
        // liquidation price + same leverage + same margin = same risk
        // point; sum notional, entryPx = notional-weighted mean.
        // (Exact liqPx duplicates are rare; this is a size safety valve,
        // not a lossy bucketing — nothing is bucketed by range.)
        const groups = new Map();
        for (const e of rawPositions[coin][side]) {
          const k = `${e.liqPx}|${e.margin}|${e.lev}`;
          const g = groups.get(k);
          if (g) {
            g._wEntry += e.entryPx * e.notionalUsd;
            g.notionalUsd += e.notionalUsd;
            mergedGroups++;
          } else {
            groups.set(k, { ...e, _wEntry: e.entryPx * e.notionalUsd });
          }
        }
        positions[coin][side] = [...groups.values()]
          .map((g) => ({
            liqPx: g.liqPx,
            entryPx: roundSig(g._wEntry / g.notionalUsd),
            notionalUsd: +g.notionalUsd.toFixed(2),
            lev: g.lev,
            margin: g.margin,
          }))
          .sort((a, b) => a.liqPx - b.liqPx);
      }
    }

    // History: BTC only (ETH/SOL optional per contract, omitted for
    // size — see schema §4). Read the previous file if present and
    // same schemaVersion, append this cycle, trim to last 144.
    let history = [];
    if (opts.positionsOut) {
      try {
        const prev = JSON.parse(fs.readFileSync(path.resolve(opts.positionsOut), 'utf8'));
        if (prev && prev.schemaVersion === 1 && Array.isArray(prev.history)) {
          history = prev.history.filter((e) => e && Number.isFinite(e.t)).sort((a, b) => a.t - b.t);
        }
      } catch { /* no previous file / unreadable: start fresh */ }
    }
    const btcMark = markOf('BTC');
    if (btcMark != null && rawPositions.BTC) {
      const entry = { t: Math.floor(Date.now() / 1000), markPx: btcMark, long: {}, short: {} };
      for (const side of ['long', 'short']) {
        for (const e of rawPositions.BTC[side]) {
          const k = historyBandKey((e.liqPx - btcMark) / btcMark * 100);
          entry[side][k] = +((entry[side][k] || 0) + e.notionalUsd).toFixed(2);
        }
      }
      history = history.filter((e) => e.t !== entry.t);
      history.push(entry);
      history = history.slice(-144);
    }

    const sampleBlock = {
      discoveredAddresses: stats.discoveredAddresses,
      sampledWallets: sampledWalletsForSample,
      walletsOk: stats.fetch.walletsOk,
      walletsWithPositions: stats.fetch.walletsWithPositions,
      walletsWithPositionsPct: stats.fetch.walletsOk
        ? +(100 * stats.fetch.walletsWithPositions / stats.fetch.walletsOk).toFixed(1) : 0,
      positionsTotal,
      positionsWithLiqPx,
      positionsExcludedNoLiqPx: excludedNoLiqPx,
      positionsExcludedOther: excludedOther,
      totalNotionalUsd: +totalNotional.toFixed(2),
      coins: [...coinsSeen].sort(),
      discoveryWindowSecs: stats.discoveryWindowSecs,
      ...(stats.leaderboardRows != null ? { leaderboardRows: stats.leaderboardRows } : {}),
      ...(stats.leaderboardDownloadSecs != null ? { leaderboardDownloadSecs: stats.leaderboardDownloadSecs } : {}),
      ...(stats.strata ? { strata: stats.strata } : {}),
      rateLimitEvents: stats.rateLimitEvents + probeStats.rateLimitEvents,
      errors: stats.errors + probeStats.errors,
      elapsedSecs,
      fetchSecondsPer100Wallets: fetchPer100,
      ...(shardSummary ? { shards: shardSummary } : {}),
    };
    return {
      schemaVersion: 1,
      generatedAt,
      source: 'hyperliquid-api',
      method,
      sample: sampleBlock,
      markPrices: posMarkPrices,
      positions,
      history,
      stopLoss,
      coverage: {
        minWalletsWithPositions: 100,
        minPositions: 500,
        maxAgeSecs: 1800,
        stale: false,
      },
    };
  }

  // Probe runs BEFORE elapsedSecs is frozen, so the sample's elapsed
  // time covers the whole job including the probe.
  const stopLossFresh = opts.positionsOut ? await probeStopLoss() : null;

  const elapsedSecs = +((Date.now() - new Date(startedAt).getTime()) / 1000).toFixed(1);
  const output = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    source: 'hyperliquid-api',
    method,
    sample: {
      discoveredAddresses: stats.discoveredAddresses,
      sampledWallets: sampledWalletsForSample,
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
      ...(shardSummary ? { shards: shardSummary } : {}),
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

  // ---------- 4. BUILD POSITIONS OUTPUT BEFORE ANY WRITE ----------
  // Both outputs are built fully in memory first: a failure here exits
  // non-zero WITHOUT touching either previous good file.
  let positionsOutput = null;
  if (opts.positionsOut && stopLossFresh) {
    positionsOutput = buildPositionsOutput(stopLossFresh, output.generatedAt);
  }

  // ---------- 5. ATOMIC WRITES (leverage first, then positions) ----------
  const outPath = path.resolve(opts.out);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const tmpPath = `${outPath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(output, null, 2));
  fs.renameSync(tmpPath, outPath);
  console.log(`\n[wrote] ${outPath} (${(fs.statSync(outPath).size / 1024).toFixed(1)} KB)`);
  if (positionsOutput) {
    // Compact JSON for the positions file: raw position lists are the
    // bulk of the bytes; pretty-printing would ~double the size.
    // (Positions file target < 300 KB — see positions-schema §4.)
    const posPath = path.resolve(opts.positionsOut);
    fs.mkdirSync(path.dirname(posPath), { recursive: true });
    const posTmp = `${posPath}.tmp.${process.pid}`;
    fs.writeFileSync(posTmp, JSON.stringify(positionsOutput));
    fs.renameSync(posTmp, posPath);
    const posCoins = Object.keys(positionsOutput.positions);
    const posEntries = posCoins.reduce((n, c) =>
      n + positionsOutput.positions[c].long.length + positionsOutput.positions[c].short.length, 0);
    console.log(`[wrote] ${posPath} (${(fs.statSync(posPath).size / 1024).toFixed(1)} KB, ` +
      `${posEntries} positions in ${posCoins.length} coins, history ${positionsOutput.history.length} entries)`);
  }
  console.log(JSON.stringify({
    method, sampled: sampledWalletsForSample, walletsOk: stats.fetch.walletsOk,
    withPositions: stats.fetch.walletsWithPositions,
    positions: positionsTotal, totalNotionalUsd: +totalNotional.toFixed(0),
    levMedian: median, levMean: mean == null ? null : +mean.toFixed(2),
    cross: crossN, isolated: isoN, liqCoins: Object.keys(liquidationPx),
    elapsedSecs, rateLimitEvents: stats.rateLimitEvents, errors: stats.errors,
  }, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
