/* src/engines/liquidationHeatmap.js — Peta Panas Likuidasi (Hyperliquid-only)
 * di chart.
 *
 * Meniru tampilan Coinglass "Peta Panas Likuidasi" (candles + heatmap di
 * belakangnya, callout klaster long/short maks) — TAPI isinya POSISI NYATA
 * Hyperliquid, bukan model. Sejak pivot HL-only (30 Nov 2026, lane 2):
 * model multi-venue lama DIHAPUS TOTAL (lihat "YANG DIHAPUS" di bawah).
 *
 * MODEL BARU (data nyata — dibaca sebelum memakai angka ini untuk trading):
 *   - Sumber SATU-SATUNYA: data/hyperliquid-positions.json (schemaVersion 1),
 *     ditulis GitHub Actions tiap 10 menit dari clearinghouseState
 *     Hyperliquid: sampel wallet (leaderboard-stratified, 5.000 wallet
 *     per siklus 10 menit),
 *     TANPA alamat wallet. Top 12 koin by sampled notional (BTC/ETH/SOL
 *     selalu bila ada).
 *   - Grid: tiap posisi nyata -> level likuidasinya = liquidationPx dari
 *     API (TANPA rumus leverage, TANPA mix, TANPA inferensi dOI). $ per
 *     level = jumlah notionalUsd posisi nyata yang liqPx-nya jatuh di
 *     level itu. Long/short dari side posisi nyata.
 *   - Sumbu waktu: history (1 kolom per entri 10 menit, 144 entri terakhir
 *     = 24 jam); harga band di entri E = E.markPx*(1+band/100) dipetakan
 *     ke level yang memuatnya. Kolom paling kanan = snapshot positions
 *     saat ini. Bila history < 2 entri: kolom snapshot saja + label jujur.
 *   - Jendela harga grid: mark saat ini ±35% (48 level) — mencakup semua
 *     band histori (±31%) + margin. Posisi yang liqPx-nya di luar jendela
 *     (mis. liqPx ekstrem / posisi 1x) TIDAK digambar; jumlahnya dicatat
 *     di grid.dropped (diagnostik, bukan angka yang disembunyikan di grid).
 *   - Klaster maks: level long terkuat di BAWAH harga dan level short
 *     terkuat di ATAS harga — DIBATASI ke rentang harga yang sedang
 *     terlihat di chart (fallback ±5%), supaya pill callout selalu duduk
 *     di garisnya yang terlihat, bukan di tepi plot. Nilai klaster =
 *     nilai KOLOM TERKUAT per level (mode 'max'), BUKAN jumlah semua
 *     kolom: kolom histori adalah stok posisi yang sama yang bertahan
 *     antar entri — menjumlahkannya menghitung satu posisi berkali-kali
 *     (posisi yang terbuka 2 jam muncul di ~12 entri; penjumlahan
 *     menggelembungkan klaster ~10x di atas $ at risk sebenarnya).
 *     Mode 'sum' lama hanya benar untuk grid arus (dOI), yang tiap
 *     bucket-nya aliran berbeda.
 *   - SWEEP EXPIRY: sel yang levelnya sudah dilewati harga setelah
 *     terbentuk dianggap sudah terlikuidasi dan dihapus dari grid
 *     (sweepGrid); callout klaster maks dihitung ulang dari sel tersisa.
 *     Berlaku juga untuk kolom histori: posisi yang tercatat di entri E
 *     dan levelnya tersentuh setelah E dianggap sudah terlikuidasi.
 *   - STOP-LOSS: TIDAK ADA lapisan stop-loss. Sampel menemukan 0 trigger
 *     order di 13.343 open order (179 wallet, 30 Nov 2026); re-probe
 *     30 Nov 2026 (pivot HL-only) juga 0 trigger di 1.165 open order
 *     (141 wallet). File produksi juga mencatat stopLossOrders: 0. Legend mencatat
 *     "Stop-loss: 0 order di sampel (tidak digambar)". Bila suatu saat
 *     stopLossOrders > 0 di file data, keputusan ini perlu ditinjau ulang.
 *   - Garis likuidasi wallet bandar (19 wallet bernama, refresh 60 dtk
 *     dari clearinghouseState) BUKAN bagian sampel — dipertahankan apa
 *     adanya (chips + garis cyan). Event likuidasi nyata dari stream
 *     forceOrder Binance (titik di chart) juga dipertahankan sebagai
 *     overlay event nyata, bukan input grid.
 *
 * YANG DIHAPUS (pivot HL-only, 30 Nov 2026 — lane 2):
 *   - buildIntensityGrid lama (inferensi dOI), LEVERAGE_MIX bawaan,
 *     leverageBucketsToMix, parseHlLeverageData, hlMixForCoin,
 *     hlLiqBands (wajik band likuidasi di tepi kanan — kini REDUNDAN:
 *     grid ISINYA posisi nyata yang sama, jadi wajik hanya akan
 *     menggandakan data yang sama di tempat yang sama), mergeOiSeries,
 *     fetchOiHistory + 5 fetcher venue (Binance/Bybit/OKX/Bitget/HTX),
 *     fetchLsRatio (rasio top trader), fetchCandles7d (histogram
 *     standing OI), standing OI, fetchDepthBand (order book ±2% Binance/
 *     Bybit, statistik legend saja). Fetch yang TETAP: candle 15m
 *     (Binance -> Bybit, sumbu harga + jalur sweep), mark/harga live
 *     dari AppState, clearinghouseState Hyperliquid (garis bandar),
 *     dan file data/hyperliquid-positions.json.
 *   - Perkakas kalibrasi model lama (scripts/liquidation-backtest.mjs,
 *     scripts/calibration/*, scripts/engine-variant.mjs) memanggil
 *     export yang sudah dihapus — kini usang dan TIDAK diperbarui
 *     (di luar scope lane ini).
 *
 * KEJUJURAN (label di UI):
 *   - Angka grid = dolar posisi SAMPEL Hyperliquid yang terlikuidasi di
 *     level itu — NYATA untuk sampelnya, BUKAN sensus seluruh
 *     Hyperliquid dan BUKAN seluruh market BTC. Legend menulis
 *     "Angka = porsi Hyperliquid saja, bukan seluruh market BTC" +
 *     ukuran sampel + jam update.
 *   - Sampel = populasi yang diukur file itu (field `method`:
 *     leaderboard-stratified / recentTrades-discovery); metode lain =
 *     populasi lain. Grid HANYA mencakup posisi YANG PUNYA liquidationPx:
 *     posisi tanpa liquidationPx dieksklusi sampler dari array positions
 *     (file 30 Nov 2026: 83 dari 199 posisi, 41,7%) — angkanya ditulis
 *     di legend bila file melaporkannya (field
 *     sample.positionsExcludedNoLiqPx).
 *   - File basi (> 30 mnt) / tipis (< 100 wallet berposisi atau
 *     < 500 posisi) / hilang / rusak, atau koin tak ter-cover file:
 *     TIDAK ADA grid — tampil state jujur "data tidak tersedia / basi".
 *     TIDAK ada fallback ke model lama (model lama sudah tidak ada).
 *
 * RENDER: hanya sel band atas yang digambar (ambang adaptif, mulai 85%
 *   intensitas log — sel kecil di bawah ambang dibuang supaya heatmap
 *   terbaca sebagai beberapa blok tebal, bukan confetti).
 *   Skala warna dijangkar maxIntensity — HANYA sel level harga nyata
 *   (lane 4, F-05b): band histori ±31% adalah catch-all (semua posisi di
 *   luar ±30% digabung satu band), jadi sel yang menerima dolar overflow
 *   dikecualikan dari maxIntensity + klaster maks; dolarnya tetap di grid,
 *   digambar dengan warna puncak bila di atas ambang, dan maksnya diungkap
 *   di legend ("bucket ±31% ... tidak mematok skala warna").
 *
 * UMD: window.LiquidationHeatmap di browser, module.exports di Node
 * (inti murni — buildHlGrid/topClusters/sweepGrid — dipakai tes Node).
 */

(function (root, factory) {
    var api = factory(root);
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (root) root.LiquidationHeatmap = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
    'use strict';

    /* ============================ INTI MURNI ============================ */

    // Jendela candle 15m untuk sumbu waktu chart + jalur sweep (24 jam).
    var BUCKETS_24H = 96;            // 24 jam / 15 menit
    var PRICE_LEVELS = 48;            // level harga di grid
    var BUCKET_MS = 15 * 60 * 1000;

    function num(v, dflt) {
        var n = Number(v);
        return Number.isFinite(n) ? n : (dflt || 0);
    }

    /* ============ DATA POSISI NYATA (Hyperliquid, HL-only) ============ */
    /* File: data/hyperliquid-positions.json (schemaVersion 1), ditulis
     * GitHub Actions tiap 10 menit (lane 1) dari clearinghouseState
     * Hyperliquid — TANPA alamat wallet, TANPA data per-wallet.
     *   positions[coin] = { long: [{liqPx, entryPx, notionalUsd, lev,
     *     margin}], short: [...] } — posisi NYATA, top 12 koin by sampled
     *     notional (BTC/ETH/SOL selalu bila ada).
     *   history[coin] = [{t, markPx, long: {band: notionalUsd},
     *     short: {...}}] — 144 entri terakhir (24 jam @ 10 mnt); band =
     *     integer floor(distPct), distPct = (liqPx-markPx)/markPx*100,
     *     range -30..30, overflow "-31"/"31". Siklus hilang = entri absen
     *     (jangan interpolasi).
     * Grid TIDAK memakai rumus leverage, TIDAK memakai mix, TIDAK memakai
     * inferensi dOI: tiap posisi -> level likuidasinya = liquidationPx
     * dari API; $ per level = jumlah notionalUsd posisi nyata yang
     * liqPx-nya jatuh di level itu. */

    var HL_POSITIONS_URL = 'data/hyperliquid-positions.json';
    var HL_POSITIONS_MAX_AGE_MS = 30 * 60 * 1000; // 30 menit (coverage §7)
    var HL_POSITIONS_MIN_WALLETS = 100;           // coverage §7
    var HL_POSITIONS_MIN_POSITIONS = 500;         // coverage §7
    var HL_HISTORY_MAX_ENTRIES = 144;             // 24 jam @ 10 mnt
    var HL_BAND_MIN = -31, HL_BAND_MAX = 31;      // band histori (overflow)

    function hlPosEmptyResult(status, reason) {
        return {
            status: status, reason: reason || '',
            generatedAtMs: null, ageMs: null, method: null,
            sample: null, markPrices: null, positions: null, history: null,
            stopLoss: null, coins: [], validPositions: 0, validNotionalUsd: 0,
            historyShape: 'none', // 'per-coin' | 'flat-btc' | 'none'
            coverage: {
                minWalletsWithPositions: HL_POSITIONS_MIN_WALLETS,
                minPositions: HL_POSITIONS_MIN_POSITIONS,
                maxAgeSecs: HL_POSITIONS_MAX_AGE_MS / 1000
            }
        };
    }

    /**
     * Validasi + klasifikasi file data posisi (kontrak lane 1, coverage §7).
     * doc: isi JSON data/hyperliquid-positions.json (boleh null).
     * nowMs: jam "sekarang" (Date.now() di browser; di-inject di tes).
     * Return hlPosEmptyResult-shape dengan status:
     *   'ok'      — segar + memadai: grid dibangun dari file ini.
     *   'thin'    — segar tapi sampel tipis (< 100 wallet berposisi atau
     *               < 500 posisi): TIDAK ADA grid (state jujur).
     *   'stale'   — generatedAt > maxAgeSecs: TIDAK ADA grid.
     *   'invalid' — dokumen rusak / tanpa posisi valid / tanpa generatedAt
     *               / tanpa sample: TIDAK ADA grid.
     * Tidak ada status yang jatuh kembali ke model lama — model lama
     * sudah dihapus; semua status non-ok berarti "data tidak tersedia".
     * Hanya entri valid yang disimpan: posisi butuh liqPx > 0 dan
     * notionalUsd > 0; entri histori butuh t + markPx > 0 dan >= 1 band
     * integer -31..31 dengan notional > 0. Entri histori diurutkan
     * ascending dan dipotong ke 144 terakhir.
     */
    function parseHlPositionsData(doc, nowMs) {
        var now = Number.isFinite(nowMs) ? nowMs : Date.now();
        if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
            return hlPosEmptyResult('invalid', 'dokumen kosong');
        }
        var cov = (doc.coverage && typeof doc.coverage === 'object') ? doc.coverage : {};
        var minW = num(cov.minWalletsWithPositions, HL_POSITIONS_MIN_WALLETS);
        var minP = num(cov.minPositions, HL_POSITIONS_MIN_POSITIONS);
        var maxAgeS = num(cov.maxAgeSecs, HL_POSITIONS_MAX_AGE_MS / 1000);
        if (!(minW > 0)) minW = HL_POSITIONS_MIN_WALLETS;
        if (!(minP > 0)) minP = HL_POSITIONS_MIN_POSITIONS;
        if (!(maxAgeS > 0)) maxAgeS = HL_POSITIONS_MAX_AGE_MS / 1000;
        var genMs = Date.parse(doc.generatedAt);
        if (!Number.isFinite(genMs)) {
            return hlPosEmptyResult('invalid', 'generatedAt tidak bisa dibaca');
        }
        var smp = (doc.sample && typeof doc.sample === 'object') ? doc.sample : null;
        if (!smp) return hlPosEmptyResult('invalid', 'sample tidak terbaca');
        var rawPos = (doc.positions && typeof doc.positions === 'object' &&
            !Array.isArray(doc.positions)) ? doc.positions : null;
        if (!rawPos) return hlPosEmptyResult('invalid', 'tanpa posisi nyata');
        var positions = {};
        var coins = [];
        var validPos = 0, validNotional = 0;
        var coinNames = Object.keys(rawPos);
        for (var ci = 0; ci < coinNames.length; ci++) {
            var cn = coinNames[ci];
            var ce = rawPos[cn];
            if (!ce || typeof ce !== 'object') continue;
            var entry = { long: [], short: [], count: 0, notionalUsd: 0 };
            var sides = ['long', 'short'];
            for (var si = 0; si < sides.length; si++) {
                var arr = ce[sides[si]];
                if (!Array.isArray(arr)) continue;
                for (var pi = 0; pi < arr.length; pi++) {
                    var p = arr[pi] || {};
                    var liq = num(p.liqPx, NaN);
                    var notional = num(p.notionalUsd, NaN);
                    if (!Number.isFinite(liq) || !(liq > 0)) continue;
                    if (!Number.isFinite(notional) || !(notional > 0)) continue;
                    entry[sides[si]].push({ liqPx: liq, notionalUsd: notional });
                    entry.count++;
                    entry.notionalUsd += notional;
                }
            }
            if (entry.count > 0) {
                positions[cn] = entry;
                coins.push(cn);
                validPos += entry.count;
                validNotional += entry.notionalUsd;
            }
        }
        if (validPos === 0) return hlPosEmptyResult('invalid', 'tanpa posisi nyata yang valid');
        var rawHist = (doc.history && typeof doc.history === 'object') ? doc.history : {};
        // DEVIASI KONTRAK (file produksi Lane 1, 30 Nov 2026): `history`
        // ditulis sebagai FLAT LIST (bukan dict per koin seperti kontrak).
        // Entri-entri itu terbukti histori BTC: markPx ~59rb dan band-nya
        // cocok persis dengan notional posisi BTC (mis. band "-12"
        // $418.729,17 = posisi BTC liqPx 52.338,3). Parser menerima kedua
        // bentuk: dict per koin (kontrak) dan flat list (= histori BTC).
        // Bila Lane 1 kelak menulis histori multi-koin, bentuk dict-lah
        // yang benar — flat list hanya bisa mewakili satu koin.
        var historyShape = 'none';
        if (Array.isArray(rawHist)) {
            rawHist = { BTC: rawHist };
            historyShape = 'flat-btc';
        } else if (Object.keys(rawHist).length > 0) {
            historyShape = 'per-coin';
        }
        var history = {};
        var histNames = Object.keys(rawHist);
        for (var hi = 0; hi < histNames.length; hi++) {
            var hn = histNames[hi];
            var harr = rawHist[hn];
            if (!Array.isArray(harr)) continue;
            var entries = [];
            for (var ei = 0; ei < harr.length; ei++) {
                var he = harr[ei] || {};
                var t = num(he.t, NaN);
                var markPx = num(he.markPx, NaN);
                if (!Number.isFinite(t) || !(t > 0)) continue;
                if (!Number.isFinite(markPx) || !(markPx > 0)) continue;
                var clean = { t: t, markPx: markPx, long: {}, short: {} };
                var bandCount = 0;
                var hsides = ['long', 'short'];
                for (var hsi = 0; hsi < hsides.length; hsi++) {
                    var hb = he[hsides[hsi]];
                    if (!hb || typeof hb !== 'object') continue;
                    var keys = Object.keys(hb);
                    for (var ki = 0; ki < keys.length; ki++) {
                        var band = parseInt(keys[ki], 10);
                        if (!Number.isFinite(band) || band < HL_BAND_MIN || band > HL_BAND_MAX) continue;
                        if (String(band) !== String(keys[ki]).trim()) continue;
                        var bv = num(hb[keys[ki]], NaN);
                        if (!Number.isFinite(bv) || !(bv > 0)) continue;
                        clean[hsides[hsi]][band] = bv;
                        bandCount++;
                    }
                }
                if (bandCount === 0) continue;
                entries.push(clean);
            }
            entries.sort(function (a, b) { return a.t - b.t; });
            if (entries.length > HL_HISTORY_MAX_ENTRIES) entries = entries.slice(-HL_HISTORY_MAX_ENTRIES);
            if (entries.length > 0) history[hn] = entries;
        }
        var res = hlPosEmptyResult('ok', '');
        res.generatedAtMs = genMs;
        res.ageMs = Math.max(0, now - genMs);
        res.method = (typeof doc.method === 'string') ? doc.method : null;
        res.coverage = { minWalletsWithPositions: minW, minPositions: minP, maxAgeSecs: maxAgeS };
        res.sample = {
            walletsWithPositions: num(smp.walletsWithPositions, 0),
            positionsTotal: num(smp.positionsTotal, validPos),
            walletsOk: num(smp.walletsOk, 0),
            sampledWallets: num(smp.sampledWallets, 0),
            discoveredAddresses: num(smp.discoveredAddresses, 0),
            totalNotionalUsd: num(smp.totalNotionalUsd, validNotional),
            // Cakupan grid (file produksi Lane 1): posisi TANPA
            // liquidationPx dieksklusi dari array positions dan TIDAK
            // masuk grid. NaN = field tidak ada di file (jangan tampilkan).
            positionsWithLiqPx: num(smp.positionsWithLiqPx, NaN),
            positionsExcludedNoLiqPx: num(smp.positionsExcludedNoLiqPx, NaN)
        };
        res.positions = positions;
        res.history = history;
        res.historyShape = historyShape;
        res.coins = coins;
        res.validPositions = validPos;
        res.validNotionalUsd = validNotional;
        if (doc.markPrices && typeof doc.markPrices === 'object') res.markPrices = doc.markPrices;
        if (doc.stopLoss && typeof doc.stopLoss === 'object') {
            res.stopLoss = {
                stopLossOrders: num(doc.stopLoss.stopLossOrders, 0),
                triggerOrdersTotal: num(doc.stopLoss.triggerOrdersTotal, 0),
                walletsWithTriggerOrders: num(doc.stopLoss.walletsWithTriggerOrders, 0)
            };
        }
        if (res.ageMs > maxAgeS * 1000) {
            res.status = 'stale';
            res.reason = 'data basi (' + Math.round(res.ageMs / 60000) + ' mnt > ' +
                Math.round(maxAgeS / 60) + ' mnt)';
        } else if (res.sample.walletsWithPositions < minW ||
            res.sample.positionsTotal < minP) {
            res.status = 'thin';
            res.reason = 'sampel tipis (' + res.sample.walletsWithPositions +
                ' wallet / ' + res.sample.positionsTotal + ' posisi)';
        }
        return res;
    }

    /**
     * Apakah koin chart ter-cover file posisi (status 'ok' + ada >= 1
     * posisi valid untuk koin itu). Koin tak ter-cover -> state jujur
     * "data tidak tersedia untuk koin ini", TANPA fallback apa pun.
     */
    function hlCoinCovered(parsed, coin) {
        if (!parsed || parsed.status !== 'ok' || !parsed.positions) return false;
        var c = String(coin || '').toUpperCase();
        var e = parsed.positions[c];
        return !!e && (e.count || 0) >= 1;
    }

    /**
     * Bangun grid intensitas dari POSISI NYATA Hyperliquid.
     *
     * opts: {
     *   coin,          // label koin, mis. 'BTC'
     *   positions,     // {long:[{liqPx, notionalUsd}], short:[...]} snapshot
     *   history,       // [{t, markPx, long:{band:notionalUsd},
     *                  //   short:{...}}] ascending (boleh [] —> snapshot saja)
     *   markPrice,     // harga mark saat ini (jangkar default lo/hi)
     *   levels,        // jumlah level harga (default 48)
     *   lo, hi,        // tepi grid (opsional; default markPrice ±35%)
     *   snapshotTime   // detik unix kolom snapshot (default: entri histori
     *                  // terakhir + 600 dtk, atau Date.now() bila tanpa histori)
     * }
     *
     * Pemetaan (lihat header):
     *   - Level: 48 level linier merata di [lo, hi]; levelPrices = tengah
     *     level. Harga p -> level floor((p-lo)/levelHeight); di luar
     *     [lo, hi] -> digugurkan dan dihitung di `dropped`.
     *   - Kolom histori: 1 kolom per entri; harga band b di entri E =
     *     E.markPx*(1+b/100) (b integer floor(distPct); "-31"/"31" =
     *     overflow); notional band itu dijumlah ke level yang memuat
     *     harga band. Beberapa band boleh jatuh di level yang sama (dijumlah).
     *   - Kolom snapshot (paling kanan): tiap posisi nyata -> level yang
     *     memuat liqPx-nya; $ = notionalUsd posisi itu.
     *   - history < 2 entri (yang valid) -> snapshotOnly = true.
     *
     * Return: bentuk grid yang sama seperti buildIntensityGrid lama
     * {times[], levelPrices[], longGrid, shortGrid (Float64Array, flat
     * [bucket * levels + level]), maxIntensity, totals:{longUsd, shortUsd},
     * lo, hi, levelHeight, buckets, coin, source, snapshotOnly,
     * historyEntries, dropped:{positions, positionsUsd, historyCells,
     * historyUsd, historyEntries},
     * maxIntensityOverflow, overflowLong, overflowShort} — supaya sweepGrid
     * / topClusters / aggregateLevels / draw() lama tetap jalan tanpa
     * perubahan bentuk. maxIntensity HANYA dari sel non-overflow (F-05b,
     * lane 4): band histori ±31% adalah catch-all, jadi sel yang menerima
     * dolar overflow ditandai di overflowLong/Short (Uint8Array, indeks
     * sama dengan grid) dan dikecualikan dari maxIntensity + klaster maks
     * mode 'max'; dolarnya TETAP di grid + totals, dan sel catch-all
     * terbesar dilaporkan di maxIntensityOverflow.
     * totals HANYA menghitung $ yang masuk grid (in-range); yang
     * digugurkan dilaporkan di `dropped`, bukan disembunyikan.
     * Satu sel = jumlah dolar posisi SAMPEL yang ke-liquid bila harga
     * menyentuh level itu pada kolom itu.
     */
    function buildHlGrid(opts) {
        opts = opts || {};
        var levels = opts.levels > 0 ? Math.floor(opts.levels) : PRICE_LEVELS;
        var mark = num(opts.markPrice, NaN);
        var out = {
            times: [], levelPrices: [], longGrid: null, shortGrid: null,
            maxIntensity: 0, totals: { longUsd: 0, shortUsd: 0 },
            lo: 0, hi: 0, levelHeight: 0, buckets: 0,
            coin: String(opts.coin || '').toUpperCase(),
            source: 'hyperliquid-positions',
            snapshotOnly: true, historyEntries: 0,
            dropped: { positions: 0, positionsUsd: 0, historyCells: 0, historyUsd: 0, historyEntries: 0 },
            // (F-05b, lane 4) Bucket catch-all histori ±31%: sel yang
            // menerima dolar band overflow ditandai di overflowLong/
            // overflowShort dan DIKECUALIKAN dari maxIntensity — sel itu
            // tetap digambar (dolarnya nyata, di level tepi), tapi tidak
            // boleh mematok skala warna/ambang. maxIntensityOverflow =
            // sel catch-all terbesar, untuk diungkap di legend.
            maxIntensityOverflow: 0, overflowLong: null, overflowShort: null
        };
        if (!(mark > 0)) return out;
        var lo = num(opts.lo, NaN), hi = num(opts.hi, NaN);
        if (!Number.isFinite(lo) || !Number.isFinite(hi) || !(hi > lo)) {
            lo = mark * 0.65; hi = mark * 1.35;
        }
        var levelHeight = (hi - lo) / levels;
        var levelPrices = [];
        for (var l = 0; l < levels; l++) levelPrices.push(lo + (l + 0.5) * levelHeight);
        var hist = Array.isArray(opts.history) ? opts.history.slice() : [];
        hist.sort(function (a, b) { return num(a.t) - num(b.t); });
        var pos = (opts.positions && typeof opts.positions === 'object') ? opts.positions : { long: [], short: [] };
        var hasPos = (Array.isArray(pos.long) && pos.long.length > 0) ||
            (Array.isArray(pos.short) && pos.short.length > 0);
        if (hist.length === 0 && !hasPos) return out;
        var lastHistT = hist.length > 0 ? num(hist[hist.length - 1].t, 0) : 0;
        var snapT = num(opts.snapshotTime, NaN);
        if (!Number.isFinite(snapT) || !(snapT > 0)) {
            snapT = lastHistT > 0 ? lastHistT + 600 : Math.floor(Date.now() / 1000);
        }
        if (snapT <= lastHistT) snapT = lastHistT + 1;
        var nCols = hist.length + 1;
        var longGrid = new Float64Array(nCols * levels);
        var shortGrid = new Float64Array(nCols * levels);
        var ovfLong = new Uint8Array(nCols * levels);
        var ovfShort = new Uint8Array(nCols * levels);
        var times = [];
        var maxI = 0, totL = 0, totS = 0, validHist = 0;
        function levelOf(price) {
            var li = Math.floor((price - lo) / levelHeight);
            return (li >= 0 && li < levels) ? li : -1;
        }
        for (var b = 0; b < hist.length; b++) {
            var he = hist[b] || {};
            times.push(num(he.t, 0));
            var hMark = num(he.markPx, NaN);
            if (!Number.isFinite(hMark) || !(hMark > 0)) { out.dropped.historyEntries++; continue; }
            validHist++;
            var hsides = ['long', 'short'];
            for (var hs = 0; hs < hsides.length; hs++) {
                var side = hsides[hs];
                var grid = side === 'long' ? longGrid : shortGrid;
                var bands = he[side];
                if (!bands || typeof bands !== 'object') continue;
                var keys = Object.keys(bands);
                for (var k = 0; k < keys.length; k++) {
                    var band = parseInt(keys[k], 10);
                    if (!Number.isFinite(band)) continue;
                    var bv = num(bands[keys[k]], NaN);
                    if (!Number.isFinite(bv) || !(bv > 0)) continue;
                    var bp = hMark * (1 + band / 100);
                    var li = levelOf(bp);
                    if (li < 0) { out.dropped.historyCells++; out.dropped.historyUsd += bv; continue; }
                    // Band overflow ±31% = catch-all (semua posisi di luar
                    // ±30% digabung di satu band) — tandai selnya (F-05b).
                    if (band <= HL_BAND_MIN || band >= HL_BAND_MAX) {
                        (side === 'long' ? ovfLong : ovfShort)[b * levels + li] = 1;
                    }
                    grid[b * levels + li] += bv;
                    if (side === 'long') totL += bv; else totS += bv;
                }
            }
        }
        // Kolom snapshot (paling kanan): posisi nyata saat ini.
        var sb = hist.length;
        times.push(snapT);
        var psides = ['long', 'short'];
        for (var ps = 0; ps < psides.length; ps++) {
            var pside = psides[ps];
            var pgrid = pside === 'long' ? longGrid : shortGrid;
            var parr = pos[pside];
            if (!Array.isArray(parr)) continue;
            for (var pi = 0; pi < parr.length; pi++) {
                var pp = parr[pi] || {};
                var liq = num(pp.liqPx, NaN);
                var notional = num(pp.notionalUsd, NaN);
                if (!Number.isFinite(liq) || !(liq > 0)) continue;
                if (!Number.isFinite(notional) || !(notional > 0)) continue;
                var pli = levelOf(liq);
                if (pli < 0) { out.dropped.positions++; out.dropped.positionsUsd += notional; continue; }
                pgrid[sb * levels + pli] += notional;
                if (pside === 'long') totL += notional; else totS += notional;
            }
        }
        // (F-05b) maxIntensity HANYA dari sel NON-overflow (level harga
        // nyata). Sel catch-all ±31% tidak mematok skala/ambang — nilainya
        // tetap di grid + totals, dan maksnya dilaporkan terpisah di
        // maxIntensityOverflow. Satu sel bisa menerima dolar overflow DAN
        // non-overflow sekaligus — sel semacam itu ikut dikecualikan
        // (konservatif: dolarnya tercampur catch-all). Bila semua sel
        // bernilai adalah catch-all (degenerate), pakai maks keseluruhan
        // sebagai jangkar supaya heatmap tetap tergambar.
        var maxOv = 0;
        for (var ci = 0; ci < nCols * levels; ci++) {
            var lv = longGrid[ci], sv = shortGrid[ci];
            if (ovfLong[ci]) { if (lv > maxOv) maxOv = lv; }
            else if (lv > maxI) maxI = lv;
            if (ovfShort[ci]) { if (sv > maxOv) maxOv = sv; }
            else if (sv > maxI) maxI = sv;
        }
        if (!(maxI > 0) && maxOv > 0) maxI = maxOv;
        out.times = times;
        out.levelPrices = levelPrices;
        out.longGrid = longGrid;
        out.shortGrid = shortGrid;
        out.maxIntensity = maxI;
        out.maxIntensityOverflow = maxOv;
        out.overflowLong = ovfLong;
        out.overflowShort = ovfShort;
        out.totals = { longUsd: totL, shortUsd: totS };
        out.lo = lo; out.hi = hi; out.levelHeight = levelHeight; out.buckets = nCols;
        out.snapshotOnly = validHist < 2;
        out.historyEntries = hist.length;
        return out;
    }


    /** Total intensitas per level (dijumlahkan sepanjang waktu — atau,
     * bila mode === 'max', nilai kolom TERKUAT per level).
     * 'max' dipakai grid posisi nyata: kolom histori adalah STOK posisi
     * yang sama yang bertahan antar entri — menjumlahkannya menghitung
     * posisi yang sama berkali-kali (satu posisi yang terbuka 2 jam
     * muncul di ~12 entri histori). 'sum' (default) = perilaku lama
     * untuk grid arus (dOI), yang tiap bucket-nya aliran berbeda. */
    function aggregateLevels(grid, levels, mode, overflowMask) {
        var perLevel = new Float64Array(levels);
        if (!grid) return perLevel;
        var buckets = Math.floor(grid.length / levels);
        for (var b = 0; b < buckets; b++) {
            for (var l = 0; l < levels; l++) {
                var v = grid[b * levels + l];
                // (F-05b) Mode 'max' (jalur browser): sel catch-all ±31%
                // bukan level harga nyata — jangan jadi klaster maks.
                // Mode 'sum' (legacy/backtest) tetap menjumlah semua dolar.
                if (mode === 'max') {
                    if (overflowMask && overflowMask[b * levels + l]) continue;
                    if (v > perLevel[l]) perLevel[l] = v;
                }
                else perLevel[l] += v;
            }
        }
        return perLevel;
    }

    /**
     * Klaster maks: level long terkuat di BAWAH harga saat ini dan level short
     * terkuat di ATAS harga saat ini. Return [{side, price, value, level}].
     * `range` (opsional {minPrice, maxPrice}): bila diberikan, hanya level
     * di dalam rentang itu yang lolos — dipakai browser supaya klaster
     * maks + pill-nya selalu duduk di garis yang terlihat di chart.
     * Tanpa `range`, semua level lolos (perilaku lama, dipakai tes).
     * `mode` (opsional): 'sum' (default, jumlah semua kolom) atau 'max'
     * (nilai kolom terkuat per level — dipakai grid posisi nyata, lihat
     * aggregateLevels).
     */
    function topClusters(gridObj, currentPrice, count, range, mode) {
        count = count > 0 ? count : 1;
        var out = [];
        if (!gridObj || !gridObj.longGrid || !gridObj.shortGrid) return out;
        if (!(currentPrice > 0)) return out;
        var levels = gridObj.levelPrices.length;
        var aggL = aggregateLevels(gridObj.longGrid, levels, mode, gridObj.overflowLong);
        var aggS = aggregateLevels(gridObj.shortGrid, levels, mode, gridObj.overflowShort);
        // Bucket tempat intensitas level itu paling besar — dipakai menjangkar
        // pill callout secara horizontal (di kolom waktu klasternya).
        function peakTime(grid, level, overflowMask) {
            var best = -1, bestV = 0;
            var buckets = Math.floor(grid.length / levels);
            for (var b = 0; b < buckets; b++) {
                // (F-05b) Jangan jangkar pill ke kolom catch-all.
                if (overflowMask && overflowMask[b * levels + level]) continue;
                var v = grid[b * levels + level];
                if (v > bestV) { bestV = v; best = b; }
            }
            if (best < 0 || !gridObj.times) return null;
            return gridObj.times[best];
        }
        function topN(agg, grid, wantBelow, overflowMask) {
            var best = [];
            for (var l = 0; l < levels; l++) {
                var p = gridObj.levelPrices[l];
                if (wantBelow ? p >= currentPrice : p <= currentPrice) continue;
                if (range) {
                    if (range.minPrice != null && p < range.minPrice) continue;
                    if (range.maxPrice != null && p > range.maxPrice) continue;
                }
                best.push({ level: l, price: p, value: agg[l], time: peakTime(grid, l, overflowMask) });
            }
            best.sort(function (a, b) { return b.value - a.value; });
            return best.slice(0, count);
        }
        var longs = topN(aggL, gridObj.longGrid, true, gridObj.overflowLong);
        var shorts = topN(aggS, gridObj.shortGrid, false, gridObj.overflowShort);
        for (var i = 0; i < longs.length; i++) out.push({ side: 'long', price: longs[i].price, value: longs[i].value, level: longs[i].level, time: longs[i].time });
        for (var j = 0; j < shorts.length; j++) out.push({ side: 'short', price: shorts[j].price, value: shorts[j].value, level: shorts[j].level, time: shorts[j].time });
        return out;
    }

    /**
     * Sapuan klaster (sweep expiry): sel yang levelnya sudah dilewati harga
     * setelah terbentuk dianggap sudah terlikuidasi dan dihapus dari grid.
     *
     * gridObj: hasil buildHlGrid (tidak diubah — return salinan).
     * path: [{t (detik), lo, hi}] ascending — rentang harga yang dilewati
     * SETELAH grid terbentuk (close candle: lo=low, hi=high; mark terakhir:
     * lo=hi=mark). Satu sel (bucket b, level l) terbentuk di times[b];
     * ia tersapu bila:
     *   long  (level di bawah harga entry): min lo setelah times[b] <= level
     *   short (level di atas harga entry): max hi setelah times[b] >= level
     * Return: salinan gridObj dengan sel tersapu di-nol-kan, maxIntensity
     * dihitung ulang atas sel yang tersisa, dan swept = jumlah sel dihapus.
     */
    function sweepGrid(gridObj, path) {
        var out = {
            times: gridObj ? gridObj.times : [],
            levelPrices: gridObj ? gridObj.levelPrices : [],
            longGrid: null, shortGrid: null,
            maxIntensity: 0, totals: gridObj ? gridObj.totals : { longUsd: 0, shortUsd: 0 },
            lo: gridObj ? gridObj.lo : 0, hi: gridObj ? gridObj.hi : 0,
            levelHeight: gridObj ? gridObj.levelHeight : 0,
            buckets: gridObj ? gridObj.buckets : 0, swept: 0,
            source: gridObj ? gridObj.source : null,
            coin: gridObj ? gridObj.coin : null,
            snapshotOnly: gridObj ? gridObj.snapshotOnly : false,
            historyEntries: gridObj ? (gridObj.historyEntries || 0) : 0,
            // (F-05a, lane 4) dropped DULU HILANG di sini — refresh()
            // mengganti S.grid dengan hasil sweep, jadi legend tidak bisa
            // lagi membaca angka posisi ter-drop. Salin apa adanya.
            dropped: gridObj && gridObj.dropped ? {
                positions: gridObj.dropped.positions || 0,
                positionsUsd: gridObj.dropped.positionsUsd || 0,
                historyCells: gridObj.dropped.historyCells || 0,
                historyUsd: gridObj.dropped.historyUsd || 0,
                historyEntries: gridObj.dropped.historyEntries || 0
            } : { positions: 0, positionsUsd: 0, historyCells: 0, historyUsd: 0, historyEntries: 0 },
            // (F-05b) Mask overflow ikut disalin — skala pasca-sweep tetap
            // tidak dipatok sel catch-all.
            maxIntensityOverflow: gridObj ? (gridObj.maxIntensityOverflow || 0) : 0,
            overflowLong: gridObj && gridObj.overflowLong ? gridObj.overflowLong.slice() : null,
            overflowShort: gridObj && gridObj.overflowShort ? gridObj.overflowShort.slice() : null
        };
        if (!gridObj || !gridObj.longGrid || !gridObj.shortGrid) return out;
        if (!Array.isArray(path) || path.length === 0) {
            out.longGrid = gridObj.longGrid.slice();
            out.shortGrid = gridObj.shortGrid.slice();
            out.maxIntensity = gridObj.maxIntensity;
            out.maxIntensityOverflow = gridObj.maxIntensityOverflow || 0;
            return out;
        }
        var levels = gridObj.levelPrices.length;
        var buckets = gridObj.buckets;
        // Urutkan path berdasarkan waktu; suffix min(lo) / max(hi).
        var p = path.slice().sort(function (a, b) { return num(a.t) - num(b.t); });
        var n = p.length;
        var sufMin = new Float64Array(n + 1), sufMax = new Float64Array(n + 1);
        sufMin[n] = Infinity; sufMax[n] = -Infinity;
        for (var i = n - 1; i >= 0; i--) {
            var loI = num(p[i].lo, num(p[i].price, NaN));
            var hiI = num(p[i].hi, num(p[i].price, NaN));
            sufMin[i] = Math.min(loI, sufMin[i + 1]);
            sufMax[i] = Math.max(hiI, sufMax[i + 1]);
        }
        function firstAfter(t) {
            var a = 0, b = n - 1, ans = n;
            while (a <= b) {
                var m = (a + b) >> 1;
                if (num(p[m].t) > t) { ans = m; b = m - 1; }
                else a = m + 1;
            }
            return ans;
        }
        var newLong = gridObj.longGrid.slice();
        var newShort = gridObj.shortGrid.slice();
        var swept = 0, newMax = 0, newMaxOv = 0;
        for (var bIdx = 0; bIdx < buckets; bIdx++) {
            var idx = firstAfter(gridObj.times[bIdx]);
            if (idx >= n) continue; // belum ada harga setelah sel terbentuk
            var mn = sufMin[idx], mx = sufMax[idx];
            for (var l = 0; l < levels; l++) {
                var price = gridObj.levelPrices[l];
                var li = bIdx * levels + l;
                if (newLong[li] > 0 && Number.isFinite(mn) && mn <= price) {
                    newLong[li] = 0;
                    swept++;
                }
                if (newShort[li] > 0 && Number.isFinite(mx) && mx >= price) {
                    newShort[li] = 0;
                    swept++;
                }
            }
        }
        // (F-05b) Hitung ulang jangkar skala dari sel non-overflow yang
        // tersisa; sel catch-all dihitung terpisah (fallback degenerate
        // sama seperti buildHlGrid).
        for (var k = 0; k < newLong.length; k++) {
            var ovL = out.overflowLong && out.overflowLong[k];
            var ovS = out.overflowShort && out.overflowShort[k];
            if (ovL) { if (newLong[k] > newMaxOv) newMaxOv = newLong[k]; }
            else if (newLong[k] > newMax) newMax = newLong[k];
            if (ovS) { if (newShort[k] > newMaxOv) newMaxOv = newShort[k]; }
            else if (newShort[k] > newMax) newMax = newShort[k];
        }
        if (!(newMax > 0) && newMaxOv > 0) newMax = newMaxOv;
        out.longGrid = newLong;
        out.shortGrid = newShort;
        out.maxIntensity = newMax;
        out.maxIntensityOverflow = newMaxOv;
        out.swept = swept;
        return out;
    }

    /** Total intensitas grid dalam ±tolPct dari sebuah harga (untuk backtest). */
    function clusterValueNear(gridObj, side, price, tolPct) {
        if (!gridObj || !(price > 0) || !(tolPct > 0)) return 0;
        var grid = side === 'short' ? gridObj.shortGrid : gridObj.longGrid;
        if (!grid) return 0;
        var levels = gridObj.levelPrices.length;
        var tol = price * tolPct;
        var sum = 0;
        var agg = aggregateLevels(grid, levels);
        for (var l = 0; l < levels; l++) {
            if (Math.abs(gridObj.levelPrices[l] - price) <= tol) sum += agg[l];
        }
        return sum;
    }

    function formatUsdShort(v) {
        if (!Number.isFinite(v) || v <= 0) return '0';
        if (v >= 1e9) return (v / 1e9).toFixed(2) + ' Mlr';
        if (v >= 1e6) return (v / 1e6).toFixed(2) + ' jt';
        if (v >= 1e3) return (v / 1e3).toFixed(1) + ' rb';
        return String(Math.round(v));
    }

    function formatUsdCompact(v) {
        if (!Number.isFinite(v) || v <= 0) return '$0';
        if (v >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
        if (v >= 1e6) return '$' + (v / 1e6).toFixed(2) + 'M';
        if (v >= 1e3) return '$' + (v / 1e3).toFixed(1) + 'K';
        return '$' + String(Math.round(v));
    }

    function formatPriceShort(p) {
        if (!Number.isFinite(p) || p <= 0) return '—';
        if (p >= 1000) return p.toLocaleString('en-US', { maximumFractionDigits: 0 });
        if (p >= 10) return p.toLocaleString('en-US', { maximumFractionDigits: 2 });
        return String(p);
    }

    function formatClock(ms) {
        try {
            var d = new Date(ms);
            var h = String(d.getHours()).padStart(2, '0');
            var m = String(d.getMinutes()).padStart(2, '0');
            var s = String(d.getSeconds()).padStart(2, '0');
            return h + ':' + m + ':' + s;
        } catch (e) { return '—'; }
    }

    /* ========================== BROWSER GLUE ========================== */
    /* Semua di bawah ini hanya jalan di browser (typeof window check di
     * tiap entry point). Inti murni di atas tetap bisa di-require Node. */

    var HAS_DOM = (typeof window !== 'undefined' && typeof document !== 'undefined');
    var FETCH_TIMEOUT_MS = 10000;
    var POLL_MS = 15000;          // refresh grid posisi + garis wallet
    var HL_POLL_MS = 60000;       // refresh garis likuidasi wallet bandar
    var EVENT_TTL_MS = 10 * 60 * 1000;
    var MAX_EVENTS = 200;
    var STORE_KEY = 'masako_liq_heatmap_v1';

    function fetchJson(url, options) {
        if (typeof fetch !== 'function') return Promise.reject(new Error('FETCH_UNAVAILABLE'));
        var ctrl = null, timer = null;
        try {
            if (typeof AbortController !== 'undefined') {
                ctrl = new AbortController();
                timer = setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, FETCH_TIMEOUT_MS);
            }
        } catch (e) { /* abaikan */ }
        var opts = options || {};
        if (ctrl) opts.signal = ctrl.signal;
        return fetch(url, opts).then(function (res) {
            if (timer) clearTimeout(timer);
            if (!res || !res.ok) throw new Error('HTTP_' + (res ? res.status : 'NO_RESPONSE'));
            return res.json();
        }).catch(function (e) {
            if (timer) clearTimeout(timer);
            throw e;
        });
    }

    function safeLoad(key, fallback) {
        try {
            if (typeof safeLoadFn === 'function') return safeLoadFn(key, fallback);
        } catch (e) {}
        try {
            var raw = window.localStorage.getItem(key);
            if (raw == null) return fallback;
            return JSON.parse(raw);
        } catch (e) { return fallback; }
    }
    function safeStoreFn(key, value) {
        try {
            if (typeof safeStore === 'function') { safeStore(key, value, 1); return; }
        } catch (e) {}
        try { window.localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
    }

    // Klines 15m -> [{time, open, high, low, close, vol}]. Dipakai hanya bila
    // AppState.candles bukan 15m / kurang dari 96 bar (heatmap selalu 15m).
    function fetchKlines15m(symbol) {
        var url = 'https://fapi.binance.com/fapi/v1/klines?symbol=' + symbol + '&interval=15m&limit=100';
        return fetchJson(url).then(function (rows) {
            var out = normalizeKlines(rows);
            if (out.length < 10) throw new Error('KLINES_TOO_SHORT');
            return { source: 'Binance', rows: out };
        }).catch(function () {
            var burl = 'https://api.bybit.com/v5/market/kline?category=linear&symbol=' + symbol + '&interval=15&limit=100';
            return fetchJson(burl).then(function (j) {
                var list = j && j.result && Array.isArray(j.result.list) ? j.result.list : null;
                if (!list || list.length === 0) throw new Error('BYBIT_KLINE_EMPTY');
                if (j.retCode !== 0 && j.retCode !== '0') throw new Error('BYBIT_KLINE_' + j.retCode);
                var rows = [];
                for (var i = 0; i < list.length; i++) {
                    var e = list[i];
                    if (!Array.isArray(e) || e.length < 6) continue;
                    rows.push([Number(e[0]), String(e[1]), String(e[2]), String(e[3]), String(e[4]), String(e[5])]);
                }
                rows.sort(function (a, b) { return a[0] - b[0]; });
                var out = normalizeKlines(rows);
                if (out.length < 10) throw new Error('KLINES_TOO_SHORT');
                return { source: 'Bybit', rows: out };
            });
        });
    }

    function normalizeKlines(rows) {
        var out = [];
        if (!Array.isArray(rows)) return out;
        for (var i = 0; i < rows.length; i++) {
            var r = rows[i];
            if (!Array.isArray(r) || r.length < 6) continue;
            var t = Math.floor(Number(r[0]) / 1000);
            var o = Number(r[1]), h = Number(r[2]), l = Number(r[3]), c = Number(r[4]);
            if (!Number.isFinite(t) || t <= 0) continue;
            if (![o, h, l, c].every(Number.isFinite) || !(c > 0)) continue;
            out.push({ time: t, open: o, high: h, low: l, close: c, vol: Number(r[5]) || 0 });
        }
        return out;
    }

    /* ---------- Hyperliquid: harga likuidasi PASTI wallet bandar ---------- */

    function hlInfo(payload) {
        return fetchJson('https://api.hyperliquid.xyz/info', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
    }

    function mapLimit(items, limit, fn) {
        var idx = 0;
        var out = new Array(items.length);
        function worker() {
            if (idx >= items.length) return Promise.resolve();
            var i = idx++;
            return Promise.resolve().then(function () { return fn(items[i]); }).then(function (v) {
                out[i] = v;
            }).then(worker);
        }
        var workers = [];
        for (var k = 0; k < Math.min(limit, items.length); k++) workers.push(worker());
        return Promise.all(workers).then(function () { return out; });
    }

    // Return [{label, side, liqPrice, notional}] untuk posisi coin `base`
    // (mis. 'BTC') di semua wallet bandar. liquidationPx = data asli.
    function fetchHlLiquidations(base) {
        var wallets = [];
        try {
            if (root.BandarFallback && Array.isArray(root.BandarFallback.HYPE_WALLETS)) {
                wallets = root.BandarFallback.HYPE_WALLETS;
            } else if (typeof BandarFallback !== 'undefined' && BandarFallback && Array.isArray(BandarFallback.HYPE_WALLETS)) {
                wallets = BandarFallback.HYPE_WALLETS;
            }
        } catch (e) { wallets = []; }
        if (wallets.length === 0) return Promise.resolve([]);
        return mapLimit(wallets, 4, function (w) {
            return hlInfo({ type: 'clearinghouseState', user: w.address }).then(function (st) {
                var positions = (st && Array.isArray(st.assetPositions)) ? st.assetPositions : [];
                var found = [];
                for (var i = 0; i < positions.length; i++) {
                    var pos = positions[i].position || positions[i];
                    if (String(pos.coin || '') !== base) continue;
                    var szi = num(pos.szi, 0);
                    var liq = num(pos.liquidationPx, NaN);
                    var pv = num(pos.positionValue, 0);
                    if (szi === 0 || !Number.isFinite(liq) || liq <= 0) continue;
                    found.push({
                        label: w.label, side: szi > 0 ? 'long' : 'short',
                        liqPrice: liq, notional: Math.abs(pv), size: Math.abs(szi)
                    });
                }
                return found;
            }).catch(function () { return []; });
        }).then(function (parts) {
            var out = [];
            for (var i = 0; i < parts.length; i++) {
                for (var j = 0; j < parts[i].length; j++) out.push(parts[i][j]);
            }
            return out;
        });
    }

    /* ============================ RENDER + UI ============================ */

    // Ramp warna ala Coinglass: ungu (rendah) -> teal/cyan -> kuning (tinggi).
    var RAMP_STOPS = [
        { t: 0.00, c: [76, 29, 149] },
        { t: 0.35, c: [13, 148, 136] },
        { t: 0.60, c: [34, 211, 238] },
        { t: 0.85, c: [250, 204, 21] },
        { t: 1.00, c: [253, 224, 71] }
    ];

    function intensityColor(n, alpha) {
        if (!(n > 0)) return 'rgba(76,29,149,0)';
        var a = (alpha == null) ? 0.8 : alpha;
        var i = 0;
        while (i < RAMP_STOPS.length - 2 && n > RAMP_STOPS[i + 1].t) i++;
        var s0 = RAMP_STOPS[i], s1 = RAMP_STOPS[i + 1];
        var f = (n - s0.t) / Math.max(1e-9, s1.t - s0.t);
        f = Math.min(1, Math.max(0, f));
        var r = Math.round(s0.c[0] + (s1.c[0] - s0.c[0]) * f);
        var g = Math.round(s0.c[1] + (s1.c[1] - s0.c[1]) * f);
        var b = Math.round(s0.c[2] + (s1.c[2] - s0.c[2]) * f);
        return 'rgba(' + r + ',' + g + ',' + b + ',' + a + ')';
    }

    /* ---- Singleton browser ---- */
    var Heatmap = null;

    if (HAS_DOM) {
        Heatmap = (function () {
            var S = {
                session: 0,
                visible: true,
                pair: 'BTCUSDT',
                base: 'BTC',
                grid: null,
                clusters: [],
                hlLines: [],
                events: [],
                posData: null,     // hasil parseHlPositionsData (cache 5 mnt)
                posFetchedAt: 0,   // ms terakhir fetch file posisi
                posStatus: 'missing', // ok | thin | stale | invalid | missing
                posCoins: [],      // koin ter-cover file (refresh terakhir)
                coinCovered: false, // koin chart ada di file posisi
                posSnapshotOnly: false, // histori < 2 entri -> kolom snapshot saja
                sweepPath: null,       // [{t, lo, hi}] rentang harga pasca-grid
                sweptCount: 0,         // sel yang terhapus karena tersapu
                renderThreshold: 0.85, // ambang tampil sel (log-normalisasi)
                renderThresholdUsd: 0, // nilai dolar pada ambang tampil
                status: 'idle', // idle | loading | ok | error | unavailable
                errorMsg: '',
                updatedAt: 0,
                pollTimer: null,
                hlTimer: null,
                tickTimer: null,
                ws: null,
                wsRetryTimer: null,
                wsRetryMs: 2000,
                canvas: null,
                ctx: null,
                chartEl: null,
                toggleEl: null,
                legendEl: null,
                pillShortEl: null,
                pillLongEl: null,
                chipsEl: null,
                clusterLines: [],
                hlPriceLines: [],
                chartRef: null,
                dirty: true,
                rafId: 0,
                lastCandleKey: '',
                lastCandleClose: 0,
                ro: null,
                jumpObs: null,     // observer tombol "kembali ke live"
                jumpBtn: null,     // node tombol yang sedang diobservasi
                attached: false
            };

            function loadVisiblePref() {
                var v = safeLoad(STORE_KEY, null);
                if (v && typeof v.visible === 'boolean') return v.visible;
                return true; // default AKTIF — Izka mau langsung lihat hasilnya
            }

            function saveVisiblePref() {
                safeStoreFn(STORE_KEY, { visible: S.visible });
            }

            function getChart() {
                try {
                    if (typeof chart !== 'undefined' && chart) return chart;
                } catch (e) {}
                try {
                    if (root.chart) return root.chart;
                } catch (e) {}
                return null;
            }

            function getCandleSeries() {
                try {
                    if (typeof series !== 'undefined' && series && series.candle) return series.candle;
                } catch (e) {}
                try {
                    if (root.series && root.series.candle) return root.series.candle;
                } catch (e) {}
                return null;
            }

            function getAppState() {
                try {
                    if (typeof AppState !== 'undefined' && AppState) return AppState;
                } catch (e) {}
                try {
                    if (root.AppState) return root.AppState;
                } catch (e) {}
                return null;
            }

            function el(id) {
                try { return document.getElementById(id); } catch (e) { return null; }
            }

            function makeEl(tag, cls, text) {
                var d = document.createElement(tag);
                if (cls) d.className = cls;
                if (text != null) d.textContent = text;
                return d;
            }

            /* ---------- DOM overlay ---------- */

            // (F-01, lane 4) main.js changeConfig() me-reset chart dengan
            // replaceChildren() pada #main-chart — semua node overlay
            // (canvas/toggle/pill/chips) DIHANCURKAN, tapi referensi S.*
            // tetap truthy sehingga guard lama `if (!S.canvas)` tidak
            // pernah membuat ulang. Cek keterikatan ke dokumen, bukan
            // sekadar keberadaan referensi.
            function domGone(node) {
                if (!node) return true;
                try { return !document.contains(node); } catch (e) { return false; }
            }

            function ensureDom() {
                var main = el('main-chart');
                var rsi = el('rsi-chart');
                if (!main) return false;
                if (domGone(S.canvas)) {
                    var cv = document.createElement('canvas');
                    cv.id = 'liq-heatmap-canvas';
                    cv.setAttribute('aria-hidden', 'true');
                    S.canvas = cv;
                    S.ctx = cv.getContext('2d');
                    main.insertBefore(cv, main.firstChild);
                }
                if (domGone(S.toggleEl)) {
                    var btn = makeEl('button', 'liq-toggle', '');
                    btn.type = 'button';
                    btn.id = 'liq-toggle';
                    btn.setAttribute('aria-pressed', S.visible ? 'true' : 'false');
                    btn.setAttribute('aria-label', 'Peta Panas Likuidasi (posisi nyata Hyperliquid) — nyalakan/matikan');
                    btn.setAttribute('title', 'Peta Panas Likuidasi — posisi nyata Hyperliquid (bukan data Coinglass)');
                    // Ikon saja, tanpa teks: pill "Heatmap Aktif" menutupi
                    // chart dan tidak berguna (status terlihat dari legend).
                    btn.innerHTML = '<svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true" focusable="false"><rect x="2" y="10" width="4" height="8" rx="1" fill="#4c1d95"/><rect x="8" y="6" width="4" height="12" rx="1" fill="#22d3ee"/><rect x="14" y="2" width="4" height="16" rx="1" fill="#facc15"/></svg>';
                    btn.addEventListener('click', function () { setVisible(!S.visible); });
                    S.toggleEl = btn;
                    main.appendChild(btn);
                }
                if (domGone(S.pillShortEl) || domGone(S.pillLongEl) || domGone(S.chipsEl)) {
                    // Buat ulang ketiganya sekaligus: ketiganya anak
                    // #main-chart yang sama — bila satu detached, ketiganya
                    // sudah dihancurkan reset yang sama. Node lama yang
                    // masih menempel (bila ada) dibuang dulu supaya tidak
                    // ada id ganda.
                    [S.pillShortEl, S.pillLongEl, S.chipsEl].forEach(function (n) {
                        try { if (n && n.parentNode) n.parentNode.removeChild(n); } catch (e) {}
                    });
                    S.pillShortEl = makeEl('div', 'liq-pill liq-pill-short is-hidden', '');
                    S.pillShortEl.id = 'liq-pill-short';
                    main.appendChild(S.pillShortEl);
                    S.pillLongEl = makeEl('div', 'liq-pill liq-pill-long is-hidden', '');
                    S.pillLongEl.id = 'liq-pill-long';
                    main.appendChild(S.pillLongEl);
                    S.chipsEl = makeEl('div', 'liq-hl-chips', '');
                    S.chipsEl.id = 'liq-hl-chips';
                    main.appendChild(S.chipsEl);
                }
                // Legend hidup sebagai sibling #rsi-chart (bukan anaknya),
                // jadi replaceChildren() #rsi-chart tidak menghancurkannya
                // — tapi tetap cek keterikatan supaya tahan terhadap reset
                // layout lain di masa depan.
                if (domGone(S.legendEl) && rsi && rsi.parentNode) {
                    var leg = makeEl('div', 'liq-legend', '');
                    leg.id = 'liq-legend';
                    rsi.parentNode.insertBefore(leg, rsi);
                    S.legendEl = leg;
                    // Legend mengubah tinggi #main-chart (flex) saat isinya
                    // wrap — beri tahu chart agar tinggi LWC ikut menyesuaikan.
                    try {
                        if (typeof ResizeObserver !== 'undefined') {
                            var legRO = new ResizeObserver(function () {
                                try {
                                    if (typeof applyChartSize === 'function') applyChartSize();
                                    else if (typeof window !== 'undefined' && typeof window.applyChartSize === 'function') window.applyChartSize();
                                } catch (e) { /* non-fatal */ }
                            });
                            legRO.observe(leg);
                        }
                    } catch (e) { /* non-fatal */ }
                }
                syncToggleUi();
                return true;
            }

            function syncToggleUi() {
                if (!S.toggleEl) return;
                S.toggleEl.setAttribute('aria-pressed', S.visible ? 'true' : 'false');
                // Tanpa teks: tombol hanya ikon; status dibaca dari
                // aria-pressed + gaya is-off, dan dari legend di bawah chart.
                S.toggleEl.classList.toggle('is-off', !S.visible);
                if (S.canvas) S.canvas.style.display = S.visible ? '' : 'none';
                if (S.pillShortEl) S.pillShortEl.classList.toggle('is-hidden', !S.visible);
                if (S.pillLongEl) S.pillLongEl.classList.toggle('is-hidden', !S.visible);
                if (S.chipsEl) S.chipsEl.style.display = S.visible ? '' : 'none';
                if (S.legendEl) S.legendEl.classList.toggle('is-off', !S.visible);
            }

            /* ---------- attach ke chart ---------- */

            function attachChart() {
                if (!HAS_DOM) return false;
                var c = getChart();
                if (!c) return false;
                if (!ensureDom()) return false;
                // Canvas heatmap di BELAKANG chart LWC (background chart
                // dibuat transparan di chartSetup.js) — grid + candle LWC
                // tetap di atas heatmap.
                try {
                    var main = el('main-chart');
                    if (main) {
                        for (var i = 0; i < main.children.length; i++) {
                            var ch = main.children[i];
                            if (ch !== S.canvas && ch !== S.toggleEl && ch !== S.pillShortEl &&
                                ch !== S.pillLongEl && ch !== S.chipsEl) {
                                ch.style.position = 'relative';
                                ch.style.zIndex = '2';
                            }
                        }
                    }
                } catch (e) { /* non-fatal */ }
                if (S.chartRef !== c) {
                    S.chartRef = c;
                    try {
                        c.timeScale().subscribeVisibleLogicalRangeChange(function () { markDirty(); });
                    } catch (e) { /* non-fatal */ }
                    try {
                        if (S.ro) S.ro.disconnect();
                        var mainEl = el('main-chart');
                        if (mainEl && typeof ResizeObserver !== 'undefined') {
                            S.ro = new ResizeObserver(function () { markDirty(); });
                            S.ro.observe(mainEl);
                        }
                    } catch (e) { /* non-fatal */ }
                }
                S.attached = true;
                // Tombol "kembali ke live" situs (chart-jump-right, kiri atas,
                // z-index 35) menutupi toggle saat muncul (user pan menjauhi
                // live edge) — geser toggle ke bawah saat tombol itu tampil.
                // (F-01) Tombol itu ikut dihancurkan replaceChildren() dan
                // dibuat ulang — observer lama mengawasi node detached, jadi
                // amati ulang bila node-nya berganti.
                try {
                    var jumpBtn = document.getElementById('chart-jump-right');
                    if (jumpBtn && typeof MutationObserver !== 'undefined' && (!S.jumpObs || S.jumpBtn !== jumpBtn)) {
                        try { if (S.jumpObs) S.jumpObs.disconnect(); } catch (e0) {}
                        S.jumpBtn = jumpBtn;
                        var syncTogglePos = function () {
                            try {
                                if (!S.toggleEl) return;
                                var shown = jumpBtn.classList && jumpBtn.classList.contains('show');
                                S.toggleEl.style.top = shown ? '56px' : '8px';
                                markDirty();
                            } catch (e) { /* non-fatal */ }
                        };
                        S.jumpObs = new MutationObserver(syncTogglePos);
                        S.jumpObs.observe(jumpBtn, { attributes: true, attributeFilter: ['class'] });
                        syncTogglePos();
                    }
                } catch (e) { /* non-fatal */ }
                markDirty();
                return true;
            }

            /* ---------- data ---------- */

            function currentPrice() {
                var st = getAppState();
                if (st && Number.isFinite(st.price) && st.price > 0) return st.price;
                if (S.grid && S.grid.times.length > 0) return 0;
                return 0;
            }

            function pickCandles() {
                var st = getAppState();
                if (st && st.g_tf === '15m' && Array.isArray(st.candles) && st.candles.length >= 20) {
                    return st.candles.slice(-BUCKETS_24H);
                }
                return null;
            }

            /* ---------- data posisi nyata (Hyperliquid, HL-only) ---------- */

            // Fetch data/hyperliquid-positions.json (cache 5 menit — file
            // berubah tiap 10 menit; refresh() jalan tiap 15 dtk, jadi
            // tanpa cache ini akan men-download file berkali-kali).
            // Gagal total (404 / network) BUKAN error chart: status
            // 'missing' -> state jujur "data tidak tersedia", tanpa grid.
            function fetchHlPositions() {
                var now = Date.now();
                if (S.posData && (now - S.posFetchedAt) < 5 * 60 * 1000) {
                    return Promise.resolve(S.posData);
                }
                return fetchJson(HL_POSITIONS_URL, { cache: 'no-store' }).then(function (doc) {
                    var parsed = parseHlPositionsData(doc, Date.now());
                    S.posData = parsed;
                    S.posFetchedAt = Date.now();
                    return parsed;
                }).catch(function () {
                    var parsed = hlPosEmptyResult('missing', 'file tidak ada / gagal fetch');
                    S.posData = parsed;
                    S.posFetchedAt = Date.now();
                    return parsed;
                });
            }

            function posUnavailableReason(pos) {
                if (!pos) return 'file data posisi tidak ada';
                if (pos.status === 'stale') return 'data posisi Hyperliquid basi (' + (pos.reason || '') + ')';
                if (pos.status === 'thin') return 'sampel posisi Hyperliquid tipis (' + (pos.reason || '') + ')';
                if (pos.status === 'invalid') return 'file data posisi rusak (' + (pos.reason || '') + ')';
                if (pos.status === 'missing') return 'file data posisi tidak ada';
                return pos.reason || 'data posisi tidak tersedia';
            }

            // Rentang harga yang sedang terlihat di chart (LWC priceScale),
            // supaya klaster maks + pill-nya selalu duduk di garis yang
            // terlihat. (F-02, lane 4) priceScale().getVisibleRange()
            // TIDAK ADA di LWC 4.1.1 (hanya time scale yang punya
            // getVisibleRange — Lane 3: grep bundle + probe CDP). Rentang
            // diturunkan dari API yang ADA:
            //  (1) SERIES API cs.coordinateToPrice() di tepi plot (eksak;
            //      AWAS: priceScale().coordinateToPrice TIDAK ADA — yang
            //      punya coordinateToPrice adalah series-nya sendiri,
            //      dibuktikan probe CDP lane 4);
            //  (2) timeScale().getVisibleRange() + high/low candle di
            //      jendela itu (+padding 2%);
            //  (3) high/low semua candle yang diketahui (+padding 2%);
            //  (4) fallback terakhir ±5% dari harga saat ini.
            function visiblePriceRange(px) {
                try {
                    var cs = getCandleSeries();
                    var c = getChart();
                    if (cs && c && typeof cs.coordinateToPrice === 'function') {
                        var main = el('main-chart');
                        var ph = 0;
                        if (main && main.clientHeight > 0) {
                            var tsh = 0;
                            try { tsh = c.timeScale().height() || 0; } catch (e0) {}
                            ph = main.clientHeight - tsh;
                        }
                        if (ph > 0) {
                            var pTop = cs.coordinateToPrice(0);
                            var pBot = cs.coordinateToPrice(ph);
                            if (Number.isFinite(pTop) && Number.isFinite(pBot) && pTop > pBot) {
                                return { minPrice: pBot, maxPrice: pTop };
                            }
                        }
                    }
                } catch (e) { /* jatuh ke fallback candle */ }
                try {
                    var rows = null;
                    if (Array.isArray(S.sweepPath) && S.sweepPath.length > 0) rows = S.sweepPath;
                    else {
                        var pc = pickCandles();
                        if (pc) rows = pc.map(function (k) { return { t: k.time, lo: k.low, hi: k.high }; });
                    }
                    if (rows && rows.length > 0) {
                        var from = null, to = null;
                        try {
                            var cc = getChart();
                            if (cc && typeof cc.timeScale === 'function') {
                                var vr = cc.timeScale().getVisibleRange();
                                if (vr && Number.isFinite(vr.from) && Number.isFinite(vr.to) && vr.to > vr.from) {
                                    from = vr.from; to = vr.to;
                                }
                            }
                        } catch (e1) {}
                        var mn = Infinity, mx = -Infinity, n = 0;
                        for (var i = 0; i < rows.length; i++) {
                            var r = rows[i] || {};
                            if (from != null && (r.t < from || r.t > to)) continue;
                            if (Number.isFinite(r.lo) && r.lo < mn) mn = r.lo;
                            if (Number.isFinite(r.hi) && r.hi > mx) mx = r.hi;
                            n++;
                        }
                        if (n === 0) { // jendela terlihat tak berisi candle — pakai semua
                            mn = Infinity; mx = -Infinity;
                            for (var j = 0; j < rows.length; j++) {
                                var r2 = rows[j] || {};
                                if (Number.isFinite(r2.lo) && r2.lo < mn) mn = r2.lo;
                                if (Number.isFinite(r2.hi) && r2.hi > mx) mx = r2.hi;
                            }
                        }
                        if (px > 0) { if (px < mn) mn = px; if (px > mx) mx = px; }
                        if (Number.isFinite(mn) && Number.isFinite(mx) && mx > mn) {
                            return { minPrice: mn * 0.98, maxPrice: mx * 1.02 };
                        }
                    }
                } catch (e2) { /* fallback terakhir */ }
                if (px > 0) return { minPrice: px * 0.95, maxPrice: px * 1.05 };
                return null;
            }

            function setUnavailable(reason) {
                S.grid = null;
                S.clusters = [];
                S.coinCovered = false;
                S.status = 'unavailable';
                S.errorMsg = reason;
                S.updatedAt = Date.now();
                clearPriceLines();
                renderLegend();
                markDirty();
                return false;
            }

            function refresh() {
                if (!S.visible) return Promise.resolve(false);
                var session = S.session;
                S.status = 'loading';
                renderLegend();
                var pair = S.pair;
                var candlesP = (function () {
                    var c = pickCandles();
                    if (c) return Promise.resolve({ source: 'chart', rows: c });
                    return fetchKlines15m(pair);
                })();
                return Promise.all([
                    candlesP,
                    fetchHlPositions()
                ]).then(function (parts) {
                    if (session !== S.session) return false;
                    var candles = parts[0].rows;
                    var pos = parts[1] || null;
                    S.posData = pos;
                    S.posStatus = pos ? pos.status : 'missing';
                    S.posCoins = (pos && pos.coins) ? pos.coins.slice() : [];
                    var px = currentPrice();
                    if (!(px > 0) && candles.length > 0) px = candles[candles.length - 1].close;
                    // Data tak layak (basi/tipis/hilang/rusak) -> state jujur,
                    // tanpa grid. TIDAK ada fallback ke model lama.
                    if (!pos || pos.status !== 'ok') {
                        return setUnavailable(posUnavailableReason(pos));
                    }
                    // Koin tak ter-cover file -> state jujur, tanpa grid.
                    if (!hlCoinCovered(pos, S.base)) {
                        return setUnavailable('Data posisi nyata tidak tersedia untuk ' + S.base + ' (tidak ter-cover file sampel)');
                    }
                    var mark = (pos.markPrices && num(pos.markPrices[S.base], NaN)) || NaN;
                    if (!(px > 0)) px = mark;
                    if (!(px > 0)) {
                        return setUnavailable('Harga mark tidak tersedia untuk ' + S.base);
                    }
                    var entry = pos.positions[S.base];
                    var hist = (pos.history && pos.history[S.base]) || [];
                    var grid = buildHlGrid({
                        coin: S.base, positions: entry, history: hist,
                        markPrice: px, lo: px * 0.65, hi: px * 1.35,
                        snapshotTime: Math.floor((pos.generatedAtMs || Date.now()) / 1000)
                    });
                    if (!grid || !grid.longGrid || grid.buckets < 1) {
                        return setUnavailable('Grid posisi nyata kosong untuk ' + S.base);
                    }
                    // Sweep expiry: buang sel yang levelnya sudah dilewati
                    // harga setelah terbentuk (likuidasinya sudah diambil);
                    // callout maks dihitung ulang dari sel yang tersisa.
                    var path = candles.map(function (c) {
                        return { t: c.time, lo: c.low, hi: c.high };
                    });
                    if (px > 0) path.push({ t: Math.floor(Date.now() / 1000), lo: px, hi: px });
                    S.sweepPath = path;
                    S.grid = sweepGrid(grid, path);
                    S.sweptCount = S.grid.swept || 0;
                    S.posSnapshotOnly = !!grid.snapshotOnly;
                    S.coinCovered = true;
                    S.clusters = topClusters(S.grid, px, 1, visiblePriceRange(px), 'max');
                    S.status = 'ok';
                    S.updatedAt = Date.now();
                    updateClusterLines(px);
                    renderLegend();
                    markDirty();
                    return true;
                }).catch(function (err) {
                    if (session !== S.session) return false;
                    S.status = 'error';
                    S.errorMsg = (err && err.message) ? String(err.message).slice(0, 80) : 'Gagal memuat';
                    renderLegend();
                    markDirty();
                    return false;
                });
            }


            function refreshHl() {
                if (!S.visible) return Promise.resolve([]);
                var session = S.session;
                return fetchHlLiquidations(S.base).then(function (lines) {
                    if (session !== S.session) return [];
                    S.hlLines = lines;
                    updateHlLines();
                    markDirty();
                    return lines;
                }).catch(function () { return []; });
            }

            /* ---------- price lines + pills ---------- */

            function clearPriceLines() {
                var cs = getCandleSeries();
                if (!cs) { S.clusterLines = []; S.hlPriceLines = []; return; }
                S.clusterLines.forEach(function (ln) { try { cs.removePriceLine(ln); } catch (e) {} });
                S.hlPriceLines.forEach(function (ln) { try { cs.removePriceLine(ln); } catch (e) {} });
                S.clusterLines = [];
                S.hlPriceLines = [];
            }

            function updateClusterLines(px) {
                var cs = getCandleSeries();
                if (!cs) return;
                S.clusterLines.forEach(function (ln) { try { cs.removePriceLine(ln); } catch (e) {} });
                S.clusterLines = [];
                if (!S.visible || !Array.isArray(S.clusters)) return;
                S.clusters.forEach(function (cl) {
                    // (F-04) Jangan gambar garis untuk klaster $0 — pill-nya
                    // saja sudah disembunyikan placePill(); garis tanpa
                    // label (HYPE/NEAR $0/$0) hanya membingungkan.
                    if (!(cl.value > 0)) return;
                    try {
                        var ln = cs.createPriceLine({
                            price: cl.price,
                            color: cl.side === 'short' ? '#ef4444' : '#22c55e',
                            lineWidth: 1,
                            lineStyle: 2, // dashed
                            axisLabelVisible: true,
                            title: ''
                        });
                        S.clusterLines.push(ln);
                    } catch (e) { /* non-fatal */ }
                });
            }

            function updateHlLines() {
                var cs = getCandleSeries();
                if (!cs) return;
                S.hlPriceLines.forEach(function (ln) { try { cs.removePriceLine(ln); } catch (e) {} });
                S.hlPriceLines = [];
                if (!S.visible || !Array.isArray(S.hlLines)) return;
                var px = currentPrice();
                var near = S.hlLines.filter(function (l) {
                    return px > 0 && Math.abs(l.liqPrice - px) / px <= 0.15;
                }).sort(function (a, b) {
                    return Math.abs(a.liqPrice - px) - Math.abs(b.liqPrice - px);
                }).slice(0, 4);
                near.forEach(function (l) {
                    try {
                        var ln = cs.createPriceLine({
                            price: l.liqPrice,
                            color: '#22d3ee',
                            lineWidth: 1,
                            lineStyle: 2,
                            axisLabelVisible: false,
                            title: ''
                        });
                        S.hlPriceLines.push(ln);
                    } catch (e) { /* non-fatal */ }
                });
                S.hlLinesNear = near;
            }

            /* ---------- WS forceOrder (likuidasi nyata, live) ---------- */

            function connectForceOrder() {
                disconnectForceOrder();
                if (!S.visible || typeof WebSocket === 'undefined') return;
                var pair = S.pair;
                var url = 'wss://fstream.binance.com/ws/' + pair.toLowerCase() + '@forceOrder';
                var ws = null;
                try { ws = new WebSocket(url); } catch (e) { scheduleWsReconnect(); return; }
                S.ws = ws;
                ws.onmessage = function (ev) {
                    try {
                        var msg = JSON.parse(ev.data);
                        var o = msg && msg.o ? msg.o : null;
                        if (!o) return;
                        var price = num(o.p, NaN);
                        var qty = num(o.q, NaN);
                        var t = num(o.T, Date.now());
                        if (!Number.isFinite(price) || price <= 0) return;
                        var side = (String(o.S || '').toUpperCase() === 'SELL') ? 'long' : 'short';
                        S.events.push({ t: t, price: price, side: side, qty: qty, usd: price * (Number.isFinite(qty) ? qty : 0) });
                        if (S.events.length > MAX_EVENTS) S.events.splice(0, S.events.length - MAX_EVENTS);
                        markDirty();
                    } catch (e) { /* abaikan pesan rusak */ }
                };
                ws.onclose = function () {
                    if (S.ws === ws) { S.ws = null; scheduleWsReconnect(); }
                };
                ws.onerror = function () {
                    try { ws.close(); } catch (e) {}
                };
            }

            function scheduleWsReconnect() {
                if (S.wsRetryTimer) return;
                if (!S.visible) return;
                S.wsRetryTimer = setTimeout(function () {
                    S.wsRetryTimer = null;
                    S.wsRetryMs = Math.min(S.wsRetryMs * 2, 30000);
                    connectForceOrder();
                }, S.wsRetryMs);
            }

            function disconnectForceOrder() {
                if (S.wsRetryTimer) { clearTimeout(S.wsRetryTimer); S.wsRetryTimer = null; }
                S.wsRetryMs = 2000;
                if (S.ws) { try { S.ws.close(); } catch (e) {} S.ws = null; }
            }

            /* ---------- render ---------- */

            function markDirty() {
                S.dirty = true;
                if (!S.rafId) {
                    S.rafId = requestAnimationFrame(function () {
                        S.rafId = 0;
                        draw();
                    });
                }
            }

            function draw() {
                if (!S.visible || !S.canvas || !S.ctx) return;
                // (F-01) Self-heal: bila reset chart menghancurkan canvas
                // di antara dua frame (attachChart belum terpanggil lagi),
                // buat ulang overlay di sini sebelum menggambar ke node
                // detached yang tak terlihat.
                try {
                    if (!document.contains(S.canvas) && !ensureDom()) return;
                } catch (e) { /* non-fatal */ }
                var c = getChart();
                var cs = getCandleSeries();
                if (!c || !cs) return;
                var main = el('main-chart');
                if (!main) return;
                var w = main.clientWidth, h = main.clientHeight;
                if (!(w > 0) || !(h > 0)) return;
                var dpr = (typeof window !== 'undefined' && window.devicePixelRatio) ? window.devicePixelRatio : 1;
                if (S.canvas.width !== Math.round(w * dpr) || S.canvas.height !== Math.round(h * dpr)) {
                    S.canvas.width = Math.round(w * dpr);
                    S.canvas.height = Math.round(h * dpr);
                }
                var ctx = S.ctx;
                ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
                ctx.clearRect(0, 0, w, h);
                var plotW = 0, plotH = 0;
                try { plotW = c.timeScale().width(); } catch (e) {}
                try { plotH = h - c.timeScale().height(); } catch (e) {}
                if (!(plotW > 0) || !(plotH > 0)) { positionOverlays(null, null); return; }

                if (S.grid && S.grid.longGrid) {
                    // Bidang ungu gelap ala Coinglass di seluruh area plot.
                    // Sengaja TIDAK mensyaratkan status 'ok': saat refresh
                    // (status 'loading') grid lama tetap digambar supaya
                    // heatmap tidak berkedip hilang tiap 15 detik.
                    ctx.fillStyle = 'rgba(38,10,64,0.30)';
                    ctx.fillRect(0, 0, plotW, plotH);
                    var grid = S.grid;
                    var levels = grid.levelPrices.length;
                    var maxV = grid.maxIntensity;
                    var logMax = Math.log10(1 + maxV);
                    // Ambang tampil adaptif: hanya band atas yang digambar
                    // (sel kecil di bawah ambang dibuang — bukan confetti).
                    // Mulai 0.85; bila yang lolos < 4 sel, turunkan sampai
                    // 4 sel terkuat tampil supaya heatmap tidak kosong.
                    var thr = 0.85, thrCount = 0;
                    var nrmList = [];
                    if (logMax > 0) {
                        for (var bi = 0; bi < grid.buckets; bi++) {
                            for (var li = 0; li < levels; li++) {
                                var vv = grid.longGrid[bi * levels + li] + grid.shortGrid[bi * levels + li];
                                if (vv > 0) nrmList.push(Math.log10(1 + vv) / logMax);
                            }
                        }
                    }
                    nrmList.sort(function (a, b) { return b - a; });
                    for (var ti = 0; ti < nrmList.length; ti++) {
                        if (nrmList[ti] >= 0.85) thrCount++;
                    }
                    if (thrCount < 4 && nrmList.length > 0) {
                        thr = nrmList[Math.min(3, nrmList.length - 1)];
                    }
                    S.renderThreshold = thr;
                    S.renderThresholdUsd = Math.pow(10, thr * logMax) - 1;
                    // Legend menampilkan ambang ini; perbarui sekali saat
                    // nilainya berubah (legend di-render sebelum draw pertama,
                    // jadi tanpa ini label min sempat menunjukkan $0).
                    if (S.legendThresholdShown !== S.renderThresholdUsd) {
                        S.legendThresholdShown = S.renderThresholdUsd;
                        try { renderLegend(); } catch (e) { /* non-fatal */ }
                    }
                    var barSpacing = 8;
                    try { barSpacing = c.timeScale().options().barSpacing || 8; } catch (e) {}
                    for (var b = 0; b < grid.buckets; b++) {
                        var t0 = grid.times[b];
                        var x0 = null, x1 = null;
                        try { x0 = c.timeScale().timeToCoordinate(t0); } catch (e) {}
                        if (x0 == null) continue;
                        if (b + 1 < grid.buckets) {
                            try { x1 = c.timeScale().timeToCoordinate(grid.times[b + 1]); } catch (e) {}
                        }
                        if (x1 == null) x1 = x0 + barSpacing;
                        var cx0 = Math.min(x0, x1) - barSpacing / 2;
                        var cw = Math.abs(x1 - x0);
                        if (cw < 1) cw = 1;
                        if (cx0 + cw < 0 || cx0 > plotW) continue;
                        for (var l = 0; l < levels; l++) {
                            var v = grid.longGrid[b * levels + l] + grid.shortGrid[b * levels + l];
                            if (!(v > 0) || !(logMax > 0)) continue;
                            var nrm = Math.log10(1 + v) / logMax;
                            if (nrm < thr) continue; // sel kecil dibuang
                            var pLo = grid.levelPrices[l] - grid.levelHeight / 2;
                            var pHi = grid.levelPrices[l] + grid.levelHeight / 2;
                            var y0 = null, y1 = null;
                            try { y0 = cs.priceToCoordinate(pHi); y1 = cs.priceToCoordinate(pLo); } catch (e) {}
                            if (y0 == null || y1 == null) continue;
                            // Blok tebal: ukuran minimum + overlap 0,5px
                            // supaya sel bersebelahan menyatu jadi satu blok.
                            var yC = (y0 + y1) / 2;
                            var drawH = Math.max(Math.abs(y1 - y0) + 0.5, 8);
                            var yTop = yC - drawH / 2;
                            var xC = cx0 + (cw + 0.5) / 2;
                            var drawW = Math.max(cw + 0.5, 6);
                            if (yTop + drawH < 0 || yTop > plotH) continue;
                            ctx.fillStyle = intensityColor(nrm, 0.85);
                            ctx.fillRect(xC - drawW / 2, yTop, drawW, drawH);
                        }
                    }
                    // Event likuidasi nyata (forceOrder): titik di harga kejadian.
                    var now = Date.now();
                    for (var e = 0; e < S.events.length; e++) {
                        var ev = S.events[e];
                        if (now - ev.t > EVENT_TTL_MS) continue;
                        var ex = null, ey = null;
                        try { ex = c.timeScale().timeToCoordinate(Math.floor(ev.t / 1000)); } catch (err) {}
                        try { ey = cs.priceToCoordinate(ev.price); } catch (err2) {}
                        if (ex == null || ey == null) continue;
                        if (ex < 0 || ex > plotW || ey < 0 || ey > plotH) continue;
                        var age = 1 - (now - ev.t) / EVENT_TTL_MS;
                        ctx.beginPath();
                        ctx.arc(ex, ey, 3.5, 0, Math.PI * 2);
                        ctx.fillStyle = ev.side === 'long'
                            ? 'rgba(239,68,68,' + (0.35 + 0.65 * age).toFixed(2) + ')'
                            : 'rgba(34,197,94,' + (0.35 + 0.65 * age).toFixed(2) + ')';
                        ctx.fill();
                        ctx.lineWidth = 1;
                        ctx.strokeStyle = 'rgba(255,255,255,0.85)';
                        ctx.stroke();
                    }
                }
                positionOverlays(c, cs);
                S.dirty = false;
            }

            function rectsOverlap(a, b, gap) {
                var g = gap || 0;
                return a.left < b.right + g && b.left < a.right + g &&
                    a.top < b.bottom + g && b.top < a.bottom + g;
            }

            // Kotak toggle (kiri atas, 44x44; top bisa 8 atau 56 saat
            // tombol "kembali ke live" muncul) — dibaca live, bukan
            // ditebak, supaya pill tidak pernah digeser vertikal
            // karenanya.
            function toggleRect() {
                try {
                    if (S.toggleEl) {
                        return { left: S.toggleEl.offsetLeft,
                            top: S.toggleEl.offsetTop,
                            right: S.toggleEl.offsetLeft + S.toggleEl.offsetWidth,
                            bottom: S.toggleEl.offsetTop + S.toggleEl.offsetHeight };
                    }
                } catch (e) {}
                return { left: 8, top: 8, right: 52, bottom: 52 };
            }

            // Tombol "kembali ke live" situs (chart-jump-right, kiri
            // atas 12,12,36x36, z-index 35 — DI ATAS pill): hanya tampil
            // saat chart dijauhi live edge (class 'show'). Kotaknya
            // dihitung dari bounding rect relatif ke #main-chart supaya
            // tidak bergantung pada offsetParent.
            function jumpRect() {
                try {
                    var btn = document.getElementById('chart-jump-right');
                    var main = el('main-chart');
                    if (!btn || !main) return null;
                    if (!btn.classList || !btn.classList.contains('show')) return null;
                    var br = btn.getBoundingClientRect();
                    var mr = main.getBoundingClientRect();
                    if (!(br.width > 0) || !(br.height > 0)) return null;
                    return { left: br.left - mr.left, top: br.top - mr.top,
                        right: br.right - mr.left, bottom: br.bottom - mr.top };
                } catch (e) { return null; }
            }

            // Hindari toggle + tombol jump HANYA dengan geser horizontal:
            // top pill TIDAK PERNAH diubah — pusat vertikal pill harus
            // tetap di garisnya. Diulang max 3x karena geser dari satu
            // rintangan bisa mendarat di rintangan lain.
            function slideRightOfObstacles(rect, el, plotW) {
                for (var k = 0; k < 3; k++) {
                    var obs = [toggleRect()];
                    var jr = jumpRect();
                    if (jr) obs.push(jr);
                    var hit = null;
                    for (var i = 0; i < obs.length; i++) {
                        if (rectsOverlap(rect, obs[i], 0)) {
                            if (!hit || obs[i].right > hit.right) hit = obs[i];
                        }
                    }
                    if (!hit) return;
                    var nl = hit.right + 6;
                    nl = Math.max(4, Math.min(nl, Math.max(4, plotW - rect.width - 4)));
                    rect.left = nl; rect.right = nl + rect.width;
                    el.style.left = nl + 'px';
                }
            }

            function positionOverlays(c, cs) {
                if (!c || !cs) {
                    if (S.pillShortEl) S.pillShortEl.classList.add('is-hidden');
                    if (S.pillLongEl) S.pillLongEl.classList.add('is-hidden');
                    if (S.chipsEl) S.chipsEl.innerHTML = '';
                    return;
                }
                var plotW = 0, plotH = 0;
                try { plotW = c.timeScale().width(); } catch (e) {}
                try {
                    var mh = el('main-chart') ? el('main-chart').clientHeight : 0;
                    plotH = mh - c.timeScale().height();
                } catch (e) {}
                // Pills klaster maks — masing-masing dijangkar ke level +
                // kolom waktu klasternya sendiri (bukan ditumpuk di kanan).
                var shortCl = null, longCl = null;
                if (Array.isArray(S.clusters)) {
                    for (var i = 0; i < S.clusters.length; i++) {
                        if (S.clusters[i].side === 'short') shortCl = S.clusters[i];
                        if (S.clusters[i].side === 'long') longCl = S.clusters[i];
                    }
                }
                var shortRect = placePill(S.pillShortEl, shortCl, 'Short maks', c, cs, plotW, plotH);
                var longRect = placePill(S.pillLongEl, longCl, 'Long maks', c, cs, plotW, plotH);
                // Anti-tabrakan pill-pill — HANYA horizontal: pill tidak
                // boleh lepas dari garisnya, jadi bila garisnya berdekatan
                // pill digeser menyamping (bawah ke kiri, lalu ke kanan;
                // lalu atas ke kiri, lalu ke kanan). Bila tidak ada ruang,
                // biarkan tumpang tindih — lebih baik daripada lepas garis.
                if (shortRect && longRect && rectsOverlap(shortRect, longRect, 6)) {
                    var upper = shortRect.top <= longRect.top ? shortRect : longRect;
                    var lower = upper === shortRect ? longRect : shortRect;
                    var upperEl = upper === shortRect ? S.pillShortEl : S.pillLongEl;
                    var lowerEl = lower === shortRect ? S.pillShortEl : S.pillLongEl;
                    var moveH = function (r, el2, newLeft) {
                        r.left = newLeft; r.right = newLeft + r.width;
                        el2.style.left = newLeft + 'px';
                    };
                    var done = false;
                    var nl = upper.left - 6 - lower.width;
                    if (nl >= 4) { moveH(lower, lowerEl, nl); done = true; }
                    if (!done) {
                        nl = upper.right + 6;
                        if (nl + lower.width <= plotW - 4) { moveH(lower, lowerEl, nl); done = true; }
                    }
                    if (!done) {
                        nl = lower.left - 6 - upper.width;
                        if (nl >= 4) { moveH(upper, upperEl, nl); done = true; }
                    }
                    if (!done) {
                        nl = lower.right + 6;
                        if (nl + upper.width <= plotW - 4) { moveH(upper, upperEl, nl); done = true; }
                    }
                    // Stagger horizontal bisa mendorong pill ke toggle /
                    // tombol jump — periksa ulang (tetap tanpa ubah top).
                    if (shortRect) slideRightOfObstacles(shortRect, S.pillShortEl, plotW);
                    if (longRect) slideRightOfObstacles(longRect, S.pillLongEl, plotW);
                }
                var pillRects = [];
                if (shortRect) pillRects.push(shortRect);
                if (longRect) pillRects.push(longRect);
                // Chips garis likuidasi wallet bandar (data asli).
                if (S.chipsEl) {
                    var html = '';
                    var near = Array.isArray(S.hlLinesNear) ? S.hlLinesNear : [];
                    var placed = [];
                    for (var j = 0; j < near.length; j++) {
                        var l = near[j];
                        var y = null;
                        try { y = cs.priceToCoordinate(l.liqPrice); } catch (e) {}
                        if (y == null) continue;
                        // Jangan menutupi toggle: chip paling atas mulai di
                        // bawah toggle (top = y-10 >= toggleBottom + 8).
                        var minChipY = 66;
                        try {
                            if (S.toggleEl) minChipY = S.toggleEl.offsetTop + S.toggleEl.offsetHeight + 18;
                        } catch (e) {}
                        if (y < minChipY) y = minChipY;
                        // Hindari pill klaster yang menjangkau kolom chip
                        // (kiri): dorong chip ke bawah pill yang ditabrak.
                        for (var m = 0; m < pillRects.length; m++) {
                            var pr = pillRects[m];
                            if (pr.left < 130 && y >= pr.top - 12 && y <= pr.bottom + 12) {
                                y = pr.bottom + 14;
                            }
                        }
                        // Hindari tabrakan antar chip (jarak min 22px, dorong ke bawah).
                        for (var k = 0; k < placed.length; k++) {
                            if (Math.abs(y - placed[k]) < 22) y = placed[k] + 22;
                        }
                        placed.push(y);
                        html += '<div class="liq-chip" style="top:' + Math.round(y - 10) + 'px">'
                            + escapeHtml(l.label) + ' liq $' + formatPriceShort(l.liqPrice) + '</div>';
                    }
                    S.chipsEl.innerHTML = html;
                }
            }

            function placePill(pillEl, cl, label, c, cs, plotW, plotH) {
                if (!pillEl) return null;
                if (!S.visible || !cl || !(cl.value > 0)) { pillEl.classList.add('is-hidden'); return null; }
                var y = null;
                try { y = cs.priceToCoordinate(cl.price); } catch (e) {}
                if (y == null) { pillEl.classList.add('is-hidden'); return null; }
                pillEl.classList.remove('is-hidden');
                pillEl.textContent = label + ' ' + formatUsdCompact(cl.value);
                // Jangkar: horizontal = kolom waktu tempat klaster itu
                // paling kuat; vertikal = level harganya. Ukuran diukur
                // nyata (offsetWidth/Height) supaya tabrakan bisa dihitung.
                var w = pillEl.offsetWidth || 0;
                var h = pillEl.offsetHeight || 0;
                var x = null;
                if (cl.time != null) {
                    try { x = c.timeScale().timeToCoordinate(cl.time); } catch (e) {}
                }
                if (x == null) x = plotW - w / 2 - 4;
                var left = Math.round(x - w / 2);
                var top = Math.round(y - h / 2);
                left = Math.max(4, Math.min(left, Math.max(4, plotW - w - 4)));
                top = Math.max(4, Math.min(top, Math.max(4, plotH - h - 4)));
                pillEl.style.left = left + 'px';
                pillEl.style.top = top + 'px';
                pillEl.style.right = '';
                var rect = { left: left, top: top, width: w, height: h,
                    right: left + w, bottom: top + h };
                // Toggle + tombol jump dihindari dengan geser ke kanan
                // sepanjang garis — top TIDAK PERNAH diubah (lihat
                // slideRightOfObstacles).
                slideRightOfObstacles(rect, pillEl, plotW);
                return rect;
            }

            function escapeHtml(s) {
                return String(s == null ? '' : s).replace(/[&<>"']/g, function (ch) {
                    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
                });
            }

            function renderLegend() {
                if (!S.legendEl) return;
                var leg = S.legendEl;
                if (!S.visible) {
                    leg.innerHTML = '<span class="liq-legend-note">Heatmap mati — nyalakan lewat tombol di kiri atas chart.</span>';
                    return;
                }
                if (S.status === 'loading') {
                    leg.innerHTML = '<span class="liq-legend-note">Memuat peta panas likuidasi…</span>';
                    return;
                }
                if (S.status === 'error') {
                    leg.innerHTML = '<span class="liq-legend-note liq-legend-error">Heatmap tidak tersedia (' + escapeHtml(S.errorMsg || 'gagal memuat') + '). Chart tetap jalan; coba lagi nanti.</span>';
                    return;
                }
                if (S.status === 'unavailable') {
                    leg.innerHTML = '<span class="liq-legend-note liq-legend-error">Heatmap tidak tersedia: ' + escapeHtml(S.errorMsg || 'data posisi Hyperliquid tidak tersedia') + '. Chart tetap jalan.</span>';
                    return;
                }
                if (S.status === 'ok' && S.grid) {
                    // (F-03, lane 4) Kedua label skala memakai SATU basis:
                    // maxIntensity grid — jangkar skala warna yang sama
                    // dengan ambang gambar (S.renderThresholdUsd). Dulu
                    // label kanan memakai klaster maks dalam rentang pill
                    // (basis berbeda) — di ETH terbalik: "≥ 85% · $1,28 jt
                    // … ≤ 100% · $133,8 rb" (min > maks). Klaster maks
                    // tetap tampil di pill, bukan di bar skala.
                    var maxLabel = (S.grid.maxIntensity > 0)
                        ? formatUsdCompact(S.grid.maxIntensity) : '$0';
                    var thrPct = Math.round((S.renderThreshold || 0.85) * 100);
                    var thrUsd = formatUsdCompact(S.renderThresholdUsd || 0);
                    // TIDAK ada lagi "Model 1": grid ini BUKAN estimasi dari
                    // OI — tiap sel = dolar posisi nyata sampel Hyperliquid.
                    // Ujung kiri bar = ambang gambar (>=85%), BUKAN 0%:
                    // sel di bawah ambang memang tidak digambar, jadi
                    // label 0% akan salah.
                    var pos = S.posData;
                    var nW = pos && pos.sample ? pos.sample.walletsWithPositions : 0;
                    var nP = pos && pos.sample ? pos.sample.positionsTotal : 0;
                    var upd = pos && pos.generatedAtMs ? formatClock(pos.generatedAtMs) : '—';
                    var meth = pos && pos.method === 'leaderboard-stratified' ? 'leaderboard'
                        : (pos && pos.method === 'recentTrades-discovery' ? 'recentTrades'
                        : (pos && pos.method) || 'sampel');
                    var slTxt = '';
                    if (pos && pos.stopLoss) {
                        if (pos.stopLoss.stopLossOrders > 0) {
                            slTxt = ' · Stop-loss: ' + pos.stopLoss.stopLossOrders + ' order di sampel (belum digambar)';
                        } else {
                            slTxt = ' · Stop-loss: 0 order di sampel (tidak digambar)';
                        }
                    }
                    var snapTxt = S.posSnapshotOnly ? ' · Histori < 2 entri — hanya snapshot saat ini' : '';
                    // Kejujuran cakupan (koreksi koordinator 30 Nov 2026):
                    // posisi tanpa liquidationPx dieksklusi sampler dari
                    // array positions dan TIDAK masuk grid — sebutkan
                    // angkanya bila file melaporkannya (file 30 Nov 2026:
                    // 83 dari 199 posisi, 41,7%).
                    var exclTxt = '';
                    if (pos && pos.sample && Number.isFinite(pos.sample.positionsExcludedNoLiqPx) &&
                        pos.sample.positionsExcludedNoLiqPx > 0) {
                        var exclTot = pos.sample.positionsTotal || 0;
                        exclTxt = ' · ' + pos.sample.positionsExcludedNoLiqPx + ' dari ' + exclTot +
                            ' posisi tanpa liquidationPx (tidak masuk grid)';
                    }
                    // (F-05a, lane 4) Ungkap yang tidak masuk grid: posisi
                    // snapshot yang liqPx-nya di luar jendela ±35%, dan sel
                    // histori di luar jendela. Angka-angka ini dihitung
                    // buildHlGrid (grid.dropped) — dulu hilang karena
                    // sweepGrid tidak menyalinnya (diperbaiki lane 4).
                    var dropTxt = '';
                    if (S.grid && S.grid.dropped) {
                        var dr = S.grid.dropped;
                        if (dr.positions > 0) {
                            dropTxt += ' · ' + dr.positions + ' posisi (' +
                                formatUsdCompact(dr.positionsUsd) +
                                ') di luar jendela ±35% (tidak masuk grid)';
                        }
                        if (dr.historyCells > 0) {
                            dropTxt += ' · ' + dr.historyCells + ' sel histori (' +
                                formatUsdCompact(dr.historyUsd) +
                                ') di luar jendela (tidak masuk grid)';
                        }
                    }
                    // (F-05b) Bucket catch-all ±31% tidak lagi mematok skala
                    // warna (maxIntensity mengecualikannya) — ungkapkan
                    // maksnya supaya tidak ada penjangkaran diam-diam.
                    var ovfTxt = '';
                    if (S.grid && S.grid.maxIntensityOverflow > 0) {
                        ovfTxt = ' · bucket ±31% (catch-all) ' +
                            formatUsdCompact(S.grid.maxIntensityOverflow) +
                            ' tidak mematok skala warna';
                    }
                    var tip = 'Posisi nyata Hyperliquid: tiap sel = jumlah dolar posisi sampel yang terlikuidasi bila harga menyentuh level itu. Sampel, bukan sensus — angka = porsi Hyperliquid saja, bukan seluruh market ' + S.base + '. Kolom = histori 10 menit + snapshot saat ini di kanan. Hanya klaster di atas ambang ' + thrPct + '% yang digambar.';
                    leg.innerHTML = '<span class="liq-legend-title" title="' + escapeHtml(tip) + '">Peta Panas Likuidasi · Hyperliquid — posisi nyata</span>'
                        + '<span class="liq-legend-grad" role="img" aria-label="Skala intensitas: ungu rendah ke kuning tinggi"><span class="liq-legend-min">≥ ' + thrPct + '% · ' + escapeHtml(thrUsd) + '</span><span class="liq-legend-bar"><i style="background:#4c1d95"></i><i style="background:#0d9488"></i><i style="background:#22d3ee"></i><i style="background:#facc15"></i><i style="background:#fde047"></i></span><span class="liq-legend-max">≤ 100% · ' + escapeHtml(maxLabel) + '</span></span>'
                        + '<span class="liq-legend-meta">Hyperliquid — posisi nyata (sampel ' + nW + ' wallet / ' + nP + ' posisi, ' + escapeHtml(meth) + ', diperbarui ' + escapeHtml(upd) + ') · Angka = porsi Hyperliquid saja, bukan seluruh market ' + escapeHtml(S.base) + slTxt + snapTxt + exclTxt + dropTxt + ovfTxt + '</span>';
                    return;
                }
                leg.innerHTML = '<span class="liq-legend-note">Heatmap belum dimuat.</span>';
            }


            /* ---------- lifecycle ---------- */

            function tick() {
                if (!S.visible) return;
                var st = getAppState();
                if (st && Array.isArray(st.candles) && st.candles.length > 0) {
                    var last = st.candles[st.candles.length - 1];
                    var key = String(last.time) + ':' + String(last.close);
                    if (key !== S.lastCandleKey) {
                        S.lastCandleKey = key;
                        S.lastCandleClose = last.close;
                        markDirty();
                    }
                }
                // Sweep expiry live: harga berjalan bisa menyapu klaster
                // di antara dua refresh (15 dtk) — buang yang tersapu,
                // hitung ulang callout, dan perbarui stempel waktu.
                if (S.grid && Array.isArray(S.sweepPath) && S.sweepPath.length > 0) {
                    var pxNow = currentPrice();
                    if (pxNow > 0) {
                        var nowSec = Math.floor(Date.now() / 1000);
                        var lastPath = S.sweepPath[S.sweepPath.length - 1];
                        if (lastPath && lastPath.t >= nowSec - 2) {
                            lastPath.lo = Math.min(lastPath.lo, pxNow);
                            lastPath.hi = Math.max(lastPath.hi, pxNow);
                        } else {
                            S.sweepPath.push({ t: nowSec, lo: pxNow, hi: pxNow });
                        }
                        if (S.sweepPath.length > 400) S.sweepPath.splice(0, S.sweepPath.length - 400);
                        var res = sweepGrid(S.grid, S.sweepPath);
                        if (res.swept > 0) {
                            S.grid = res;
                            S.sweptCount = (S.sweptCount || 0) + res.swept;
                            S.clusters = topClusters(S.grid, pxNow, 1, visiblePriceRange(pxNow), 'max');
                            S.updatedAt = Date.now();
                            updateClusterLines(pxNow);
                            renderLegend();
                            markDirty();
                        }
                    }
                }
                // Prune event lama.
                var now = Date.now();
                var before = S.events.length;
                S.events = S.events.filter(function (ev) { return now - ev.t <= EVENT_TTL_MS; });
                if (S.events.length !== before) markDirty();
            }

            function start(pair) {
                var p = (pair || 'BTCUSDT').toUpperCase();
                var base = p.replace(/USDT$/, '').replace(/USD$/, '');
                var changed = (p !== S.pair);
                S.session += 1;
                S.pair = p;
                S.base = base || 'BTC';
                S.visible = loadVisiblePref();
                S.grid = null;
                S.clusters = [];
                S.hlLines = [];
                S.hlLinesNear = [];
                S.posData = null;
                S.posStatus = 'missing';
                S.posCoins = [];
                S.coinCovered = false;
                S.posSnapshotOnly = false;
                S.events = [];
                S.status = 'idle';
                if (!attachChart()) {
                    // Chart belum siap (boot masih jalan) — lifecycle akan
                    // memanggil start lagi saat LIVE.
                    return false;
                }
                syncToggleUi();
                clearPriceLines();
                if (S.pollTimer) clearInterval(S.pollTimer);
                if (S.hlTimer) clearInterval(S.hlTimer);
                if (S.tickTimer) clearInterval(S.tickTimer);
                if (S.visible) {
                    refresh();
                    refreshHl();
                    connectForceOrder();
                    S.pollTimer = setInterval(function () { refresh(); }, POLL_MS);
                    S.hlTimer = setInterval(function () { refreshHl(); }, HL_POLL_MS);
                } else {
                    disconnectForceOrder();
                    renderLegend();
                }
                S.tickTimer = setInterval(tick, 1000);
                return true;
            }

            function stop() {
                S.session += 1;
                if (S.pollTimer) clearInterval(S.pollTimer);
                if (S.hlTimer) clearInterval(S.hlTimer);
                if (S.tickTimer) clearInterval(S.tickTimer);
                S.pollTimer = S.hlTimer = S.tickTimer = null;
                disconnectForceOrder();
                clearPriceLines();
            }

            function setVisible(v) {
                S.visible = !!v;
                saveVisiblePref();
                syncToggleUi();
                if (S.visible) {
                    S.session += 1;
                    refresh();
                    refreshHl();
                    connectForceOrder();
                    if (!S.pollTimer) S.pollTimer = setInterval(function () { refresh(); }, POLL_MS);
                    if (!S.hlTimer) S.hlTimer = setInterval(function () { refreshHl(); }, HL_POLL_MS);
                    markDirty();
                } else {
                    disconnectForceOrder();
                    if (S.pollTimer) { clearInterval(S.pollTimer); S.pollTimer = null; }
                    if (S.hlTimer) { clearInterval(S.hlTimer); S.hlTimer = null; }
                    clearPriceLines();
                    renderLegend();
                    if (S.ctx && S.canvas) S.ctx.clearRect(0, 0, S.canvas.width, S.canvas.height);
                }
            }

            return {
                start: start,
                stop: stop,
                setVisible: setVisible,
                refresh: refresh,
                refreshHl: refreshHl,
                attachChart: attachChart,
                markDirty: markDirty,
                isVisible: function () { return S.visible; },
                getState: function () {
                    return {
                        visible: S.visible, pair: S.pair, status: S.status,
                        source: 'hyperliquid-positions', updatedAt: S.updatedAt,
                        clusters: S.clusters, hlCount: S.hlLines.length,
                        // Garis likuidasi wallet HL (data asli, bukan
                        // estimasi) — label/side/liqPrice/notional saja.
                        hlLines: (S.hlLines || []).map(function (l) {
                            return { label: l.label, side: l.side, liqPrice: l.liqPrice, notional: l.notional };
                        }),
                        events: S.events.length,
                        sweptCount: S.sweptCount || 0,
                        renderThreshold: S.renderThreshold,
                        // Posisi nyata Hyperliquid (sumber grid): status
                        // file data, sampel, metode, koin ter-cover.
                        posStatus: S.posStatus || 'missing',
                        posSample: (S.posData && S.posData.sample) ? S.posData.sample : null,
                        posMethod: (S.posData && S.posData.method) || null,
                        posGeneratedAtMs: (S.posData && S.posData.generatedAtMs) || null,
                        posCoins: (S.posCoins || []).slice(),
                        coinCovered: !!S.coinCovered,
                        posSnapshotOnly: !!S.posSnapshotOnly,
                        gridSource: 'hyperliquid-positions',
                        gridDropped: (S.grid && S.grid.dropped) ? S.grid.dropped : null,
                        // (F-05b) Jangkar skala warna + maks catch-all ±31%.
                        gridMaxIntensity: (S.grid && S.grid.maxIntensity) || 0,
                        gridMaxIntensityOverflow: (S.grid && S.grid.maxIntensityOverflow) || 0
                    };
                },
                                // exposed for tests
                _intensityColor: intensityColor
            };
        })();
    }

    return {
        BUCKETS_24H: BUCKETS_24H,
        PRICE_LEVELS: PRICE_LEVELS,
        sweepGrid: sweepGrid,
        aggregateLevels: aggregateLevels,
        topClusters: topClusters,
        clusterValueNear: clusterValueNear,
        // Posisi nyata Hyperliquid (HL-only) — inti murni, dipakai
        // tes Node (lihat scripts/test-leverage.mjs).
        buildHlGrid: buildHlGrid,
        parseHlPositionsData: parseHlPositionsData,
        hlCoinCovered: hlCoinCovered,
        HL_POSITIONS_URL: HL_POSITIONS_URL,
        HL_POSITIONS_MAX_AGE_MS: HL_POSITIONS_MAX_AGE_MS,
        HL_POSITIONS_MIN_WALLETS: HL_POSITIONS_MIN_WALLETS,
        HL_POSITIONS_MIN_POSITIONS: HL_POSITIONS_MIN_POSITIONS,
        formatUsdShort: formatUsdShort,
        formatUsdCompact: formatUsdCompact,
        formatPriceShort: formatPriceShort,
        formatClock: formatClock,
        Heatmap: Heatmap,
        // Alias browser API di top level supaya pemanggil (chartSetup.js,
        // chartLifecycle.js) bisa memakai LiquidationHeatmap.attachChart /
        // .start / .markDirty langsung tanpa .Heatmap. Di Node Heatmap = null
        // (tanpa DOM) — alias jadi undefined, inti murni tetap jalan.
        start: Heatmap ? Heatmap.start : undefined,
        stop: Heatmap ? Heatmap.stop : undefined,
        setVisible: Heatmap ? Heatmap.setVisible : undefined,
        refresh: Heatmap ? Heatmap.refresh : undefined,
        refreshHl: Heatmap ? Heatmap.refreshHl : undefined,
        attachChart: Heatmap ? Heatmap.attachChart : undefined,
        markDirty: Heatmap ? Heatmap.markDirty : undefined,
        isVisible: Heatmap ? Heatmap.isVisible : undefined,
        getState: Heatmap ? Heatmap.getState : undefined
    };

});
