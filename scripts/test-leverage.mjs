#!/usr/bin/env node
/* scripts/test-leverage.mjs — tes mix leverage terukur Hyperliquid (lane 3).
 *
 * Mengunci:
 *   1. leverageBucketsToMix: bucket fixture -> mix yang bobotnya = 1,
 *      median 5x + mean ~7,95 (validasi silang vs median 5x / mean 7,98
 *      yang dilaporkan sampler — representasi tepi-bawah bucket).
 *   2. parseHlLeverageData: status ok / thin / stale / invalid sesuai
 *      schema §7 (freshness 30 mnt, ambang 100 wallet / 500 posisi).
 *   3. hlMixForCoin: sampel (global / byCoin >= 20) vs fallback builtin.
 *   4. hlLiqBands: band $ absolut (fixture) + band distPct relatif
 *      (produksi, termasuk overflow) -> harga absolut; thin/stale -> [].
 *   5. buildIntensityGrid({leverageMix}): total dOI SAMA dengan mix
 *      bawaan (hanya distribusi yang pindah), grid mencatat mix-nya,
 *      dan tanpa opts.leverageMix perilaku lama BIT-IDENTIK.
 *
 * Usage: node scripts/test-leverage.mjs (exit 0 = lolos, 1 = gagal).
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const __dirname = dirname(fileURLToPath(import.meta.url));
const E = require(join(__dirname, '..', 'src', 'engines', 'liquidationHeatmap.js'));
const fixture = JSON.parse(readFileSync(join(__dirname, 'hyperliquid-leverage-fixture.json'), 'utf8'));

let failures = 0;
let checks = 0;
function check(name, cond, detail) {
    checks++;
    if (cond) console.log('PASS  ' + name);
    else { failures++; console.log('FAIL  ' + name + (detail != null ? ' — ' + detail : '')); }
}
function approx(a, b, tol) { return Math.abs(a - b) <= tol; }

/* ---------- 1. leverageBucketsToMix (fixture) ---------- */
const sampledMix = E.leverageBucketsToMix(fixture.leverage);
check('mix sampel terbentuk (10 entri tak-nol)', Array.isArray(sampledMix) && sampledMix.length === 10,
    'len=' + (sampledMix && sampledMix.length));
const wSum = sampledMix.reduce((s, m) => s + m.w, 0);
check('bobot mix berjumlah 1', approx(wSum, 1, 1e-9), 'sum=' + wSum);
const w5 = sampledMix.filter((m) => m.lev === 5).reduce((s, m) => s + m.w, 0);
const w10 = sampledMix.filter((m) => m.lev === 10).reduce((s, m) => s + m.w, 0);
const w20 = sampledMix.filter((m) => m.lev === 20).reduce((s, m) => s + m.w, 0);
const w50plus = sampledMix.filter((m) => m.lev >= 50).reduce((s, m) => s + m.w, 0);
check('5x ~27,7% (bucket 5-10x)', approx(w5, 0.2768, 0.001), 'w5=' + w5.toFixed(4));
check('10x ~32,6% (bucket 10-15x)', approx(w10, 0.3257, 0.001), 'w10=' + w10.toFixed(4));
check('20x ~6,1% (bucket 20-25x)', approx(w20, 0.0608, 0.001), 'w20=' + w20.toFixed(4));
check('50x+ ~0% (tidak ada posisi di atas 50x)', w50plus === 0, 'w50+=' + w50plus);
// Validasi silang median/mean vs laporan sampler (median 5x, mean 7,98).
let cum = 0, medianLev = null;
const sorted = sampledMix.slice().sort((a, b) => a.lev - b.lev);
for (const m of sorted) { cum += m.w; if (medianLev == null && cum >= 0.5) medianLev = m.lev; }
const meanLev = sampledMix.reduce((s, m) => s + m.lev * m.w, 0);
check('median mix = 5x (sama dgn laporan sampler)', medianLev === 5, 'median=' + medianLev);
check('mean mix ~7,95 (laporan sampler 7,98)', approx(meanLev, 7.95, 0.05), 'mean=' + meanLev.toFixed(2));
check('bucket rusak -> null', E.leverageBucketsToMix({ buckets: ['1-2x'], cross: [1], isolated: [] }) === null);
check('total nol -> null', E.leverageBucketsToMix({ buckets: ['1-2x'], cross: [0], isolated: [0] }) === null);

/* ---------- 2. parseHlLeverageData ---------- */
const NOW = Date.now();
function freshDoc(overrides) {
    const d = JSON.parse(JSON.stringify(fixture));
    d.generatedAt = new Date(NOW).toISOString();
    d.coverage = { minWalletsWithPositions: 100, minPositions: 500, maxAgeSecs: 1800 };
    delete d._positionsSample;
    delete d._probeStats;
    return Object.assign(d, overrides || {});
}
const fresh = E.parseHlLeverageData(freshDoc(), NOW);
check('fixture segar -> ok', fresh.status === 'ok', 'status=' + fresh.status);
check('ok: mix terisi', Array.isArray(fresh.mix) && fresh.mix.length === 10);
check('ok: sample terbaca (179 wallet / 2171 posisi)',
    fresh.sample.walletsWithPositions === 179 && fresh.sample.positionsTotal === 2171,
    JSON.stringify(fresh.sample));
check('ok: method terbaca', fresh.method === 'recentTrades-discovery', 'method=' + fresh.method);
check('ok: stopLoss 0 order', fresh.stopLoss && fresh.stopLoss.stopLossOrders === 0,
    JSON.stringify(fresh.stopLoss));

const staleDoc = freshDoc();
staleDoc.generatedAt = new Date(NOW - 31 * 60 * 1000).toISOString();
check('31 menit -> stale', E.parseHlLeverageData(staleDoc, NOW).status === 'stale');
const edgeDoc = freshDoc();
edgeDoc.generatedAt = new Date(NOW - 30 * 60 * 1000 + 5000).toISOString();
check('29:55 -> ok (di bawah 30 mnt)', E.parseHlLeverageData(edgeDoc, NOW).status === 'ok');

const thinDoc = freshDoc();
thinDoc.sample.walletsWithPositions = 50;
thinDoc.sample.positionsTotal = 400;
check('50 wallet -> thin', E.parseHlLeverageData(thinDoc, NOW).status === 'thin');
check('thin: mix tetap ter-parse', E.parseHlLeverageData(thinDoc, NOW).mix !== null);

check('doc null -> invalid', E.parseHlLeverageData(null, NOW).status === 'invalid');
check('tanpa leverage -> invalid', E.parseHlLeverageData({ generatedAt: new Date(NOW).toISOString() }, NOW).status === 'invalid');
const noGenDoc = freshDoc();
delete noGenDoc.generatedAt;
check('tanpa generatedAt -> invalid', E.parseHlLeverageData(noGenDoc, NOW).status === 'invalid');

/* ---------- 3. hlMixForCoin ---------- */
check('ok -> sampled', E.hlMixForCoin(fresh, 'BTC').source === 'sampled');
check('thin -> sampled (mix dipakai, liq tidak)',
    E.hlMixForCoin(E.parseHlLeverageData(thinDoc, NOW), 'BTC').source === 'sampled');
check('stale -> builtin', E.hlMixForCoin(E.parseHlLeverageData(staleDoc, NOW), 'BTC').source === 'builtin');
check('invalid -> builtin', E.hlMixForCoin(E.parseHlLeverageData(null, NOW), 'BTC').source === 'builtin');
// byCoin: BTC total 120 -> sampled:BTC; koin total 5 -> global sampled.
const byCoinDoc = freshDoc();
byCoinDoc.leverage.byCoin = {
    BTC: { buckets: fixture.leverage.buckets, cross: [0, 0, 0, 60, 60, 0, 0, 0, 0, 0, 0, 0, 0], isolated: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], total: 120, median: 5, mean: 7.5 },
    TINY: { buckets: fixture.leverage.buckets, cross: [5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], isolated: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], total: 5, median: 1, mean: 1 }
};
const byCoinParsed = E.parseHlLeverageData(byCoinDoc, NOW);
check('byCoin BTC -> sampled:BTC', E.hlMixForCoin(byCoinParsed, 'BTC').source === 'sampled:BTC');
check('byCoin BTC mix = 5x:50% 10x:50%',
    JSON.stringify(E.hlMixForCoin(byCoinParsed, 'BTC').mix) === JSON.stringify([{ lev: 5, w: 0.5 }, { lev: 10, w: 0.5 }]),
    JSON.stringify(E.hlMixForCoin(byCoinParsed, 'BTC').mix));
check('byCoin total<20 -> global sampled', E.hlMixForCoin(byCoinParsed, 'TINY').source === 'sampled');
check('byCoin total 25 (< 50) -> global sampled (noise sampel kecil)',
    E.hlMixForCoin(E.parseHlLeverageData(Object.assign(freshDoc(), { leverage: Object.assign({}, freshDoc().leverage, { byCoin: { BTC: { buckets: fixture.leverage.buckets, cross: [0, 0, 1, 2, 3, 0, 8, 0, 0, 10, 0, 0, 0], isolated: [0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0], total: 25, median: 20, mean: 24.92 } } }) }), NOW), 'BTC').source === 'sampled');
check('koin tak ada di byCoin -> global sampled', E.hlMixForCoin(byCoinParsed, 'ETH').source === 'sampled');

/* ---------- 4. hlLiqBands ---------- */
// Fixture: band $ absolut. BTC long 30 + short 90 = 120 >= 20 -> band ada.
const btcBands = E.hlLiqBands(fresh, 'BTC');
check('fixture BTC -> band terverifikasi ada', btcBands.length > 0, 'n=' + btcBands.length);
const btcLongBand = btcBands.find((b) => b.side === 'long');
check('band long BTC di bawah harga wajar (15rb-60rb)',
    btcLongBand && btcLongBand.price > 10000 && btcLongBand.price < 65000,
    'price=' + (btcLongBand && btcLongBand.price));
check('band membawa notional + count', btcBands.every((b) => b.notionalUsd > 0 && b.count > 0));
// Koin sampel tipis (long+short < 20) -> [].
const thinCoinDoc = freshDoc();
thinCoinDoc.liquidationPx = { BTC: { long: { count: 5, notionalUsd: 1000, bands: [{ lo: 50000, hi: 51000, count: 5, notionalUsd: 1000 }] }, short: { count: 4, notionalUsd: 900, bands: [{ lo: 61000, hi: 62000, count: 4, notionalUsd: 900 }] } } };
check('koin 9 posisi -> [] (guard >= 20)', E.hlLiqBands(E.parseHlLeverageData(thinCoinDoc, NOW), 'BTC').length === 0);
check('thin -> [] (overlay dimatikan)', E.hlLiqBands(E.parseHlLeverageData(thinDoc, NOW), 'BTC').length === 0);
check('stale -> []', E.hlLiqBands(E.parseHlLeverageData(staleDoc, NOW), 'BTC').length === 0);
// Band relatif produksi (mark 60.000) + overflow.
const relDoc = freshDoc();
relDoc.markPrices = { BTC: 60000 };
relDoc.liquidationPx = { BTC: {
    long: { count: 25, notionalUsd: 1700000, bands: [
        { distPctLo: -12, distPctHi: -11, count: 4, notionalUsd: 1000000 },
        { distPctLo: null, distPctHi: -30, count: 2, notionalUsd: 500000 },
        { distPctLo: 30, distPctHi: null, count: 1, notionalUsd: 200000 }
    ] },
    short: { count: 25, notionalUsd: 300000, bands: [
        { distPctLo: 5, distPctHi: 6, count: 3, notionalUsd: 300000 }
    ] }
} };
const relBands = E.hlLiqBands(E.parseHlLeverageData(relDoc, NOW), 'BTC');
check('relatif: 4 band', relBands.length === 4, 'n=' + relBands.length);
const bandAt = (side, price) => relBands.find((b) => b.side === side && approx(b.price, price, 1));
check('relatif: band -12..-11% -> $53.100', !!bandAt('long', 53100));
check('relatif: overflow bawah -> -30,5% -> $41.700', !!bandAt('long', 41700));
check('relatif: overflow atas -> +30,5% -> $78.300', !!bandAt('long', 78300));
check('relatif: band short +5..+6% -> $63.300', !!bandAt('short', 63300));
const noMarkDoc = freshDoc();
noMarkDoc.liquidationPx = relDoc.liquidationPx;
check('relatif tanpa markPrices -> []', E.hlLiqBands(E.parseHlLeverageData(noMarkDoc, NOW), 'BTC').length === 0);

/* ---------- 5. buildIntensityGrid + leverageMix ---------- */
const T0 = 1760000000;
const N = 96;
const candles = [];
const oi = [];
for (let i = 0; i < N; i++) {
    const close = 60000 - i * (2000 / 95);
    candles.push({ time: T0 + i * 900, open: close, high: close + 50, low: close - 50, close, vol: 0 });
    let usd = 1e9;
    if (i >= 10) usd = 1.1e9;
    if (i >= 80) usd = 1.2e9;
    oi.push({ t: T0 + i * 900, usd });
}
const ls = [{ t: T0, longPct: 0.8 }];
const gridBase = E.buildIntensityGrid({ candles, oi, lsRatio: ls });
const gridSampled = E.buildIntensityGrid({ candles, oi, lsRatio: ls, leverageMix: sampledMix });
check('tanpa leverageMix -> mix bawaan', gridBase.leverageMix === E.LEVERAGE_MIX);
check('dengan leverageMix -> mix sampel tercatat', gridSampled.leverageMix === sampledMix);
check('total long SAMA (hanya distribusi pindah)',
    approx(gridSampled.totals.longUsd, gridBase.totals.longUsd, 1),
    'base=' + gridBase.totals.longUsd + ' sampled=' + gridSampled.totals.longUsd);
check('total short SAMA', approx(gridSampled.totals.shortUsd, gridBase.totals.shortUsd, 1));
check('maxIntensity BERUBAH dgn mix sampel (klaster pindah)',
    Math.abs(gridSampled.maxIntensity - gridBase.maxIntensity) > 1,
    'base=' + gridBase.maxIntensity + ' sampled=' + gridSampled.maxIntensity);
check('maxIntensity bawaan tetap 16 jt (kunci test-sweep)',
    Math.abs(gridBase.maxIntensity - 16e6) < 1, 'max=' + gridBase.maxIntensity);

/* ---------- 6. File produksi live (bila ada di tree) ---------- */
// Guarded: file ditulis Actions tiap 10 menit dan bisa basi saat tes
// dijalankan — jadi "sekarang" di-set 60 dtk setelah generatedAt file
// itu sendiri (bukan Date.now()), supaya status 'ok' bisa diuji secara
// deterministik. Bila file tidak ada, bagian ini di-skip (bukan gagal).
import { existsSync } from 'node:fs';
const LIVE_PATH = join(__dirname, '..', 'data', 'hyperliquid-leverage.json');
if (existsSync(LIVE_PATH)) {
    const live = JSON.parse(readFileSync(LIVE_PATH, 'utf8'));
    const liveNow = Date.parse(live.generatedAt) + 60 * 1000;
    const liveParsed = E.parseHlLeverageData(live, liveNow);
    check('LIVE: file produksi ter-parse status ok', liveParsed.status === 'ok', 'status=' + liveParsed.status);
    check('LIVE: method leaderboard-stratified', liveParsed.method === 'leaderboard-stratified', 'method=' + liveParsed.method);
    check('LIVE: mix global bobot = 1',
        approx(liveParsed.mix.reduce((s, m) => s + m.w, 0), 1, 1e-9));
    // Validasi silang median/mean turunan vs laporan sampler di file.
    let lCum = 0, lMed = null;
    for (const m of liveParsed.mix.slice().sort((a, b) => a.lev - b.lev)) { lCum += m.w; if (lMed == null && lCum >= 0.5) lMed = m.lev; }
    const lMean = liveParsed.mix.reduce((s, m) => s + m.lev * m.w, 0);
    check('LIVE: median turunan = median laporan (' + live.leverage.median + 'x)',
        lMed === live.leverage.median, 'turunan=' + lMed);
    check('LIVE: mean turunan ~ mean laporan (' + live.leverage.mean + 'x)',
        approx(lMean, live.leverage.mean, 0.5), 'turunan=' + lMean.toFixed(2));
    check('LIVE: BTC byCoin dipakai chart BTC (total >= 50)',
        E.hlMixForCoin(liveParsed, 'BTC').source === 'sampled:BTC',
        'total=' + (liveParsed.byCoinTotals && liveParsed.byCoinTotals.BTC));
    check('LIVE: band liqPx BTC ter-resolve (relatif + mark)',
        E.hlLiqBands(liveParsed, 'BTC').length > 0,
        'n=' + E.hlLiqBands(liveParsed, 'BTC').length);
    check('LIVE: stopLoss 0 order (keputusan omit SL bertahan)',
        liveParsed.stopLoss && liveParsed.stopLoss.stopLossOrders === 0);
} else {
    console.log('SKIP  bagian 6 (data/hyperliquid-leverage.json belum ada di tree)');
}

console.log('\n' + (failures === 0 ? 'SEMUA TES LOLOS (' + checks + ' checks)' : failures + ' TES GAGAL dari ' + checks));
process.exit(failures === 0 ? 0 : 1);
