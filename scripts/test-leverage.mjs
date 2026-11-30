#!/usr/bin/env node
/* scripts/test-leverage.mjs — tes data posisi nyata Hyperliquid (lane 2,
 * pivot HL-only). NAMA FILE DIPERTAHANKAN (kontrak lane), isinya diganti
 * total: mix leverage / dOI / multi-venue sudah DIHAPUS dari engine,
 * jadi tes lama yang mengunci perilaku itu ikut dihapus — lihat laporan
 * lane 2 (scripts/calibration/hl-only/LANE2-engine.md) untuk alasan
 * tiap penghapusan. Yang dikunci sekarang:
 *
 *   1. parseHlPositionsData dari dokumen turunan fixture
 *      (_positionsSample: 500 posisi mentah nyata): status ok, sample,
 *      method, stopLoss, coins, hitungan posisi valid.
 *   2. Status ok / thin / stale / invalid sesuai coverage §7 (freshness
 *      30 mnt, ambang 100 wallet / 500 posisi).
 *   3. hlCoinCovered: koin ter-cover vs tidak, thin/stale/invalid -> false.
 *   4. buildHlGrid snapshot: posisi -> level liqPx, $ dijumlah per level,
 *      sisi long/short terpisah, di luar jendela digugurkan + dihitung.
 *   5. buildHlGrid histori: band -> harga band -> level (termasuk overflow
 *      "-31"/"31" dan short di sisi "salah"), snapshot kolom paling kanan,
 *      history < 2 entri -> snapshot saja.
 *   6. End-to-end fixture: totals grid BTC = jumlah independen dari
 *      posisi mentah (filter yang sama, ditulis terpisah di tes).
 *   7. File produksi live (bila ada di tree).
 *
 * Usage: node scripts/test-leverage.mjs (exit 0 = lolos, 1 = gagal).
 */
import { createRequire } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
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

/* ---------- adapter: _positionsSample -> dokumen kontrak positions ---------- */
function median(nums) {
    const s = nums.slice().sort((a, b) => a - b);
    return s.length % 2 === 1 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
}
function positionsDocFromFixture() {
    const positions = {};
    const entryByCoin = {};
    for (const p of fixture._positionsSample) {
        const coin = p.coin;
        if (!positions[coin]) positions[coin] = { long: [], short: [] };
        if (!entryByCoin[coin]) entryByCoin[coin] = [];
        entryByCoin[coin].push(Number(p.entryPx));
        const notional = Math.abs(Number(p.szi) * Number(p.entryPx));
        const side = Number(p.szi) > 0 ? 'long' : 'short';
        positions[coin][side].push({ liqPx: Number(p.liquidationPx), entryPx: Number(p.entryPx), notionalUsd: notional });
    }
    const markPrices = {};
    for (const c of Object.keys(entryByCoin)) markPrices[c] = median(entryByCoin[c]);
    return {
        schemaVersion: 1,
        generatedAt: new Date(Date.now()).toISOString(),
        source: 'hyperliquid-api-prototype',
        method: fixture.method,
        sample: JSON.parse(JSON.stringify(fixture.sample)),
        markPrices,
        positions,
        history: {},
        stopLoss: JSON.parse(JSON.stringify(fixture.stopLoss)),
        coverage: { minWalletsWithPositions: 100, minPositions: 500, maxAgeSecs: 1800 }
    };
}
// Hitungan independen (filter terpisah, bukan lewat parser) untuk validasi silang.
function validCount(raw) {
    let n = 0;
    for (const p of raw) {
        if (Number(p.liquidationPx) > 0 && Math.abs(Number(p.szi) * Number(p.entryPx)) > 0) n++;
    }
    return n;
}
const NOW = Date.now();
function freshDoc(overrides) {
    const d = positionsDocFromFixture();
    d.generatedAt = new Date(NOW).toISOString();
    return Object.assign(d, overrides || {});
}

/* ---------- 1. parseHlPositionsData (dokumen turunan fixture) ---------- */
const fresh = E.parseHlPositionsData(freshDoc(), NOW);
check('fixture segar -> ok', fresh.status === 'ok', 'status=' + fresh.status);
check('ok: sample terbaca (179 wallet / 2171 posisi)',
    fresh.sample.walletsWithPositions === 179 && fresh.sample.positionsTotal === 2171,
    JSON.stringify(fresh.sample));
check('ok: method terbaca', fresh.method === 'recentTrades-discovery', 'method=' + fresh.method);
check('ok: stopLoss 0 order', fresh.stopLoss && fresh.stopLoss.stopLossOrders === 0,
    JSON.stringify(fresh.stopLoss));
check('ok: coins mencakup BTC/ETH/SOL',
    fresh.coins.includes('BTC') && fresh.coins.includes('ETH') && fresh.coins.includes('SOL'),
    'coins=' + fresh.coins.slice(0, 5).join(','));
const btcValid = validCount(fixture._positionsSample.filter((p) => p.coin === 'BTC'));
check('ok: posisi BTC valid terhitung (' + btcValid + ')',
    fresh.positions.BTC && fresh.positions.BTC.count === btcValid,
    'count=' + (fresh.positions.BTC && fresh.positions.BTC.count));
check('ok: total posisi valid terhitung (' + validCount(fixture._positionsSample) + ')',
    fresh.validPositions === validCount(fixture._positionsSample),
    'valid=' + fresh.validPositions);
// Deviasi kontrak Lane 1: history flat list dibaca sebagai histori BTC.
const flatDoc = freshDoc();
flatDoc.sample.positionsWithLiqPx = 116;
flatDoc.sample.positionsExcludedNoLiqPx = 83;
flatDoc.history = [
    { t: 1760000000, markPx: 60000, long: { '-2': 16e6 }, short: {} },
    { t: 1760000600, markPx: 58500, long: {}, short: { '2': 4e6 } }
];
const flatParsed = E.parseHlPositionsData(flatDoc, NOW);
check('history flat list (produksi Lane 1) dibaca sebagai histori BTC + field eksklusi diteruskan',
    flatParsed.historyShape === 'flat-btc' && flatParsed.history.BTC && flatParsed.history.BTC.length === 2 &&
    flatParsed.sample.positionsExcludedNoLiqPx === 83 && flatParsed.sample.positionsWithLiqPx === 116,
    'shape=' + flatParsed.historyShape);

/* ---------- 2. Status ok / thin / stale / invalid ---------- */
const staleDoc = freshDoc();
staleDoc.generatedAt = new Date(NOW - 31 * 60 * 1000).toISOString();
check('31 menit -> stale', E.parseHlPositionsData(staleDoc, NOW).status === 'stale');
const edgeDoc = freshDoc();
edgeDoc.generatedAt = new Date(NOW - 30 * 60 * 1000 + 5000).toISOString();
check('29:55 -> ok (di bawah 30 mnt)', E.parseHlPositionsData(edgeDoc, NOW).status === 'ok');

const thinWalletDoc = freshDoc();
thinWalletDoc.sample.walletsWithPositions = 50;
check('50 wallet -> thin', E.parseHlPositionsData(thinWalletDoc, NOW).status === 'thin');
const thinPosDoc = freshDoc();
thinPosDoc.sample.positionsTotal = 400;
check('400 posisi -> thin', E.parseHlPositionsData(thinPosDoc, NOW).status === 'thin');
check('thin: positions tetap ter-parse', E.parseHlPositionsData(thinWalletDoc, NOW).positions !== null);

check('doc null -> invalid', E.parseHlPositionsData(null, NOW).status === 'invalid');
const noPosDoc = freshDoc();
delete noPosDoc.positions;
check('tanpa positions -> invalid', E.parseHlPositionsData(noPosDoc, NOW).status === 'invalid');
const noGenDoc = freshDoc();
delete noGenDoc.generatedAt;
check('tanpa generatedAt -> invalid', E.parseHlPositionsData(noGenDoc, NOW).status === 'invalid');
const noSampleDoc = freshDoc();
delete noSampleDoc.sample;
check('tanpa sample -> invalid', E.parseHlPositionsData(noSampleDoc, NOW).status === 'invalid');
const emptyPosDoc = freshDoc();
emptyPosDoc.positions = {};
check('positions kosong {} -> invalid', E.parseHlPositionsData(emptyPosDoc, NOW).status === 'invalid');
const zeroLiqDoc = freshDoc();
zeroLiqDoc.positions = { BTC: { long: [{ liqPx: 0, notionalUsd: 1000 }], short: [] } };
check('posisi liqPx 0 semua -> invalid', E.parseHlPositionsData(zeroLiqDoc, NOW).status === 'invalid');

/* ---------- 3. hlCoinCovered ---------- */
check('ok BTC -> covered', E.hlCoinCovered(fresh, 'BTC') === true);
check('koin tak ada -> false', E.hlCoinCovered(fresh, 'XYZ') === false);
check('thin -> false', E.hlCoinCovered(E.parseHlPositionsData(thinWalletDoc, NOW), 'BTC') === false);
check('stale -> false', E.hlCoinCovered(E.parseHlPositionsData(staleDoc, NOW), 'BTC') === false);
check('invalid -> false', E.hlCoinCovered(E.parseHlPositionsData(null, NOW), 'BTC') === false);

/* ---------- 4. buildHlGrid snapshot ---------- */
const T0 = 1760000000;
const LO = 50000, HI = 70000;
const snapGrid = E.buildHlGrid({
    coin: 'BTC',
    positions: {
        long: [
            { liqPx: 58000, notionalUsd: 10e6 },
            { liqPx: 58100, notionalUsd: 5e6 },
            { liqPx: 20000, notionalUsd: 7e6 },  // di luar jendela -> gugur
            { liqPx: 0, notionalUsd: 3e6 }       // invalid -> dilewati
        ],
        short: [
            { liqPx: 62000, notionalUsd: 8e6 },
            { liqPx: 62100, notionalUsd: 2e6 }
        ]
    },
    history: [],
    markPrice: 60000, lo: LO, hi: HI, snapshotTime: T0
});
check('snapshot: buckets 1 (kolom snapshot saja)', snapGrid.buckets === 1, 'buckets=' + snapGrid.buckets);
check('snapshot: snapshotOnly true', snapGrid.snapshotOnly === true);
check('snapshot: source hyperliquid-positions', snapGrid.source === 'hyperliquid-positions');
check('snapshot: totals long 15 jt (10+5; di luar jendela + invalid tidak masuk)',
    approx(snapGrid.totals.longUsd, 15e6, 1), 'long=' + snapGrid.totals.longUsd);
check('snapshot: totals short 10 jt', approx(snapGrid.totals.shortUsd, 10e6, 1), 'short=' + snapGrid.totals.shortUsd);
check('snapshot: maxIntensity 15 jt (sel long 58000+58100 satu level)',
    approx(snapGrid.maxIntensity, 15e6, 1), 'max=' + snapGrid.maxIntensity);
function snapCell(price, side) {
    const li = Math.floor((price - LO) / ((HI - LO) / 48));
    const g = side === 'long' ? snapGrid.longGrid : snapGrid.shortGrid;
    return g[li];
}
check('snapshot: sel long 58000 = 15 jt', approx(snapCell(58000, 'long'), 15e6, 1), 'v=' + snapCell(58000, 'long'));
check('snapshot: sel short 62000 = 8 jt', approx(snapCell(62000, 'short'), 8e6, 1), 'v=' + snapCell(62000, 'short'));
check('snapshot: dropped.positions 1 (liqPx 20000 di luar jendela)',
    snapGrid.dropped.positions === 1, JSON.stringify(snapGrid.dropped));
check('snapshot: dropped.positionsUsd 7 jt', approx(snapGrid.dropped.positionsUsd, 7e6, 1));
const snapTop = E.topClusters(snapGrid, 60000, 1);
check('snapshot: top long 15 jt di bawah 60000',
    !!snapTop.find((c) => c.side === 'long' && approx(c.value, 15e6, 1)), JSON.stringify(snapTop));
check('snapshot: top short 8 jt di atas 60000',
    !!snapTop.find((c) => c.side === 'short' && approx(c.value, 8e6, 1)), JSON.stringify(snapTop));
check('snapshot: clusterValueNear long ~58000 = 15 jt',
    approx(E.clusterValueNear(snapGrid, 'long', 58000, 0.01), 15e6, 1));

/* ---------- 5. buildHlGrid histori ---------- */
const histGrid = E.buildHlGrid({
    coin: 'BTC',
    positions: { long: [{ liqPx: 59000, notionalUsd: 1e6 }], short: [] },
    history: [
        { t: T0, markPx: 60000, long: { '-2': 16e6 }, short: {} },
        { t: T0 + 600, markPx: 58500, long: {}, short: { '2': 4e6 } },
        { t: T0 + 1200, markPx: 59000, long: { '-31': 1e6, '31': 2e6 }, short: { '-5': 3e6 } }
    ],
    markPrice: 60000, lo: LO, hi: HI, snapshotTime: T0 + 1800
});
function histCell(bucket, price, side) {
    const li = Math.floor((price - LO) / ((HI - LO) / 48));
    const g = side === 'long' ? histGrid.longGrid : histGrid.shortGrid;
    return g[bucket * 48 + li];
}
check('histori: buckets 4 (3 histori + snapshot)', histGrid.buckets === 4, 'buckets=' + histGrid.buckets);
check('histori: snapshotOnly false', histGrid.snapshotOnly === false);
check('histori: historyEntries 3', histGrid.historyEntries === 3);
check('histori: sel E1 long band -2% (58.800) = 16 jt', approx(histCell(0, 58800, 'long'), 16e6, 1));
check('histori: sel E2 short band +2% (59.670) = 4 jt', approx(histCell(1, 59670, 'short'), 4e6, 1));
check('histori: sel E3 short band -5% (56.050, sisi "salah") = 3 jt', approx(histCell(2, 56050, 'short'), 3e6, 1));
check('histori: dropped.historyCells 2 (overflow +-31% di luar jendela)',
    histGrid.dropped.historyCells === 2, JSON.stringify(histGrid.dropped));
check('histori: dropped.historyUsd 3 jt', approx(histGrid.dropped.historyUsd, 3e6, 1));
check('histori: kolom snapshot paling kanan + sel 1 jt',
    histGrid.times[3] === T0 + 1800 && approx(histCell(3, 59000, 'long'), 1e6, 1),
    'times=' + histGrid.times.join(','));
check('histori: totals long 17 jt (16 histori + 1 snapshot)',
    approx(histGrid.totals.longUsd, 17e6, 1), 'long=' + histGrid.totals.longUsd);
check('histori: totals short 7 jt (4 + 3)',
    approx(histGrid.totals.shortUsd, 7e6, 1), 'short=' + histGrid.totals.shortUsd);
// Klaster mode 'max' (dipakai browser): level long 58.800 muncul di
// kolom 0 (16 jt) DAN kolom snapshot 3 (1 jt, harga 59.000 satu level
// dengan 58.800) — 'sum' memberi 17 jt (posisi yang sama dihitung dua
// kali), 'max' memberi 16 jt (kolom terkuat saja).
const histTopSum = E.topClusters(histGrid, 60000, 1);
const histTopMax = E.topClusters(histGrid, 60000, 1, null, 'max');
check("klaster 'sum' (default) = 17 jt, 'max' = 16 jt (tanpa hitung ganda)",
    approx(histTopSum.find((c) => c.side === 'long').value, 17e6, 1) &&
    approx(histTopMax.find((c) => c.side === 'long').value, 16e6, 1),
    'sum=' + JSON.stringify(histTopSum) + ' max=' + JSON.stringify(histTopMax));
const g1 = E.buildHlGrid({ coin: 'BTC', positions: { long: [{ liqPx: 59000, notionalUsd: 1e6 }], short: [] },
    history: [{ t: T0, markPx: 60000, long: { '-2': 16e6 }, short: {} }],
    markPrice: 60000, lo: LO, hi: HI, snapshotTime: T0 + 600 });
const g0 = E.buildHlGrid({ coin: 'BTC', positions: { long: [{ liqPx: 59000, notionalUsd: 1e6 }], short: [] },
    history: [], markPrice: 60000, lo: LO, hi: HI, snapshotTime: T0 });
check('history < 2 entri -> snapshotOnly (1 entri: 2 kolom; 0 entri: 1 kolom)',
    g1.snapshotOnly === true && g1.buckets === 2 && g0.snapshotOnly === true && g0.buckets === 1,
    'g1=' + g1.buckets + '/' + g1.snapshotOnly + ' g0=' + g0.buckets + '/' + g0.snapshotOnly);

/* ---------- 5b. Band overflow ±31% di DALAM jendela (lane 4, F-05b) ---------- */
// Jendela default mark ±35% (39000–81000): band -31% (41400) dan +31%
// (78600) MASUK grid — inilah kasus produksi Lane 3 (sel $109,75 jt /
// $60,49 jt mematok skala). Aturan lane 4: dolar catch-all TETAP di grid
// + totals, tapi DIKECUALIKAN dari maxIntensity + klaster maks 'max'.
const ovfGrid = E.buildHlGrid({
    coin: 'BTC',
    positions: { long: [{ liqPx: 59000, notionalUsd: 1e6 }], short: [] },
    history: [
        { t: T0, markPx: 60000, long: { '-2': 16e6, '-31': 100e6 }, short: { '31': 50e6 } }
    ],
    markPrice: 60000, snapshotTime: T0 + 600
});
const OVF_LH = (81000 - 39000) / 48; // 875
const ovfLongLevel = Math.floor((41400 - 39000) / OVF_LH); // 2
const ovfShortLevel = Math.floor((78600 - 39000) / OVF_LH); // 45
check('overflow: sel catch-all tetap di grid (long -31% = 100 jt, short +31% = 50 jt)',
    approx(ovfGrid.longGrid[ovfLongLevel], 100e6, 1) &&
    approx(ovfGrid.shortGrid[ovfShortLevel], 50e6, 1),
    'long=' + ovfGrid.longGrid[ovfLongLevel] + ' short=' + ovfGrid.shortGrid[ovfShortLevel]);
check('overflow: maxIntensity 16 jt (bukan 100 jt — catch-all dikecualikan)',
    approx(ovfGrid.maxIntensity, 16e6, 1), 'max=' + ovfGrid.maxIntensity);
check('overflow: maxIntensityOverflow 100 jt (sel catch-all terbesar, terungkap)',
    approx(ovfGrid.maxIntensityOverflow, 100e6, 1), 'maxOv=' + ovfGrid.maxIntensityOverflow);
check('overflow: totals tetap hitung dolar catch-all (long 117 jt, short 50 jt)',
    approx(ovfGrid.totals.longUsd, 117e6, 1) && approx(ovfGrid.totals.shortUsd, 50e6, 1),
    'long=' + ovfGrid.totals.longUsd + ' short=' + ovfGrid.totals.shortUsd);
check('overflow: mask menandai sel catch-all (dan hanya itu)',
    ovfGrid.overflowLong[ovfLongLevel] === 1 && ovfGrid.overflowShort[ovfShortLevel] === 1 &&
    ovfGrid.overflowLong[22] === 0 && ovfGrid.overflowShort[22] === 0,
    'maskLong[2]=' + ovfGrid.overflowLong[ovfLongLevel] + ' maskShort[45]=' + ovfGrid.overflowShort[ovfShortLevel]);
const ovfTopMax = E.topClusters(ovfGrid, 60000, 1, null, 'max');
const ovfTopSum = E.topClusters(ovfGrid, 60000, 1);
check("overflow: klaster 'max' long 16 jt (bukan 100 jt); short 0 (satu-satunya sel short adalah catch-all)",
    approx(ovfTopMax.find((c) => c.side === 'long').value, 16e6, 1) &&
    ovfTopMax.find((c) => c.side === 'short').value === 0,
    'max=' + JSON.stringify(ovfTopMax));
check("overflow: klaster 'sum' (legacy) tetap melihat catch-all (long 100 jt) — perbedaan didokumentasikan",
    approx(ovfTopSum.find((c) => c.side === 'long').value, 100e6, 1),
    'sum=' + JSON.stringify(ovfTopSum));
// sweepGrid: dropped + overflow + maxIntensityOverflow harus bertahan.
const ovfGridDropped = E.buildHlGrid({
    coin: 'BTC',
    positions: { long: [{ liqPx: 59000, notionalUsd: 1e6 }, { liqPx: 20000, notionalUsd: 7e6 }], short: [] },
    history: [
        { t: T0, markPx: 60000, long: { '-2': 16e6, '-31': 100e6 }, short: { '31': 50e6 } }
    ],
    markPrice: 60000, snapshotTime: T0 + 1800
});
const ovfSwept0 = E.sweepGrid(ovfGridDropped, []);
check('overflow+sweep: path kosong menyalin dropped + overflow + maxIntensity',
    ovfSwept0.dropped.positions === 1 && approx(ovfSwept0.dropped.positionsUsd, 7e6, 1) &&
    approx(ovfSwept0.maxIntensity, 16e6, 1) && approx(ovfSwept0.maxIntensityOverflow, 100e6, 1) &&
    ovfSwept0.overflowLong[ovfLongLevel] === 1,
    'dropped=' + JSON.stringify(ovfSwept0.dropped) + ' max=' + ovfSwept0.maxIntensity + ' maxOv=' + ovfSwept0.maxIntensityOverflow);
const ovfSwept1 = E.sweepGrid(ovfGridDropped, [{ t: T0 + 600, lo: 58000, hi: 59000 }]);
check('overflow+sweep: sel nyata 16 jt tersapu -> maxIntensity 1 jt (snapshot), maxIntensityOverflow tetap 100 jt',
    approx(ovfSwept1.maxIntensity, 1e6, 1) && approx(ovfSwept1.maxIntensityOverflow, 100e6, 1) &&
    ovfSwept1.dropped.positions === 1,
    'max=' + ovfSwept1.maxIntensity + ' maxOv=' + ovfSwept1.maxIntensityOverflow + ' dropped=' + JSON.stringify(ovfSwept1.dropped));

/* ---------- 6. End-to-end fixture (BTC) ---------- */
const btcMark = fresh.markPrices.BTC;
const btcGrid = E.buildHlGrid({
    coin: 'BTC', positions: fresh.positions.BTC, history: [],
    markPrice: btcMark, snapshotTime: Math.floor(NOW / 1000)
});
const btcLo = btcMark * 0.65, btcHi = btcMark * 1.35;
let expLong = 0, expShort = 0, expDropped = 0;
for (const p of fixture._positionsSample.filter((x) => x.coin === 'BTC')) {
    const liq = Number(p.liquidationPx);
    const notional = Math.abs(Number(p.szi) * Number(p.entryPx));
    if (!(liq > 0) || !(notional > 0)) continue;
    if (liq >= btcLo && liq < btcHi) {
        if (Number(p.szi) > 0) expLong += notional; else expShort += notional;
    } else expDropped++;
}
check('e2e BTC: grid terbentuk, buckets 1', btcGrid.buckets === 1 && !!btcGrid.longGrid);
check('e2e BTC: totals = jumlah independen in-range',
    approx(btcGrid.totals.longUsd + btcGrid.totals.shortUsd, expLong + expShort, 1),
    'grid=' + (btcGrid.totals.longUsd + btcGrid.totals.shortUsd) + ' exp=' + (expLong + expShort));
check('e2e BTC: totals long = jumlah independen', approx(btcGrid.totals.longUsd, expLong, 1),
    'grid=' + btcGrid.totals.longUsd + ' exp=' + expLong);
check('e2e BTC: dropped.positions = hitungan independen (' + expDropped + ')',
    btcGrid.dropped.positions === expDropped, 'dropped=' + btcGrid.dropped.positions);

/* ---------- 7. File produksi live (bila ada di tree) ---------- */
// Guarded: file ditulis Actions tiap 10 menit dan bisa basi saat tes
// dijalankan — jadi "sekarang" di-set 60 dtk setelah generatedAt file
// itu sendiri (bukan Date.now()), supaya status 'ok' bisa diuji secara
// deterministik. Bila file tidak ada, bagian ini di-skip (bukan gagal).
const LIVE_PATH = join(__dirname, '..', 'data', 'hyperliquid-positions.json');
if (existsSync(LIVE_PATH)) {
    const live = JSON.parse(readFileSync(LIVE_PATH, 'utf8'));
    const liveNow = Date.parse(live.generatedAt) + 60 * 1000;
    const liveParsed = E.parseHlPositionsData(live, liveNow);
    // Status yang DIHARAPKAN dihitung dari angka file itu sendiri (bukan
    // asumsi 'ok'): file produksi bisa thin/stale — yang diuji adalah
    // parser mengambil verdict yang konsisten dengan angkanya.
    const liveSmp = live.sample || {};
    const liveAgeMin = (liveNow - Date.parse(live.generatedAt)) / 60000;
    const liveExpected = (!live.sample || !live.positions) ? 'invalid'
        : (liveAgeMin > 30 ? 'stale'
        : ((liveSmp.walletsWithPositions || 0) < 100 || (liveSmp.positionsTotal || 0) < 500 ? 'thin' : 'ok'));
    check('LIVE: status konsisten dengan angka file (' + liveExpected + ')',
        liveParsed.status === liveExpected, 'status=' + liveParsed.status + ' ' + liveParsed.reason);
    check('LIVE: hlCoinCovered == (status ok && BTC ada)',
        E.hlCoinCovered(liveParsed, 'BTC') === (liveExpected === 'ok' && !!(liveParsed.positions && liveParsed.positions.BTC)));
    const liveGrid = E.buildHlGrid({
        coin: 'BTC', positions: liveParsed.positions.BTC,
        history: (liveParsed.history && liveParsed.history.BTC) || [],
        markPrice: liveParsed.markPrices.BTC,
        snapshotTime: Math.floor(liveParsed.generatedAtMs / 1000)
    });
    check('LIVE: grid BTC terbentuk (buckets >= 1)', liveGrid.buckets >= 1 && !!liveGrid.longGrid,
        'buckets=' + liveGrid.buckets);
    check('LIVE: stopLoss terbaca (angka)',
        liveParsed.stopLoss && Number.isFinite(liveParsed.stopLoss.stopLossOrders),
        JSON.stringify(liveParsed.stopLoss));
} else {
    console.log('SKIP  bagian 7 (data/hyperliquid-positions.json belum ada di tree)');
}

console.log('\n' + (failures === 0 ? 'SEMUA TES LOLOS (' + checks + ' checks)' : failures + ' TES GAGAL dari ' + checks));
process.exit(failures === 0 ? 0 : 1);
