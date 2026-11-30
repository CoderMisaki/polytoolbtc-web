#!/usr/bin/env node
/* scripts/test-sweep.mjs — tes sweep expiry (sweepGrid) di inti murni,
 * di atas grid POSISI NYATA Hyperliquid (buildHlGrid, pivot HL-only).
 *
 * Skenario sintetis: mark ~60.000. Dua entri histori (10 mnt):
 *   H1 (bucket 0): mark 60.000, band long -2% -> harga band 58.800 ($16 jt)
 *   H2 (bucket 1): mark 58.500, band short +2% -> harga band 59.670 ($4 jt)
 * Kolom snapshot (bucket 2) kosong. Harga acuan topClusters = 59.000.
 * Level grid: lo 50.000 / hi 70.000, 48 level (tinggi level 416,67) —
 * level tengah 58.800 = 58.958, level tengah 59.670 = 59.792.
 *
 * Kasus (struktur sama seperti tes model lama):
 *   A. Path hanya entri di antara kedua level -> TIDAK ada sel tersapu.
 *   B. Path A + satu entri turun ke 58.800 -> klaster long tersapu
 *      (sel = 0, maxIntensity turun 16 jt -> 4 jt, top long pindah),
 *      klaster short UTUH.
 *   C. Path A + satu entri naik ke 59.850 -> klaster short tersapu,
 *      klaster long UTUH.
 *   D. Grid asli tidak dimutasi oleh sweep.
 *
 * Usage: node scripts/test-sweep.mjs (exit 0 = lolos, 1 = gagal).
 */
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const __dirname = dirname(fileURLToPath(import.meta.url));
const E = require(join(__dirname, '..', 'src/engines/liquidationHeatmap.js'));

let failures = 0;
function check(name, cond, detail) {
    if (cond) console.log('PASS  ' + name);
    else { failures++; console.log('FAIL  ' + name + (detail != null ? ' — ' + detail : '')); }
}

/* ---------- grid posisi nyata ---------- */
const T0 = 1760000000; // detik
const LO = 50000, HI = 70000, LEVELS = 48;
const LH = (HI - LO) / LEVELS; // 416,67
function levelCenter(price) {
    const li = Math.floor((price - LO) / LH);
    return LO + (li + 0.5) * LH;
}
function levelIdx(price) {
    return Math.floor((price - LO) / LH);
}
const history = [
    { t: T0 + 10 * 600, markPx: 60000, long: { '-2': 16e6 }, short: {} },
    { t: T0 + 80 * 600, markPx: 58500, long: {}, short: { '2': 4e6 } }
];
const grid = E.buildHlGrid({
    coin: 'BTC',
    positions: { long: [], short: [] },
    history,
    markPrice: 60000, lo: LO, hi: HI,
    snapshotTime: T0 + 95 * 600
});
check('grid terbentuk (3 bucket, 48 level)', grid.buckets === 3 && grid.levelPrices.length === 48,
    'buckets=' + grid.buckets + ' levels=' + grid.levelPrices.length);
check('maxIntensity awal 16 jt', Math.abs(grid.maxIntensity - 16e6) < 1,
    'max=' + grid.maxIntensity);

function cellValue(g, bucket, price) {
    const l = levelIdx(price);
    return { long: g.longGrid[bucket * 48 + l], short: g.shortGrid[bucket * 48 + l], level: l };
}

const LONG_BAND_PX = 58800, SHORT_BAND_PX = 59670, REF_PX = 59000;
const top0 = E.topClusters(grid, REF_PX, 1);
const topLong0 = top0.find((c) => c.side === 'long');
const topShort0 = top0.find((c) => c.side === 'short');
check('top long awal ~58.958 ($16 jt)', !!topLong0 && Math.abs(topLong0.price - levelCenter(LONG_BAND_PX)) < 1 && Math.abs(topLong0.value - 16e6) < 1,
    JSON.stringify(topLong0));
check('top short awal ~59.792 ($4 jt)', !!topShort0 && Math.abs(topShort0.price - levelCenter(SHORT_BAND_PX)) < 1 && Math.abs(topShort0.value - 4e6) < 1,
    JSON.stringify(topShort0));

const longCell0 = cellValue(grid, 0, LONG_BAND_PX);
const shortCell0 = cellValue(grid, 1, SHORT_BAND_PX);
check('sel long bucket 0 terisi 16 jt', Math.abs(longCell0.long - 16e6) < 1, 'v=' + longCell0.long);
check('sel short bucket 1 terisi 4 jt', Math.abs(shortCell0.short - 4e6) < 1, 'v=' + shortCell0.short);

/* ---------- path A: tidak ada sapuan ---------- */
// Harga 59.100..59.300: di atas level long (58.958) dan di bawah level short (59.792).
const pathA = [];
for (let i = 11; i <= 20; i++) pathA.push({ t: T0 + i * 600, lo: 59100, hi: 59300 });
const sweptA = E.sweepGrid(grid, pathA);
check('A: 0 sel tersapu', sweptA.swept === 0, 'swept=' + sweptA.swept);
check('A: maxIntensity tetap 16 jt', Math.abs(sweptA.maxIntensity - 16e6) < 1, 'max=' + sweptA.maxIntensity);
check('A: sel long tetap 16 jt', Math.abs(cellValue(sweptA, 0, LONG_BAND_PX).long - 16e6) < 1);
check('A: sel short tetap 4 jt', Math.abs(cellValue(sweptA, 1, SHORT_BAND_PX).short - 4e6) < 1);

/* ---------- path B: sapu long ---------- */
const pathB = pathA.concat([{ t: T0 + 21 * 600, lo: 58800, hi: 58850 }]);
const sweptB = E.sweepGrid(grid, pathB);
check('B: ada sel tersapu', sweptB.swept > 0, 'swept=' + sweptB.swept);
check('B: sel long bucket 0 = 0', cellValue(sweptB, 0, LONG_BAND_PX).long === 0,
    'v=' + cellValue(sweptB, 0, LONG_BAND_PX).long);
check('B: sel short bucket 1 UTUH (4 jt)', Math.abs(cellValue(sweptB, 1, SHORT_BAND_PX).short - 4e6) < 1,
    'v=' + cellValue(sweptB, 1, SHORT_BAND_PX).short);
check('B: maxIntensity turun ke 4 jt', Math.abs(sweptB.maxIntensity - 4e6) < 1, 'max=' + sweptB.maxIntensity);
const topB = E.topClusters(sweptB, REF_PX, 1).find((c) => c.side === 'long');
check('B: top long pindah dari 58.958', !topB || Math.abs(topB.price - levelCenter(LONG_BAND_PX)) > 100,
    JSON.stringify(topB));

/* ---------- path C: sapu short ---------- */
const pathC = pathA.concat([{ t: T0 + 81 * 600, lo: 59200, hi: 59850 }]);
const sweptC = E.sweepGrid(grid, pathC);
check('C: ada sel tersapu', sweptC.swept > 0, 'swept=' + sweptC.swept);
check('C: sel short bucket 1 = 0', cellValue(sweptC, 1, SHORT_BAND_PX).short === 0,
    'v=' + cellValue(sweptC, 1, SHORT_BAND_PX).short);
check('C: sel long bucket 0 UTUH (16 jt)', Math.abs(cellValue(sweptC, 0, LONG_BAND_PX).long - 16e6) < 1,
    'v=' + cellValue(sweptC, 0, LONG_BAND_PX).long);
check('C: maxIntensity tetap 16 jt', Math.abs(sweptC.maxIntensity - 16e6) < 1, 'max=' + sweptC.maxIntensity);
const topC = E.topClusters(sweptC, REF_PX, 1).find((c) => c.side === 'short');
check('C: top short pindah dari 59.792', !topC || Math.abs(topC.price - levelCenter(SHORT_BAND_PX)) > 100,
    JSON.stringify(topC));

/* ---------- D: grid asli tidak dimutasi ---------- */
check('D: grid asli utuh (sel long 16 jt)', Math.abs(cellValue(grid, 0, LONG_BAND_PX).long - 16e6) < 1);
check('D: grid asli utuh (max 16 jt)', Math.abs(grid.maxIntensity - 16e6) < 1);

/* ---------- E: sweep mempertahankan dropped + overflow (lane 4, F-05) ---------- */
// Jendela default mark ±35% (39000–81000) supaya band ±31% masuk grid.
const gridE = E.buildHlGrid({
    coin: 'BTC',
    positions: { long: [{ liqPx: 59000, notionalUsd: 1e6 }, { liqPx: 20000, notionalUsd: 7e6 }], short: [] },
    history: [
        { t: T0 + 10 * 600, markPx: 60000, long: { '-2': 16e6, '-31': 100e6 }, short: { '31': 50e6 } }
    ],
    markPrice: 60000, lo: 39000, hi: 81000,
    snapshotTime: T0 + 95 * 600
});
check('E: dropped posisi snapshot tercatat (1 posisi / 7 jt)', gridE.dropped.positions === 1 && Math.abs(gridE.dropped.positionsUsd - 7e6) < 1,
    JSON.stringify(gridE.dropped));
check('E: maxIntensity 16 jt, maxIntensityOverflow 100 jt', Math.abs(gridE.maxIntensity - 16e6) < 1 && Math.abs(gridE.maxIntensityOverflow - 100e6) < 1,
    'max=' + gridE.maxIntensity + ' maxOv=' + gridE.maxIntensityOverflow);
const sweptE0 = E.sweepGrid(gridE, pathA);
check('E: sweep tanpa sapuan mempertahankan dropped + overflow + max',
    sweptE0.dropped.positions === 1 && Math.abs(sweptE0.maxIntensity - 16e6) < 1 &&
    Math.abs(sweptE0.maxIntensityOverflow - 100e6) < 1 && sweptE0.overflowLong[2] === 1,
    'dropped=' + JSON.stringify(sweptE0.dropped) + ' max=' + sweptE0.maxIntensity + ' maxOv=' + sweptE0.maxIntensityOverflow);
const sweptE1 = E.sweepGrid(gridE, [{ t: T0 + 11 * 600, lo: 58000, hi: 59000 }]);
check('E: sapu sel nyata 16 jt -> maxIntensity 1 jt (snapshot), overflow tetap 100 jt, dropped tetap 1',
    Math.abs(sweptE1.maxIntensity - 1e6) < 1 && Math.abs(sweptE1.maxIntensityOverflow - 100e6) < 1 &&
    sweptE1.dropped.positions === 1,
    'max=' + sweptE1.maxIntensity + ' maxOv=' + sweptE1.maxIntensityOverflow + ' dropped=' + JSON.stringify(sweptE1.dropped));

console.log(failures === 0 ? '\nSEMUA TES LOLOS' : '\n' + failures + ' TES GAGAL');
process.exit(failures === 0 ? 0 : 1);
