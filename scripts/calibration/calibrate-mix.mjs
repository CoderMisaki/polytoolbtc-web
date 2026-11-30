#!/usr/bin/env node
/* scripts/calibration/calibrate-mix.mjs — kalibrasi leverage mix dari tape
 * likuidasi nyata (OKX) + proxy OI-drop, dengan kriteria IDENTIK dengan
 * scripts/liquidation-backtest.mjs (fungsi collect/score di bawah ini
 * disalin verbatim dari backtest; hanya sumber ENGINE yang diganti per
 * kandidat via scripts/engine-variant.mjs — kode engine yang sama persis).
 *
 * METODE
 *   1. Data beku: scripts/calibration/data-cache.json (Bybit 7 hari +
 *      tape OKX ~24 jam). Semua kandidat dievaluasi pada data yang SAMA.
 *   2. Kandidat: 16 mix kurasi + 150 mix acak (Dirichlet, seed tetap)
 *      di atas bucket leverage {5,10,20,50,100} yang sama dengan engine.
 *   3. Objektif UTAMA: tape HIT-RATE (bukan jumlah hit mentah — jumlah
 *      prediksi n BERVARIASI antar mix karena topClusters memilih level
 *      yang berbeda; hit mentah menghargai volume prediksi, bukan akurasi).
 *      Kriteria backtest: sweep +-0,5% + OKX liq >= $100 rb dalam +-0,5%
 *      harga, window 6 jam; hanya prediksi yang window-nya tertutup penuh
 *      tape. Tie-break: median price error terkecil. Proxy OI-drop (n jauh
 *      lebih besar) dilaporkan sebagai sinyal sekunder / sanity check,
 *      BUKAN objektif seleksi — proxy menghargai level yang DEKAT harga
 *      (mudah tersapu) sehingga bisa menyesatkan (lihat NOTES.md).
 *   4. Aturan adopsi (ditetapkan SEBELUM melihat hasil grid — KOREKSI:
 *      aturan awal ">= 3 hit mentah" ternyata cacat karena n bervariasi;
 *      pemenang hit-mentah menang lewat +8 prediksi, bukan akurasi, dan
 *      holdout paruh akhirnya 0/8. Aturan diganti ke berbasis rate):
 *      mix baru diadopsi hanya bila tape hit-rate-nya mengalahkan baseline
 *      sebanyak >= 5 poin persentase DAN jumlah hit mentah >= +3. Bila
 *      tidak ada kandidat yang lolos, mix bawaan DIPERTAHANKAN dan
 *      fitted-mix.json = baseline (fit yang jujur: "tidak ada perubahan
 *      yang terjustifikasi"), beserta angka-angkanya.
 *   5. Validasi replika: kandidat baseline dievaluasi dulu dan angkanya
 *      HARUS sama persis dengan result-before.json (backtest resmi pada
 *      data beku yang sama). Bila tidak sama, script berhenti (exit 1).
 *   6. Diagnostik holdout kronologis: tape dibagi dua (paruh awal vs
 *      paruh akhir window tape); pemenang grid dicek di kedua paruh.
 *      Dengan n~17 per paruh ini hanya diagnostik, bukan seleksi.
 *   7. Tahap mm: bila mix baru diadopsi, coba mm 0,25% / 1,0% pada mix
 *      pemenang; diadopsi hanya bila juga lolos bar yang sama (+5pp DAN
 *      +3 hit vs baseline).
 *
 * BATASAN JUJUR: tape OKX hanya ~20 event / ~24 jam (endpoint publik tidak
 * bisa di-page lebih jauh ke belakang — `before` diuji 30 Nov 2026 dan
 * mengembalikan window yang sama). Binance allForceOrders historis TIDAK
 * bisa diambil: endpoint itu butuh API key (signed) dan via SOCKS NL
 * mengembalikan halaman error HTML Binance, bukan JSON. Jadi fit ini
 * IN-SAMPLE pada tape tipis — label itu dipertahankan di fitted-mix.json
 * dan NOTES.md. Tidak ada tuning ke screenshot Coinglass mana pun.
 *
 * Usage: node scripts/calibration/calibrate-mix.mjs [--data <cache.json>]
 *        [--expect <result-before.json>] [--out <fitted-mix.json>]
 * Output: fitted-mix.json + calibration-results.json (tabel grid penuh).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { loadEngineVariant, BASE_MIX, BASE_MM } from '../engine-variant.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..', '..');

function argVal(flag) {
    const i = process.argv.indexOf(flag);
    return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}

const DATA_PATH = argVal('--data') || join(__dirname, 'data-cache.json');
const EXPECT_PATH = argVal('--expect') || join(__dirname, 'result-before.json');
const OUT_PATH = argVal('--out') || join(__dirname, 'fitted-mix.json');
const RESULTS_PATH = join(__dirname, 'calibration-results.json');

/* ---- kriteria IDENTIK dengan liquidation-backtest.mjs ---- */
const BUCKET_S = 15 * 60;
const FORWARD_S = 6 * 3600;
const TOL_PCT = 0.005;
const HIT_MIN_USD = 100000;
const OI_DROP_USD = 30000000;

function median(arr) {
    if (arr.length === 0) return null;
    const s = arr.slice().sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
        a |= 0; a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function main() {
    const cache = JSON.parse(readFileSync(DATA_PATH, 'utf8'));
    const { candles, oiRaw, lsRaw, liq } = cache;
    console.log(`Data beku: ${DATA_PATH} (fetchedAt ${cache.fetchedAt})`);
    console.log(`klines ${candles.length} | OI raw ${oiRaw.length} | LS raw ${lsRaw.length} | OKX liq ${liq.length}`);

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

    const oiByTime = new Map(oi.map((o) => [o.t, o.usd]));
    function oiAt(t) {
        let best = null;
        for (let i = oi.length - 1; i >= 0; i--) {
            if (oi[i].t <= t) { best = oi[i].usd; break; }
        }
        return best;
    }

    const tapeStartS = liq.length ? Math.floor(liq[0].t / 1000) : 0;
    const tapeEndS = liq.length ? Math.floor(liq[liq.length - 1].t / 1000) : 0;
    const tapeMidS = Math.floor((tapeStartS + tapeEndS) / 2);

    // Pre-index candles per bucket agar evaluasi per kandidat murah:
    // expanding window 96 bucket terakhir (sama seperti backtest).
    const windows = [];
    for (const bucket of candles) {
        const t = bucket.time;
        const cs = candles.filter((c) => c.time <= t).slice(-96);
        const oiUp = oi.filter((o) => o.t <= t);
        const lsUp = ls.filter((l) => l.t <= t);
        if (cs.length < 48 || oiUp.length < 48) continue;
        windows.push({ t, close: bucket.close, cs, oiUp, lsUp });
    }
    console.log(`Bucket yang dievaluasi: ${windows.length}`);

    function collectPredictions(ENGINE) {
        const preds = [];
        const seen = new Map();
        for (const w of windows) {
            const grid = ENGINE.buildIntensityGrid({ candles: w.cs, oi: w.oiUp, lsRatio: w.lsUp });
            if (!grid || !grid.longGrid) continue;
            for (const cl of ENGINE.topClusters(grid, w.close, 3)) {
                const key = cl.side + '|' + Math.round(cl.price / 50);
                const lastSeen = seen.get(key);
                if (lastSeen != null && w.t - lastSeen < 6 * 3600) continue;
                seen.set(key, w.t);
                preds.push({ t: w.t, side: cl.side, price: cl.price, value: cl.value || 0 });
            }
        }
        return preds;
    }

    function sweepInfo(p) {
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

    function scoreTape(preds, t0, t1) {
        const inTape = preds.filter((p) => p.t >= (t0 != null ? t0 : tapeStartS) && p.t + FORWARD_S <= (t1 != null ? t1 : tapeEndS));
        let hits = 0, sweeps = 0;
        const errsUsd = [], errsPct = [];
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
        }
        return {
            n: inTape.length, hits,
            hitRate: inTape.length ? hits / inTape.length : 0,
            sweeps, sweepRate: inTape.length ? sweeps / inTape.length : 0,
            medianErrUsd: median(errsUsd), medianErrPct: median(errsPct),
        };
    }

    function scoreProxy(preds) {
        let hits = 0, sweeps = 0;
        for (const p of preds) {
            const sw = sweepInfo(p);
            if (sw.swept) {
                sweeps++;
                if (sw.oiDrop != null && sw.oiDrop >= OI_DROP_USD) hits++;
            }
        }
        return {
            n: preds.length, hits,
            hitRate: preds.length ? hits / preds.length : 0,
            sweeps, sweepRate: preds.length ? sweeps / preds.length : 0,
        };
    }

    function evaluate(mix, mm) {
        const ENGINE = loadEngineVariant({ mix, mm });
        const preds = collectPredictions(ENGINE);
        return {
            tape: scoreTape(preds),
            tapeFirstHalf: scoreTape(preds, tapeStartS, tapeMidS),
            tapeSecondHalf: scoreTape(preds, tapeMidS, tapeEndS),
            proxy: scoreProxy(preds),
            nPreds: preds.length,
        };
    }

    /* ---- 0. Validasi replika vs backtest resmi (data beku sama) ---- */
    console.log('\n[0] Validasi replika: baseline mix harus = result-before.json ...');
    const baseEval = evaluate(BASE_MIX, BASE_MM);
    const expected = JSON.parse(readFileSync(EXPECT_PATH, 'utf8'));
    const bt = expected.model.tape, bp = expected.model.proxy30m;
    const ok =
        baseEval.tape.n === bt.n && baseEval.tape.hits === bt.hits &&
        Math.round(baseEval.tape.medianErrUsd || 0) === Math.round(bt.medianErrUsd || 0) &&
        baseEval.proxy.n === bp.n && baseEval.proxy.hits === bp.hits;
    console.log(`    replika tape: n=${baseEval.tape.n} hit=${baseEval.tape.hits} medErr=$${Math.round(baseEval.tape.medianErrUsd || 0)} | ekspektasi n=${bt.n} hit=${bt.hits} medErr=$${Math.round(bt.medianErrUsd || 0)}`);
    console.log(`    replika proxy: n=${baseEval.proxy.n} hit=${baseEval.proxy.hits} | ekspektasi n=${bp.n} hit=${bp.hits}`);
    if (!ok) {
        console.error('VALIDASI REPLIKA GAGAL — kriteria/replika tidak sama dengan backtest. Berhenti.');
        process.exit(1);
    }
    console.log('    VALIDASI LOLOS — replika kalibrasi = backtest resmi pada data yang sama.');

    /* ---- 1. Kandidat ---- */
    const LEVS = [5, 10, 20, 50, 100];
    const curated = [
        { name: 'baseline', w: [0.15, 0.30, 0.30, 0.20, 0.05] },
        { name: 'uniform', w: [0.20, 0.20, 0.20, 0.20, 0.20] },
        { name: 'low-heavy', w: [0.30, 0.35, 0.25, 0.08, 0.02] },
        { name: 'mid-heavy', w: [0.10, 0.40, 0.35, 0.12, 0.03] },
        { name: 'high-heavy', w: [0.05, 0.15, 0.30, 0.35, 0.15] },
        { name: 'very-high', w: [0.05, 0.10, 0.25, 0.40, 0.20] },
        { name: '10x-dom', w: [0.10, 0.50, 0.25, 0.12, 0.03] },
        { name: '20x-dom', w: [0.10, 0.25, 0.50, 0.12, 0.03] },
        { name: '50x-dom', w: [0.05, 0.15, 0.25, 0.45, 0.10] },
        { name: 'no-100x', w: [0.15, 0.30, 0.35, 0.20, 0.00] },
        { name: '5x-heavy', w: [0.40, 0.30, 0.20, 0.08, 0.02] },
        { name: '20x+50x', w: [0.05, 0.20, 0.40, 0.30, 0.05] },
        { name: '10x+20x', w: [0.05, 0.45, 0.40, 0.08, 0.02] },
        { name: 'tail-heavy', w: [0.10, 0.20, 0.30, 0.25, 0.15] },
        { name: 'conservative', w: [0.25, 0.35, 0.25, 0.12, 0.03] },
        { name: 'degen', w: [0.02, 0.08, 0.20, 0.40, 0.30] },
    ];
    const rng = mulberry32(20261130);
    function dirichlet() {
        // Dirichlet(1,...,1): bobot seragam di atas simplex.
        const xs = LEVS.map(() => -Math.log(1 - rng()));
        const s = xs.reduce((a, b) => a + b, 0);
        return xs.map((x) => Math.round((x / s) * 100) / 100);
    }
    const candidates = curated.map((c) => ({
        name: c.name,
        mix: LEVS.map((lev, i) => ({ lev, w: c.w[i] })),
    }));
    for (let i = 0; i < 150; i++) {
        let w = dirichlet();
        // Normalisasi ulang setelah pembulatan supaya jumlah = 1.
        const s = w.reduce((a, b) => a + b, 0);
        w = w.map((x) => Math.round((x / s) * 100) / 100);
        const diff = Math.round((1 - w.reduce((a, b) => a + b, 0)) * 100) / 100;
        w[w.indexOf(Math.max(...w))] = Math.round((w[w.indexOf(Math.max(...w))] + diff) * 100) / 100;
        candidates.push({ name: 'rand-' + String(i + 1).padStart(3, '0'), mix: LEVS.map((lev, j) => ({ lev, w: w[j] })) });
    }

    /* ---- 2. Grid search ---- */
    console.log(`\n[1] Grid search: ${candidates.length} kandidat mix (mm ${BASE_MM}) ...`);
    const results = [];
    for (const c of candidates) {
        const ev = evaluate(c.mix, BASE_MM);
        results.push({ name: c.name, mix: c.mix, ...ev });
    }
    results.sort((a, b) =>
        (b.tape.hitRate - a.tape.hitRate) ||
        (b.tape.hits - a.tape.hits) ||
        ((a.tape.medianErrUsd == null ? 1e9 : a.tape.medianErrUsd) - (b.tape.medianErrUsd == null ? 1e9 : b.tape.medianErrUsd)) ||
        (b.proxy.hitRate - a.proxy.hitRate));

    const base = results.find((r) => r.name === 'baseline');
    console.log(`\nBaseline: tape ${base.tape.hits}/${base.tape.n} (${(base.tape.hitRate * 100).toFixed(1)}%) medErr $${Math.round(base.tape.medianErrUsd)} | proxy ${base.proxy.hits}/${base.proxy.n} (${(base.proxy.hitRate * 100).toFixed(1)}%) sweep ${(base.proxy.sweepRate * 100).toFixed(1)}% kondisional ${(base.proxy.hits / Math.max(1, base.proxy.sweeps) * 100).toFixed(1)}%`);
    console.log('Top 10 kandidat (urut: tape hit-RATE desc, median err asc):');
    for (const r of results.slice(0, 10)) {
        console.log(`  ${r.name.padEnd(10)} tape ${r.tape.hits}/${r.tape.n} (${(r.tape.hitRate * 100).toFixed(1)}%) medErr $${r.tape.medianErrUsd != null ? Math.round(r.tape.medianErrUsd) : '—'} | proxy ${r.proxy.hits}/${r.proxy.n} (${(r.proxy.hitRate * 100).toFixed(1)}%) | mix ${r.mix.map((m) => m.lev + 'x:' + Math.round(m.w * 100) + '%').join(' ')}`);
    }
    const nBeatRate = results.filter((r) => r.tape.hitRate > base.tape.hitRate).length;
    const nBeatRate5pp = results.filter((r) => r.tape.hitRate >= base.tape.hitRate + 0.05).length;
    console.log(`Kandidat di atas baseline (tape hit-rate): ${nBeatRate}/${results.length}; di atas +5pp: ${nBeatRate5pp}/${results.length}`);
    // Distribusi + korelasi bobot 100x vs proxy (diagnostik artefak proximity).
    const tapeRates = results.map((r) => r.tape.hitRate).sort((a, b) => a - b);
    const proxyRates = results.map((r) => r.proxy.hitRate).sort((a, b) => a - b);
    const corr = (xs, ys) => {
        const mx = xs.reduce((a, b) => a + b, 0) / xs.length, my = ys.reduce((a, b) => a + b, 0) / ys.length;
        const cov = xs.reduce((s, x, i) => s + (x - mx) * (ys[i] - my), 0);
        return cov / Math.sqrt(xs.reduce((s, x) => s + (x - mx) ** 2, 0) * ys.reduce((s, y) => s + (y - my) ** 2, 0));
    };
    const w100 = results.map((r) => r.mix.find((m) => m.lev === 100).w);
    console.log(`Distribusi tape hit-rate: min ${(tapeRates[0] * 100).toFixed(1)}% median ${(tapeRates[Math.floor(tapeRates.length / 2)] * 100).toFixed(1)}% max ${(tapeRates[tapeRates.length - 1] * 100).toFixed(1)}%`);
    console.log(`Distribusi proxy hit-rate: min ${(proxyRates[0] * 100).toFixed(1)}% median ${(proxyRates[Math.floor(proxyRates.length / 2)] * 100).toFixed(1)}% max ${(proxyRates[proxyRates.length - 1] * 100).toFixed(1)}%`);
    console.log(`corr(bobot 100x, proxy hit-rate) = ${corr(w100, results.map((r) => r.proxy.hitRate)).toFixed(2)} | corr(bobot 100x, tape hit-rate) = ${corr(w100, results.map((r) => r.tape.hitRate)).toFixed(2)}`);

    /* ---- 3. Aturan adopsi (berbasis RATE, bukan hit mentah) ---- */
    const ADOPT_RATE_PP = 0.05; // >= 5 poin persentase di atas baseline
    const ADOPT_HITS = 3;
    const winner = results[0];
    const rateEdge = winner.tape.hitRate - base.tape.hitRate;
    let adopted = null;
    let adoptedMm = BASE_MM;
    let adoptReason = '';
    if (winner.name !== 'baseline' && rateEdge >= ADOPT_RATE_PP && winner.tape.hits - base.tape.hits >= ADOPT_HITS) {
        adopted = winner;
        adoptReason = `pemenang grid mengalahkan baseline sebanyak ${(rateEdge * 100).toFixed(1)}pp tape hit-rate (+${winner.tape.hits - base.tape.hits} hit)`;
        // Tahap mm pada pemenang.
        console.log(`\n[2] Tahap mm pada pemenang (${winner.name}):`);
        for (const mm of [0.0025, 0.01]) {
            const ev = evaluate(winner.mix, mm);
            console.log(`    mm ${(mm * 100).toFixed(2)}%: tape ${ev.tape.hits}/${ev.tape.n} (${(ev.tape.hitRate * 100).toFixed(1)}%) medErr $${ev.tape.medianErrUsd != null ? Math.round(ev.tape.medianErrUsd) : '—'} | proxy ${ev.proxy.hits}/${ev.proxy.n}`);
            if (ev.tape.hitRate - base.tape.hitRate >= ADOPT_RATE_PP && ev.tape.hits - base.tape.hits >= ADOPT_HITS && ev.tape.hitRate > winner.tape.hitRate) {
                adoptedMm = mm;
                adopted = { ...winner, tape: ev.tape, proxy: ev.proxy, tapeFirstHalf: ev.tapeFirstHalf, tapeSecondHalf: ev.tapeSecondHalf };
                adoptReason += `; mm ${(mm * 100).toFixed(2)}% menaikkan hit-rate menjadi ${(ev.tape.hitRate * 100).toFixed(1)}%`;
            }
        }
    } else {
        adoptReason = winner.name === 'baseline'
            ? 'baseline adalah pemenang grid — tidak ada mix yang lebih baik'
            : `pemenang grid (${winner.name}) hanya unggul ${(rateEdge * 100).toFixed(1)}pp tape hit-rate (+${winner.tape.hits - base.tape.hits} hit) dari baseline, di bawah bar adopsi +5pp / +3 hit — mix bawaan dipertahankan`;
    }
    const finalMix = adopted ? adopted.mix : BASE_MIX;
    const finalMm = adopted ? adoptedMm : BASE_MM;

    console.log(`\n[3] Keputusan: ${adoptReason}`);
    console.log(`    Mix diadopsi: ${finalMix.map((m) => m.lev + 'x:' + Math.round(m.w * 100) + '%').join(' ')} | mm ${(finalMm * 100).toFixed(2)}%`);
    if (adopted) {
        console.log(`    Diagnostik holdout kronologis pemenang: paruh awal tape ${adopted.tapeFirstHalf.hits}/${adopted.tapeFirstHalf.n}, paruh akhir ${adopted.tapeSecondHalf.hits}/${adopted.tapeSecondHalf.n} (baseline: ${base.tapeFirstHalf.hits}/${base.tapeFirstHalf.n} / ${base.tapeSecondHalf.hits}/${base.tapeSecondHalf.n})`);
    }

    const fitted = {
        generatedAt: new Date().toISOString(),
        method: 'grid-search 166 kandidat (16 kurasi + 150 Dirichlet seed 20261130) pada data beku; objektif tape hit-RATE, tie-break median err; bar adopsi +5pp hit-rate DAN +3 hit vs baseline',
        inSample: true,
        data: {
            cache: DATA_PATH,
            fetchedAt: cache.fetchedAt,
            candles: candles.length,
            okxEvents: liq.length,
            tapeSpanHours: Number(((tapeEndS - tapeStartS) / 3600).toFixed(2)),
        },
        baseline: {
            mix: BASE_MIX, mm: BASE_MM,
            tape: base.tape, proxy: base.proxy,
            tapeFirstHalf: base.tapeFirstHalf, tapeSecondHalf: base.tapeSecondHalf,
        },
        adopted: adopted ? {
            name: adopted.name, mix: adopted.mix, mm: adoptedMm,
            tape: adopted.tape, proxy: adopted.proxy,
            tapeFirstHalf: adopted.tapeFirstHalf, tapeSecondHalf: adopted.tapeSecondHalf,
        } : null,
        adoptReason,
        mix: finalMix,
        mm: finalMm,
        gridSummary: {
            nCandidates: results.length,
            nBeatBaselineTapeRate: nBeatRate,
            nBeatBaselineTapeRateBy5pp: nBeatRate5pp,
            bestTapeHitRate: winner.tape.hitRate,
            bestTapeHits: winner.tape.hits,
            bestName: winner.name,
            tapeHitRateRange: [tapeRates[0], tapeRates[tapeRates.length - 1]],
            proxyHitRateMedian: proxyRates[Math.floor(proxyRates.length / 2)],
            corrW100Proxy: corr(w100, results.map((r) => r.proxy.hitRate)),
            corrW100Tape: corr(w100, results.map((r) => r.tape.hitRate)),
        },
    };
    writeFileSync(OUT_PATH, JSON.stringify(fitted, null, 2));
    console.log(`\nFitted mix ditulis: ${OUT_PATH}`);
    writeFileSync(RESULTS_PATH, JSON.stringify({
        generatedAt: fitted.generatedAt,
        baselineTapeHits: base.tape.hits,
        results: results.map((r) => ({
            name: r.name, mix: r.mix,
            tapeHits: r.tape.hits, tapeN: r.tape.n,
            tapeHitRate: r.tape.hitRate,
            tapeSweepRate: r.tape.sweepRate,
            medianErrUsd: r.tape.medianErrUsd,
            proxyHits: r.proxy.hits, proxyN: r.proxy.n, proxyHitRate: r.proxy.hitRate,
            proxySweeps: r.proxy.sweeps, proxySweepRate: r.proxy.sweepRate,
            proxyCondRate: r.proxy.sweeps ? r.proxy.hits / r.proxy.sweeps : 0,
        })),
    }, null, 2));
    console.log(`Tabel grid penuh ditulis: ${RESULTS_PATH}`);
}

main();
