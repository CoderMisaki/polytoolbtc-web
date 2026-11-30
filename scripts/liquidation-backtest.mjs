#!/usr/bin/env node
/* scripts/liquidation-backtest.mjs — validasi estimator heatmap likuidasi.
 *
 * Dua kriteria hit (keduanya dilaporkan apa adanya):
 *   A. TAPE OKX (likuidasi nyata, eksak, TAPI TIPIS): tape publik OKX hanya
 *      ~22 event / ~21 jam dan tidak mencakup semua likuidasi (pernyataan
 *      OKX sendiri). Hit = harga menyapu level (+-0,5%) DAN tape mencatat
 *      likuidasi >= $100 rb dalam +-0,5% dari harga prediksi, 6 jam ke depan.
 *      Dievaluasi hanya pada bucket yang window-nya tertutup penuh oleh tape.
 *   B. PROXY OI-DROP (7 hari penuh, TAPI proksi): likuidasi paksa menurunkan
 *      OI. Hit = harga menyapu level DAN OI turun >= $30 jt dalam 2 jam
 *      setelah sapuan pertama (juga dilaporkan pada ambang $100 jt).
 *      Proksi ini ikut menghitung penutupan sukarela — baca sebagai "level
 *      itu penting", bukan "likuidasi pasti terjadi".
 *
 * Input (Bybit, via SOCKS NL — fapi Binance geo-block dari VM ini):
 *   klines 15m, open-interest 15m, account-ratio 15m (7 hari).
 * Ground truth: OKX /api/v5/public/liquidation-orders (direct).
 *
 * Estimator yang diuji = kode yang SAMA dengan engine browser
 * (src/engines/liquidationHeatmap.js). Baseline: klaster ACAK (seed tetap)
 * dengan prosedur + dedup + kriteria yang IDENTIK.
 *
 * Usage: node scripts/liquidation-backtest.mjs [--data <cache.json>] [--mix <mix.json>] [--out <result.json>] [--cache-out <cache.json>]
 *   --data: pakai snapshot data beku (cache) alih-alih fetch live — untuk
 *     perbandingan before/after yang adil (data IDENTIK).
 *   --mix:  pakai leverage mix lain (JSON: {"mix":[{"lev":5,"w":0.15},...],
 *     "mm":0.005} atau array mix saja). Engine dimuat via
 *     scripts/engine-variant.mjs (tukar in-memory, file engine tak disentuh).
 *   --out:  tulis hasil ke path lain (default
 *     scripts/liquidation-backtest-result.json).
 *   --cache-out: tulis data mentah hasil fetch ke cache (untuk dibekukan).
 * Output: scripts/liquidation-backtest-result.json + ringkasan stdout.
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { loadEngineVariant, BASE_MIX, BASE_MM } from './engine-variant.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));

function argVal(flag) {
    const i = process.argv.indexOf(flag);
    return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}

// Mix override (opsional): --mix <path JSON>. Tanpa flag = mix bawaan engine.
let MIX_USED = BASE_MIX;
let MM_USED = BASE_MM;
const mixPath = argVal('--mix');
if (mixPath) {
    const parsed = JSON.parse(readFileSync(mixPath, 'utf8'));
    const arr = Array.isArray(parsed) ? parsed : parsed.mix;
    if (!Array.isArray(arr)) throw new Error('--mix: JSON harus array mix atau {"mix":[...],"mm":...}');
    MIX_USED = arr;
    if (parsed && parsed.mm != null) MM_USED = parsed.mm;
}
const ENGINE = loadEngineVariant({ mix: MIX_USED, mm: MM_USED });

const SOCKS = '127.0.0.1:11083';
const SYMBOL = 'BTCUSDT';
const DAY_MS = 24 * 3600 * 1000;
const BUCKET_S = 15 * 60;
const FORWARD_S = 6 * 3600;
const TOL_PCT = 0.005;
const HIT_MIN_USD = 100000;
const OI_DROP_USD = 30000000;
const OI_DROP_USD_STRICT = 100000000;

function curlJson(url, useSocks) {
    const args = ['-s', '-m', '30'];
    if (useSocks) args.push('--socks5-hostname', SOCKS);
    args.push(url);
    const out = execFileSync('curl', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return JSON.parse(out);
}

function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
}

/* ---------------- fetch Bybit (via SOCKS) ---------------- */

async function fetchBybitKlines(days) {
    const end = Date.now();
    const start = end - days * DAY_MS;
    const url = `https://api.bybit.com/v5/market/kline?category=linear&symbol=${SYMBOL}&interval=15&limit=1000&end=${end}`;
    const j = curlJson(url, true);
    if (j.retCode !== 0) throw new Error('bybit kline retCode ' + j.retCode);
    return (j.result.list || [])
        .map((e) => ({
            time: Math.floor(Number(e[0]) / 1000),
            open: Number(e[1]), high: Number(e[2]), low: Number(e[3]),
            close: Number(e[4]), vol: Number(e[5]) || 0,
        }))
        .filter((c) => c.time * 1000 >= start && Number.isFinite(c.close) && c.close > 0)
        .sort((a, b) => a.time - b.time);
}

async function fetchBybitPaged(path, limit) {
    let out = [];
    let cursor = '';
    for (let page = 0; page < 10; page++) {
        const url = `https://api.bybit.com/v5/market/${path}&limit=${limit}` + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : '');
        const j = curlJson(url, true);
        if (j.retCode !== 0) throw new Error('bybit ' + path + ' retCode ' + j.retCode);
        const list = (j.result && j.result.list) || [];
        out = out.concat(list);
        const next = j.result && j.result.nextPageCursor ? j.result.nextPageCursor : '';
        if (!next || list.length === 0) break;
        cursor = next;
        await sleep(300);
    }
    return out;
}

/* ---------------- fetch OKX liquidations (direct) ---------------- */

async function fetchOkxLiquidations() {
    const url = 'https://www.okx.com/api/v5/public/liquidation-orders?instType=SWAP&uly=BTC-USD&state=filled&limit=100';
    const j = curlJson(url, false);
    if (j.code !== '0') throw new Error('okx liq code ' + j.code);
    const events = [];
    for (const rec of j.data || []) {
        for (const d of rec.details || []) {
            const ts = Number(d.ts || d.time);
            const px = Number(d.bkPx);
            const sz = Number(d.sz);
            if (!Number.isFinite(ts) || !Number.isFinite(px) || px <= 0) continue;
            events.push({
                t: ts,
                price: px,
                side: String(d.posSide || '').toLowerCase() === 'short' ? 'short' : 'long',
                qty: Number.isFinite(sz) ? sz : 0,
                usd: px * (Number.isFinite(sz) ? sz : 0),
            });
        }
    }
    events.sort((a, b) => a.t - b.t);
    return events;
}

/* ---------------- utils ---------------- */

function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
        a |= 0; a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function median(arr) {
    if (arr.length === 0) return null;
    const s = arr.slice().sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/* ---------------- main ---------------- */

async function main() {
    console.log('== Liquidation heatmap backtest ==');
    const dataPath = argVal('--data');
    const cacheOutPath = argVal('--cache-out');
    let candles, oiRaw, lsRaw, liq;
    if (dataPath) {
        console.log('Memakai snapshot data beku: ' + dataPath);
        const cached = JSON.parse(readFileSync(dataPath, 'utf8'));
        candles = cached.candles; oiRaw = cached.oiRaw; lsRaw = cached.lsRaw; liq = cached.liq;
        console.log(`(cache ${cached.fetchedAt || '?'}: klines ${candles.length} | OI ${oiRaw.length} | LS ${lsRaw.length} | OKX liq ${liq.length})`);
    } else {
        console.log('Mengambil data Bybit (7 hari) via SOCKS NL + OKX liquidations (direct)...');
        [candles, oiRaw, lsRaw, liq] = await Promise.all([
            fetchBybitKlines(7),
            fetchBybitPaged('open-interest?category=linear&symbol=BTCUSDT&intervalTime=15min', 200),
            fetchBybitPaged('account-ratio?category=linear&symbol=BTCUSDT&period=15min', 500),
            fetchOkxLiquidations(),
        ]);
        if (cacheOutPath) {
            writeFileSync(cacheOutPath, JSON.stringify({ fetchedAt: new Date().toISOString(), candles, oiRaw, lsRaw, liq }, null, 2));
            console.log('Snapshot data ditulis: ' + cacheOutPath);
        }
    }
    console.log(`klines: ${candles.length} bar | OI rows: ${oiRaw.length} | LS rows: ${lsRaw.length} | OKX liq events: ${liq.length}`);

    const closeByTime = new Map(candles.map((c) => [c.time, c.close]));
    const oi = oiRaw
        .map((r) => {
            const t = Math.floor(Number(r.timestamp) / 1000);
            const btc = Number(r.openInterest);
            const px = closeByTime.get(t);
            if (!Number.isFinite(btc) || !Number.isFinite(px) || t <= 0) return null;
            return { t, usd: btc * px };
        })
        .filter(Boolean)
        .sort((a, b) => a.t - b.t);
    const ls = lsRaw
        .map((r) => {
            const t = Math.floor(Number(r.timestamp) / 1000);
            const lp = Number(r.buyRatio);
            if (!Number.isFinite(lp) || t <= 0) return null;
            return { t, longPct: Math.min(1, Math.max(0, lp)) };
        })
        .filter(Boolean)
        .sort((a, b) => a.t - b.t);

    // OI per bucket (map waktu -> USD) untuk proxy OI-drop.
    const oiByTime = new Map(oi.map((o) => [o.t, o.usd]));
    function oiAt(t) {
        // nilai OI terakhir pada/ sebelum t
        let best = null;
        for (let i = oi.length - 1; i >= 0; i--) {
            if (oi[i].t <= t) { best = oi[i].usd; break; }
        }
        return best;
    }

    const liqSpanH = liq.length > 1 ? (liq[liq.length - 1].t - liq[0].t) / 3600000 : 0;
    const liqTotalUsd = liq.reduce((s, e) => s + e.usd, 0);
    const tapeStartS = liq.length ? Math.floor(liq[0].t / 1000) : 0;
    const tapeEndS = liq.length ? Math.floor(liq[liq.length - 1].t / 1000) : 0;
    console.log(`OI series: ${oi.length} | LS series: ${ls.length} | OKX tape: ${liqSpanH.toFixed(1)} jam, $${Math.round(liqTotalUsd).toLocaleString('en-US')} total`);

    // Prediksi: expanding window per bucket 15m (7 hari penuh untuk proxy,
    // subset untuk tape OKX). Dedup: level yang sama (sisi + harga/50) max
    // 1x per 6 jam — supaya satu klaster tidak dihitung puluhan kali.
    function collectPredictions(predictFn) {
        const preds = [];
        const seen = new Map();
        for (const bucket of candles) {
            const t = bucket.time;
            const cs = candles.filter((c) => c.time <= t).slice(-96);
            const oiUp = oi.filter((o) => o.t <= t);
            const lsUp = ls.filter((l) => l.t <= t);
            if (cs.length < 48 || oiUp.length < 48) continue;
            const grid = ENGINE.buildIntensityGrid({ candles: cs, oi: oiUp, lsRatio: lsUp });
            if (!grid || !grid.longGrid) continue;
            const clusters = predictFn(grid, bucket.close);
            for (const cl of clusters) {
                const key = cl.side + '|' + Math.round(cl.price / 50);
                const lastSeen = seen.get(key);
                if (lastSeen != null && t - lastSeen < 6 * 3600) continue;
                seen.set(key, t);
                preds.push({ t, side: cl.side, price: cl.price, value: cl.value || 0 });
            }
        }
        return preds;
    }

    function sweepInfo(p) {
        // Sapuan pertama dalam 6 jam ke depan + OI saat sapuan.
        const w0 = p.t, w1 = p.t + FORWARD_S;
        const wc = candles.filter((c) => c.time > w0 && c.time <= w1);
        let sweepT = null;
        for (const c of wc) {
            const touched = p.side === 'long'
                ? c.low <= p.price * (1 + TOL_PCT)
                : c.high >= p.price * (1 - TOL_PCT);
            if (touched) { sweepT = c.time; break; }
        }
        if (sweepT == null) return { swept: false, sweepT: null, oiDrop: null };
        const oiBefore = oiAt(sweepT);
        let oiMin = null;
        for (let k = 1; k <= 8; k++) {
            const v = oiAt(sweepT + k * BUCKET_S);
            if (v != null && (oiMin == null || v < oiMin)) oiMin = v;
        }
        const oiDrop = (oiBefore != null && oiMin != null) ? oiBefore - oiMin : null;
        return { swept: true, sweepT, oiDrop };
    }

    function scoreTape(preds) {
        // Hanya prediksi yang window-nya tertutup penuh oleh tape OKX.
        const inTape = preds.filter((p) => p.t >= tapeStartS && p.t + FORWARD_S <= tapeEndS);
        let hits = 0, sweeps = 0;
        const errsUsd = [], errsPct = [];
        const matchedKeys = new Set();
        let matchedUsdUnique = 0;
        for (const p of inTape) {
            const w0 = p.t * 1000, w1 = w0 + FORWARD_S * 1000;
            const sw = sweepInfo(p);
            if (sw.swept) sweeps++;
            const matched = liq.filter((e) =>
                e.t > w0 && e.t <= w1 && e.side === p.side &&
                Math.abs(e.price - p.price) / p.price <= TOL_PCT);
            const sumUsd = matched.reduce((s, e) => s + e.usd, 0);
            if (sw.swept && sumUsd >= HIT_MIN_USD) {
                hits++;
                const vwap = matched.reduce((s, e) => s + e.price * e.usd, 0) / sumUsd;
                errsUsd.push(Math.abs(vwap - p.price));
                errsPct.push(Math.abs(vwap - p.price) / p.price);
            }
            for (const e of matched) {
                const key = e.t + '|' + e.price;
                if (!matchedKeys.has(key)) { matchedKeys.add(key); matchedUsdUnique += e.usd; }
            }
        }
        return {
            n: inTape.length,
            hits,
            hitRate: inTape.length ? hits / inTape.length : 0,
            sweeps,
            sweepRate: inTape.length ? sweeps / inTape.length : 0,
            medianErrUsd: median(errsUsd),
            medianErrPct: median(errsPct),
            matchedUsdUnique: Math.round(matchedUsdUnique),
        };
    }

    function scoreProxy(preds, threshold) {
        let hits = 0, sweeps = 0;
        for (const p of preds) {
            const sw = sweepInfo(p);
            if (sw.swept) {
                sweeps++;
                if (sw.oiDrop != null && sw.oiDrop >= threshold) hits++;
            }
        }
        return {
            n: preds.length,
            hits,
            hitRate: preds.length ? hits / preds.length : 0,
            sweeps,
            sweepRate: preds.length ? sweeps / preds.length : 0,
        };
    }

    console.log('Membangun prediksi model (expanding window, 7 hari)...');
    const modelPreds = collectPredictions((grid, px) => ENGINE.topClusters(grid, px, 3));
    console.log(`Prediksi model: ${modelPreds.length} (setelah dedup 6 jam)`);

    const rng = mulberry32(20261130);
    const basePreds = collectPredictions((grid, px) => {
        const levels = grid.levelPrices;
        const out = [];
        const below = levels.filter((p) => p < px && p >= px * 0.95);
        const above = levels.filter((p) => p > px && p <= px * 1.05);
        for (let i = 0; i < 3 && below.length > 0; i++) {
            out.push({ side: 'long', price: below[Math.floor(rng() * below.length)], value: 0 });
        }
        for (let i = 0; i < 3 && above.length > 0; i++) {
            out.push({ side: 'short', price: above[Math.floor(rng() * above.length)], value: 0 });
        }
        return out;
    });
    console.log(`Prediksi baseline acak: ${basePreds.length}`);

    const modelTape = scoreTape(modelPreds);
    const baseTape = scoreTape(basePreds);
    const modelProxy = scoreProxy(modelPreds, OI_DROP_USD);
    const baseProxy = scoreProxy(basePreds, OI_DROP_USD);
    const modelProxyStrict = scoreProxy(modelPreds, OI_DROP_USD_STRICT);
    const baseProxyStrict = scoreProxy(basePreds, OI_DROP_USD_STRICT);

    const result = {
        generatedAt: new Date().toISOString(),
        symbol: SYMBOL,
        mix: { leverage: MIX_USED, mm: MM_USED },
        dataSource: dataPath ? ('frozen cache: ' + dataPath) : 'live fetch (Bybit 7d via SOCKS + OKX tape direct)',
        criteria: {
            tape: 'hit = sweep +-0.5% + OKX liq >= $100k dalam +-0.5% harga, window 6 jam; hanya prediksi yang window-nya tertutup penuh tape',
            proxy: 'hit = sweep +-0.5% + OI turun >= $30 jt dalam 2 jam setelah sapuan (strict: >= $100 jt)',
        },
        data: {
            candles: candles.length,
            oiRows: oi.length,
            lsRows: ls.length,
            okxEvents: liq.length,
            okxTapeSpanHours: Number(liqSpanH.toFixed(2)),
            okxTotalUsd: Math.round(liqTotalUsd),
        },
        model: { tape: modelTape, proxy30m: modelProxy, proxy100m: modelProxyStrict },
        baseline: { tape: baseTape, proxy30m: baseProxy, proxy100m: baseProxyStrict },
        notes: [
            'OKX tape hanya ~22 event / ~21 jam dan tidak mencakup semua likuidasi — hit-rate tape mengecilkan (understate) akurasi sebenarnya; n kecil = noisy.',
            'Proxy OI-drop ikut menghitung penutupan sukarela — baca sebagai "level itu penting", bukan bukti likuidasi.',
            'Input estimator dari Bybit (fapi Binance geo-block dari VM ini); engine browser memakai Binance primer + fallback Bybit — model dan parameternya sama.',
            'Distribusi leverage yang dipakai run ini: ' + MIX_USED.map((m) => m.lev + 'x:' + Math.round(m.w * 100) + '%').join(', ') + '; mm ' + (MM_USED * 100) + '%.',
        ],
    };

    const outPath = argVal('--out') || join(__dirname, 'liquidation-backtest-result.json');
    writeFileSync(outPath, JSON.stringify(result, null, 2));
    const pct = (r) => (r * 100).toFixed(1) + '%';
    console.log('\n== HASIL ==');
    console.log(`TAPE OKX  model   : n=${modelTape.n} hit=${modelTape.hits} (${pct(modelTape.hitRate)}) sweep=${pct(modelTape.sweepRate)} medErr=${modelTape.medianErrUsd != null ? '$' + Math.round(modelTape.medianErrUsd) + ' (' + (modelTape.medianErrPct * 100).toFixed(2) + '%)' : '—'} matchedUnik=$${modelTape.matchedUsdUnique.toLocaleString('en-US')}`);
    console.log(`TAPE OKX  baseline: n=${baseTape.n} hit=${baseTape.hits} (${pct(baseTape.hitRate)}) sweep=${pct(baseTape.sweepRate)} medErr=${baseTape.medianErrUsd != null ? '$' + Math.round(baseTape.medianErrUsd) + ' (' + (baseTape.medianErrPct * 100).toFixed(2) + '%)' : '—'} matchedUnik=$${baseTape.matchedUsdUnique.toLocaleString('en-US')}`);
    console.log(`PROXY $30jt model  : n=${modelProxy.n} hit=${modelProxy.hits} (${pct(modelProxy.hitRate)}) sweep=${pct(modelProxy.sweepRate)}`);
    console.log(`PROXY $30jt base   : n=${baseProxy.n} hit=${baseProxy.hits} (${pct(baseProxy.hitRate)}) sweep=${pct(baseProxy.sweepRate)}`);
    console.log(`PROXY $100jt model : n=${modelProxyStrict.n} hit=${modelProxyStrict.hits} (${pct(modelProxyStrict.hitRate)})`);
    console.log(`PROXY $100jt base  : n=${baseProxyStrict.n} hit=${baseProxyStrict.hits} (${pct(baseProxyStrict.hitRate)})`);
    console.log(`Hasil tersimpan: ${outPath}`);
}

main().catch((e) => {
    console.error('BACKTEST GAGAL:', e && e.message ? e.message : e);
    process.exit(1);
});
