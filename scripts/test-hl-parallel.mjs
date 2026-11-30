#!/usr/bin/env node
/**
 * test-hl-parallel.mjs — TEMPORARY rate-limit probe (1 Dec 2026).
 * DELETE after the test. Izka ordered: prove whether fetching ALL
 * ~43k Hyperliquid wallets in parallel shards hits a rate limit,
 * before deciding on production sharding.
 *
 * Behaviour mirrors the production sampler (scripts/hyperliquid-sampler.mjs)
 * EXACTLY per shard: clearinghouseState per wallet, conc 3 default,
 * 20 s timeout, 1 retry with 2 s backoff on 429/5xx/network error.
 * Difference: NO sampling cap — this shard fetches EVERY eligible
 * leaderboard wallet assigned to it (round-robin split, so tiers are
 * balanced across shards).
 *
 * Writes ONLY a metrics summary (no positions data, no data/*.json).
 * Exit 0 even with fetch errors (errors are the measurement); exit 1
 * only if leaderboard discovery fails outright.
 *
 * Usage: node scripts/test-hl-parallel.mjs
 * Env: HL_SHARD_INDEX (0-based), HL_SHARD_COUNT, HL_CONC (default 3),
 *   HL_TIMEOUT_MS (default 20000),
 *   HL_OUT (default test-result-shard-<idx>.json)
 */

const API = 'https://api.hyperliquid.xyz/info';
const LEADERBOARD_URL = 'https://stats-data.hyperliquid.xyz/Mainnet/leaderboard';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const shardIndex = Number(process.env.HL_SHARD_INDEX || 0);
const shardCount = Number(process.env.HL_SHARD_COUNT || 9);
const conc = Number(process.env.HL_CONC || 3);
const timeoutMs = Number(process.env.HL_TIMEOUT_MS || 20000);
const outFile = process.env.HL_OUT || `test-result-shard-${shardIndex}.json`;

async function fetchJson(url, { method = 'GET', body = null, timeoutMs: tmo = 20000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), tmo);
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

async function hlInfo(payload) {
  return fetchJson(API, { method: 'POST', body: payload, timeoutMs });
}

// Same retry policy as production: ONE retry, 2 s backoff, on 429/5xx/ERR.
// Every 429 RESPONSE is counted in stats.rateLimitEvents, and the
// timestamp of the first one is recorded (elapsed seconds into fetch).
async function hlInfoRetry(payload, stats) {
  const elapsed = () => (Date.now() - stats._fetchT0) / 1000;
  const note429 = () => {
    stats.rateLimitEvents++;
    if (stats.first429AtSecs == null) stats.first429AtSecs = +elapsed().toFixed(1);
    if (stats.first429Samples.length < 10) stats.first429Samples.push(+elapsed().toFixed(1));
  };
  const r1 = await hlInfo(payload);
  if (r1.status === 200) return { ...r1, retries: 0 };
  if (r1.status === 429) note429();
  await sleep(2000);
  const r2 = await hlInfo(payload);
  if (r2.status === 429) note429();
  return { ...r2, retries: 1 };
}

async function main() {
  const startedAt = new Date().toISOString();
  const stats = {
    test: 'hl-parallel-rate-limit',
    shardIndex, shardCount, concurrency: conc, timeoutMs,
    startedAt,
    leaderboardRows: null,
    eligibleAddresses: 0,
    shardWallets: 0,
    attempted: 0,
    ok200: 0,
    err429Final: 0,
    err5xx: 0,
    errTimeout: 0,
    errOther: 0,
    rateLimitEvents: 0,
    retries: 0,
    first429AtSecs: null,
    first429Samples: [],
    msTotal: 0,
    msMax: 0,
    fetchSecs: null,
    walletsPerSec: null,
    finishedAt: null,
  };

  // ---------- DISCOVERY ----------
  console.log(`[shard ${shardIndex}/${shardCount}] downloading leaderboard ...`);
  const dlT0 = Date.now();
  const r = await fetchJson(LEADERBOARD_URL, { timeoutMs: 120000 });
  const rows = Array.isArray(r.json) ? r.json
    : (r.json && Array.isArray(r.json.leaderboardRows) ? r.json.leaderboardRows : null);
  if (r.status !== 200 || !rows) {
    console.error(`[fatal] leaderboard download failed: status=${r.status} raw=${r.raw}`);
    process.exit(1);
  }
  stats.leaderboardRows = rows.length;
  const eligible = [];
  for (const row of rows) {
    const v = Number(row.accountValue);
    if (!Number.isFinite(v) || v <= 0) continue;
    const addr = String(row.ethAddress || '').toLowerCase();
    if (addr) eligible.push(addr);
  }
  stats.eligibleAddresses = eligible.length;
  // Round-robin split: tiers balanced across shards.
  const mine = eligible.filter((_, i) => i % shardCount === shardIndex);
  stats.shardWallets = mine.length;
  console.log(`[shard ${shardIndex}/${shardCount}] leaderboard: ${rows.length} rows, ` +
    `${eligible.length} eligible, mine=${mine.length}, download ${((Date.now() - dlT0) / 1000).toFixed(1)}s`);

  // ---------- FETCH ----------
  console.log(`[shard ${shardIndex}/${shardCount}] clearinghouseState x${mine.length} conc=${conc} ...`);
  const fetchT0 = Date.now();
  stats._fetchT0 = fetchT0;
  const elapsed = () => (Date.now() - fetchT0) / 1000;
  let idx = 0;
  async function worker() {
    while (idx < mine.length) {
      const i = idx++;
      const res = await hlInfoRetry({ type: 'clearinghouseState', user: mine[i] }, stats);
      stats.attempted++;
      if (res.retries) stats.retries += res.retries;
      if (res.status === 200 && res.json) {
        stats.ok200++;
      } else if (res.status === 429) {
        // Wallet that ended 429 even after the one retry (429 responses
        // themselves are counted in rateLimitEvents inside hlInfoRetry).
        stats.err429Final++;
      } else if (typeof res.status === 'number' && res.status >= 500) {
        stats.err5xx++;
      } else if (res.status === 'ERR') {
        stats.errTimeout++;
      } else {
        stats.errOther++;
      }
      stats.msTotal += res.ms;
      if (res.ms > stats.msMax) stats.msMax = res.ms;
      if (stats.attempted % 500 === 0) {
        console.log(`[shard ${shardIndex}] ${stats.attempted}/${mine.length} ` +
          `ok=${stats.ok200} 429ev=${stats.rateLimitEvents} err5xx=${stats.err5xx} ` +
          `timeout=${stats.errTimeout} other=${stats.errOther} elapsed=${elapsed().toFixed(0)}s`);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(conc, mine.length) }, worker));
  const fetchSecs = elapsed();
  stats.fetchSecs = +fetchSecs.toFixed(1);
  stats.walletsPerSec = +(stats.ok200 / Math.max(fetchSecs, 0.01)).toFixed(2);
  stats.finishedAt = new Date().toISOString();

  const summary = { ...stats };
  const fs = await import('node:fs');
  fs.writeFileSync(outFile, JSON.stringify(summary, null, 2));
  console.log(`[shard ${shardIndex}] DONE ok=${stats.ok200}/${stats.attempted} ` +
    `in ${fetchSecs.toFixed(1)}s (${stats.walletsPerSec}/s) ` +
    `429events=${stats.rateLimitEvents} 5xx=${stats.err5xx} timeout=${stats.errTimeout} ` +
    `other=${stats.errOther} first429At=${stats.first429AtSecs}`);
  console.log(`TEST_SUMMARY_JSON ${JSON.stringify(summary)}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
