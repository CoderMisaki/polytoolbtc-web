#!/usr/bin/env node
/* scripts/calibration/derive-sampled-mix.mjs — turunkan mix leverage
 * TERUKUR dari file data Hyperliquid lewat fungsi engine yang SAMA dengan
 * yang dipakai browser (leverageBucketsToMix) — single source of truth,
 * bukan salinan angka manual.
 *
 * Default: data/hyperliquid-leverage.json (produksi, leaderboard-
 * stratified, ditulis Actions tiap 10 menit). --src <path> untuk memakai
 * file lain (mis. scripts/hyperliquid-leverage-fixture.json — sampel
 * recentTrades lane 1, HANYA untuk perbandingan; angka fixture BUKAN
 * angka produksi).
 *
 * Output:
 *   scripts/calibration/sampled-mix.json     — mix GLOBAL sampel
 *   scripts/calibration/sampled-mix-btc.json — mix byCoin BTC (yang
 *     dipakai chart BTCUSDT — engine memakai byCoin bila total >= 50)
 * Keduanya {"mix":[{lev,w}...], "mm":0.005, meta{...}} — siap --mix
 * backtest.
 *
 * CATATAN: file produksi berubah tiap 10 menit (sampel berotasi). Mix
 * yang di-derive adalah snapshot saat script dijalankan — catat
 * generatedAt di meta; backtest yang memakai file ini mengukur mix
 * snapshot itu, bukan "mix produksi" yang tetap.
 *
 * Usage: node scripts/calibration/derive-sampled-mix.mjs [--src <path>]
 */
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const __dirname = dirname(fileURLToPath(import.meta.url));
const E = require(join(__dirname, '..', '..', 'src', 'engines', 'liquidationHeatmap.js'));

function argVal(flag) {
    const i = process.argv.indexOf(flag);
    return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}
const SRC = argVal('--src') || join(__dirname, '..', '..', 'data', 'hyperliquid-leverage.json');
const src = JSON.parse(readFileSync(SRC, 'utf8'));

function derive(levObj, label) {
    const mix = E.leverageBucketsToMix(levObj);
    if (!mix) throw new Error('gagal derive mix ' + label + ' dari ' + SRC);
    const mean = mix.reduce((s, m) => s + m.lev * m.w, 0);
    let cum = 0, median = null;
    for (const m of mix.slice().sort((a, b) => a.lev - b.lev)) { cum += m.w; if (median == null && cum >= 0.5) median = m.lev; }
    return {
        mix, mm: 0.005,
        meta: {
            source: SRC.replace(/^.*polytoolbtc-web\//, ''),
            generatedAt: src.generatedAt || null,
            method: src.method || null,
            label,
            sample: src.sample ? {
                walletsWithPositions: src.sample.walletsWithPositions,
                positionsTotal: src.sample.positionsTotal,
            } : null,
            reported: { median: levObj.median ?? null, mean: levObj.mean ?? null, total: levObj.total ?? null },
            derivedMedian: median,
            derivedMean: Number(mean.toFixed(2)),
            note: 'Representasi bucket = tepi bawah (lihat leverageBucketsToMix). Validasi silang: median/mean turunan dicocokkan dengan median/mean laporan sampler di meta.reported.'
        }
    };
}

const globalOut = derive(src.leverage, 'global');
writeFileSync(join(__dirname, 'sampled-mix.json'), JSON.stringify(globalOut, null, 2) + '\n');
console.log('Mix GLOBAL (' + globalOut.mix.length + ' entri, n=' + (src.leverage.total || '?') + ' posisi, ' + (src.method || '?') + '):');
for (const m of globalOut.mix) console.log('  ' + m.lev + 'x: ' + (m.w * 100).toFixed(2) + '%');
console.log('  median turunan ' + globalOut.meta.derivedMedian + 'x (laporan ' + globalOut.meta.reported.median + 'x) | mean turunan ' + globalOut.meta.derivedMean + 'x (laporan ' + globalOut.meta.reported.mean + 'x)');

if (src.leverage.byCoin && src.leverage.byCoin.BTC) {
    const btcOut = derive(src.leverage.byCoin.BTC, 'BTC byCoin');
    writeFileSync(join(__dirname, 'sampled-mix-btc.json'), JSON.stringify(btcOut, null, 2) + '\n');
    console.log('Mix BTC byCoin (' + btcOut.mix.length + ' entri, n=' + (src.leverage.byCoin.BTC.total || '?') + ' posisi):');
    for (const m of btcOut.mix) console.log('  ' + m.lev + 'x: ' + (m.w * 100).toFixed(2) + '%');
    console.log('  median turunan ' + btcOut.meta.derivedMedian + 'x (laporan ' + btcOut.meta.reported.median + 'x) | mean turunan ' + btcOut.meta.derivedMean + 'x (laporan ' + btcOut.meta.reported.mean + 'x)');
}
console.log('Ditulis: scripts/calibration/sampled-mix.json' +
    (src.leverage.byCoin && src.leverage.byCoin.BTC ? ' + sampled-mix-btc.json' : ''));
