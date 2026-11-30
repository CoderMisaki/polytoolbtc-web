#!/usr/bin/env node
/* scripts/test-sweep.mjs — tes sweep expiry (sweepGrid) di inti murni.
 *
 * Skenario sintetis: harga jatuh 60.000 -> 58.000 selama 24 jam (96 bucket
 * 15m). Dua lonjakan OI: bucket 10 (entry ~59.789, longPct 0,8) membentuk
 * klaster long ~58.886 ($16 jt); bucket 80 (entry ~58.316) membentuk
 * klaster short ~59.205 ($4 jt). Harga acuan topClusters = 59.000.
 *
 * Kasus:
 *   A. Path hanya candle 11..20 (harga 59.528..59.818, di antara kedua
 *      level) -> TIDAK ada sel tersapu.
 *   B. Path A + satu entri turun ke 58.800 -> klaster long tersapu
 *      (sel = 0, maxIntensity turun 16 jt -> 4 jt, top long pindah),
 *      klaster short UTUH.
 *   C. Path A + satu entri naik ke 59.250 -> klaster short tersapu,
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

/* ---------- data sintetis ---------- */
const T0 = 1760000000; // detik
const N = 96;
const candles = [];
const oi = [];
for (let i = 0; i < N; i++) {
    const close = 60000 - i * (2000 / 95);
    candles.push({
        time: T0 + i * 900,
        open: close, high: close + 50, low: close - 50, close, vol: 0
    });
    let usd = 1e9;
    if (i >= 10) usd = 1.1e9;
    if (i >= 80) usd = 1.2e9;
    oi.push({ t: T0 + i * 900, usd });
}
const ls = [{ t: T0, longPct: 0.8 }];

const grid = E.buildIntensityGrid({ candles, oi, lsRatio: ls });
check('grid terbentuk (96 bucket, 48 level)', grid.buckets === 96 && grid.levelPrices.length === 48,
    'buckets=' + grid.buckets + ' levels=' + grid.levelPrices.length);
check('maxIntensity awal 16 jt', Math.abs(grid.maxIntensity - 16e6) < 1,
    'max=' + grid.maxIntensity);

function levelIdx(price) {
    let best = 0, bestD = Infinity;
    for (let l = 0; l < grid.levelPrices.length; l++) {
        const d = Math.abs(grid.levelPrices[l] - price);
        if (d < bestD) { bestD = d; best = l; }
    }
    return best;
}
function cellValue(g, bucket, price) {
    const l = levelIdx(price);
    return { long: g.longGrid[bucket * 48 + l], short: g.shortGrid[bucket * 48 + l], level: l };
}

const LONG_PX = 58886, SHORT_PX = 59205, REF_PX = 59000;
const top0 = E.topClusters(grid, REF_PX, 1);
const topLong0 = top0.find((c) => c.side === 'long');
const topShort0 = top0.find((c) => c.side === 'short');
check('top long awal ~58.886 ($16 jt)', !!topLong0 && Math.abs(topLong0.price - LONG_PX) < 60 && Math.abs(topLong0.value - 16e6) < 1,
    JSON.stringify(topLong0));
check('top short awal ~59.205 ($4 jt)', !!topShort0 && Math.abs(topShort0.price - SHORT_PX) < 60 && Math.abs(topShort0.value - 4e6) < 1,
    JSON.stringify(topShort0));

const longCell0 = cellValue(grid, 10, LONG_PX);
const shortCell0 = cellValue(grid, 80, SHORT_PX);
check('sel long bucket 10 terisi 16 jt', Math.abs(longCell0.long - 16e6) < 1, 'v=' + longCell0.long);
check('sel short bucket 80 terisi 4 jt', Math.abs(shortCell0.short - 4e6) < 1, 'v=' + shortCell0.short);

/* ---------- path A: tidak ada sapuan ---------- */
const pathA = candles.slice(11, 21).map((c) => ({ t: c.time, lo: c.low, hi: c.high }));
const sweptA = E.sweepGrid(grid, pathA);
check('A: 0 sel tersapu', sweptA.swept === 0, 'swept=' + sweptA.swept);
check('A: maxIntensity tetap 16 jt', Math.abs(sweptA.maxIntensity - 16e6) < 1, 'max=' + sweptA.maxIntensity);
check('A: sel long tetap 16 jt', Math.abs(cellValue(sweptA, 10, LONG_PX).long - 16e6) < 1);
check('A: sel short tetap 4 jt', Math.abs(cellValue(sweptA, 80, SHORT_PX).short - 4e6) < 1);

/* ---------- path B: sapu long ---------- */
const pathB = pathA.concat([{ t: T0 + 21 * 900, lo: 58800, hi: 58850 }]);
const sweptB = E.sweepGrid(grid, pathB);
check('B: ada sel tersapu', sweptB.swept > 0, 'swept=' + sweptB.swept);
check('B: sel long bucket 10 = 0', cellValue(sweptB, 10, LONG_PX).long === 0,
    'v=' + cellValue(sweptB, 10, LONG_PX).long);
check('B: sel short bucket 80 UTUH (4 jt)', Math.abs(cellValue(sweptB, 80, SHORT_PX).short - 4e6) < 1,
    'v=' + cellValue(sweptB, 80, SHORT_PX).short);
check('B: maxIntensity turun ke 4 jt', Math.abs(sweptB.maxIntensity - 4e6) < 1, 'max=' + sweptB.maxIntensity);
const topB = E.topClusters(sweptB, REF_PX, 1).find((c) => c.side === 'long');
check('B: top long pindah dari 58.886', !!topB && Math.abs(topB.price - LONG_PX) > 100,
    JSON.stringify(topB));

/* ---------- path C: sapu short ---------- */
const pathC = pathA.concat([{ t: T0 + 81 * 900, lo: 59200, hi: 59250 }]);
const sweptC = E.sweepGrid(grid, pathC);
check('C: ada sel tersapu', sweptC.swept > 0, 'swept=' + sweptC.swept);
check('C: sel short bucket 80 = 0', cellValue(sweptC, 80, SHORT_PX).short === 0,
    'v=' + cellValue(sweptC, 80, SHORT_PX).short);
check('C: sel long bucket 10 UTUH (16 jt)', Math.abs(cellValue(sweptC, 10, LONG_PX).long - 16e6) < 1,
    'v=' + cellValue(sweptC, 10, LONG_PX).long);
check('C: maxIntensity tetap 16 jt', Math.abs(sweptC.maxIntensity - 16e6) < 1, 'max=' + sweptC.maxIntensity);
const topC = E.topClusters(sweptC, REF_PX, 1).find((c) => c.side === 'short');
check('C: top short pindah dari 59.205', !!topC && Math.abs(topC.price - SHORT_PX) > 100,
    JSON.stringify(topC));

/* ---------- D: grid asli tidak dimutasi ---------- */
check('D: grid asli utuh (sel long 16 jt)', Math.abs(cellValue(grid, 10, LONG_PX).long - 16e6) < 1);
check('D: grid asli utuh (max 16 jt)', Math.abs(grid.maxIntensity - 16e6) < 1);

console.log(failures === 0 ? '\nSEMUA TES LOLOS' : '\n' + failures + ' TES GAGAL');
process.exit(failures === 0 ? 0 : 1);
