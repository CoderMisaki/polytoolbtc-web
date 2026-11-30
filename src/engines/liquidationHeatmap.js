/* src/engines/liquidationHeatmap.js — Peta Panas Likuidasi (estimasi) di chart.
 *
 * Meniru tampilan Coinglass "Peta Panas Likuidasi" (candles + heatmap di
 * belakangnya, callout klaster long/short maks) dengan data PUBLIK GRATIS —
 * TANPA API Coinglass (heatmap-nya hanya ada di plan Professional $879/bln).
 *
 * MODEL (asumsi — dibaca sebelum memakai angka ini untuk trading):
 *   - Sumber OI (agregasi multi-venue, 30 Nov 2026): Binance, Bybit, OKX,
 *     Bitget, HTX — masing-masing di-fetch paralel; venue yang gagal
 *     (geoblock/WAF/timeout) dilewati diam-diam dan TIDAK merusak chart.
 *     Yang tampil di legend/source line HANYA venue yang benar-benar
 *     berkontribusi (lihat S.venues / getState().venues — lane UI yang
 *     me-render). Hyperliquid untuk garis likuidasi PASTI wallet bandar
 *     (data asli, bukan estimasi).
 *   - Venue yang DIPERIKSA tapi TIDAK masuk agregasi (tidak ada endpoint
 *     OI-history publik tanpa key, atau hanya OI saat ini):
 *     Gate (endpoint OI minta KEY+SIGN — butuh API key), BingX (history
 *     minta X-BX-APIKEY valid), MEXC (403 Akamai direct + SOCKS NL),
 *     KuCoin / Aster / Hyperliquid / Lighter / Deribit / Bitfinex /
 *     Kraken / WhiteBIT / Crypto.com (OI saat ini saja, tanpa history),
 *     Bitunix / LBank (tidak ada endpoint OI publik yang usable),
 *     Hotcoin (tidak terjangkau dari VM, direct + SOCKS).
 *     Detail verifikasi per venue ada di laporan lane A (2026-11-30).
 *   - Jendela 24 jam, bucket 15 menit (96 bucket), 48 level harga.
 *   - Entri diinferensi: bila open interest (OI) NAIK sebesar dOI saat harga
 *     di level P, dianggap ada posisi baru masuk di dekat P (harga entry =
 *     close bucket itu). Sisi long/short dibagi pakai rasio long/short.
 *     dOI dihitung dari OI TERAGREGASI (jumlah semua venue yang merespons).
 *   - STANDING OI (posisi lama, dibuka sebelum jendela 24 jam — sumber
 *     undercount terbesar vs Coinglass): total OI agregasi pada AWAL
 *     jendela (stok posisi yang masih terbuka saat itu) didistribusikan
 *     ke level harga mengikuti histogram close candle 7 hari terakhir
 *     (bobot volume; fallback candle 24 jam bila fetch 7 hari gagal),
 *     lalu dipetakan ke harga likuidasi lewat LEVERAGE_MIX yang sama dan
 *     dimasukkan sebagai sel bucket 0 (terbentuk di awal jendela, jadi
 *     sweep expiry berlaku penuh atasnya: posisi yang level likuidasinya
 *     sudah dilewati harga 24 jam terakhir ikut tersapu). ASUMSI: entri
 *     posisi lama tersebar mengikuti tempat harga paling banyak
 *     diperdagangkan — ini perkiraan, BUKAN data posisi nyata; semua
 *     angka turunan tetap dilabeli "estimasi". Stok awal + arus dOI 24 jam
 *     = tidak double-counting (stok = posisi saat jendela dibuka, arus =
 *     posisi baru setelah itu).
 *   - Distribusi leverage (ASUMSI BAWAAN — tidak ada sumber publik yang
 *     merilis distribusi leverage semua trader):
 *         5x:15%  10x:30%  20x:30%  50x:20%  100x:5%
 *     Sejak lane 3 (30 Nov 2026) mix ini HANYA fallback. Bila file
 *     data/hyperliquid-leverage.json segar (< 30 menit) dan memadai
 *     (>= 100 wallet berposisi, >= 500 posisi), engine memakai mix
 *     TERUKUR dari sampel Hyperliquid (leverageBucketsToMix — bucket
 *     1-2x…100+x, representasi tepi-bawah bucket; lihat fungsi itu
 *     untuk validasi median/mean). Sampel produksi pertama (30 Nov 2026,
 *     leaderboard-stratified, n=1.380 posisi, 295 wallet berposisi):
 *     median global 10x, mean 10,26x; BTC byCoin (n=129) median 20x,
 *     mean 23,11x, 40x:34,9% — dan TIDAK ADA posisi di atas 50x di
 *     sampel mana pun. Mix asumsi lama melebih-lebihkan leverage tinggi
 *     (25% bobot di 50-100x) dan salah menaruh bobot BTC (30% di 20x
 *     vs 34,9% nyata di 40x).
 *     KEPUTUSAN SKEW (lane 3): mix sampel dipakai untuk SEMUA venue,
 *     bukan Hyperliquid saja. Alasannya: OI diagregasi multi-venue dan
 *     porsi Hyperliquid per venue tidak diketahui (HL bahkan tidak
 *     punya endpoint OI-history publik), jadi mix tidak bisa dipecah
 *     per venue. Konsekuensinya: bila trader Binance/Bybit memakai
 *     leverage lebih tinggi dari trader HL, klaster model duduk
 *     TERLALU JAUH dari harga (leverage rendah = likuidasi lebih
 *     jauh dari entry), dan sebaliknya. Ini DILABELI di legend
 *     ("Leverage: data Hyperliquid…") dan di tooltip Model 1 — bukan
 *     disembunyikan. Sampelnya sendiri bias: discovery recentTrades
 *     over-sampling wallet hiperaktif (89,5% berposisi, 12,1 posisi
 *     per wallet — teritori MM/grid-bot, bukan ritel); sampel produksi
 *     (leaderboard-stratified) akan berbeda — itu fitur, bukan regresi.
 *     Metode sampel dicatat di file data (field `method`) dan tampil
 *     di legend.
 *   - STOP-LOSS: TIDAK ADA lapisan stop-loss. Sampel 30 Nov 2026
 *     menemukan 0 trigger order di 13.343 open order (179 wallet) —
 *     dan file produksi pertama (leaderboard-stratified, 1.500 wallet)
 *     juga mencatat stopLossOrders: 0 — stop-loss praktis tidak ada di
 *     populasi ini — dan schema §6
 *     merekomendasikan openOrders TIDAK di-fetch di siklus produksi
 *     (~26 dtk/100 wallet untuk ~nol sinyal). Lapisan SL yang kosong
 *     hanya jadi clutter + toggle mati yang membingungkan, jadi layer
 *     ini sengaja TIDAK dibuat; legend mencatat "Stop-loss: 0 order
 *     di sampel (tidak digambar)" saat data leverage live. Bila suatu
 *     saat stopLossOrders > 0 di file data, keputusan ini perlu
 *     ditinjau ulang (lihat laporan lane 3).
 *   - Likuidasi TERVERIFIKASI (overlay): bila file data segar dan
 *     memadai, band liquidationPx koin chart (distPct relatif thd
 *     markPrices saat generate; file fixture lama memakai band $ absolut
 *     — keduanya dibaca) digambar sebagai wajik kecil di tepi kanan
 *     plot (maks 8 band terkuat) — BUKAN dicampur ke grid model, supaya
 *     tidak double-counting. Sampel tipis (< ambang coverage) → mix
 *     sampel tetap dipakai, tapi overlay liqPx TIDAK digambar.
 *   - Harga likuidasi long  = P * (1 - 1/L + mm), short = P * (1 + 1/L - mm),
 *     mm = maintenance margin 0,5%. Cross margin, tanpa biaya/funding.
 *   - Kenaikan OI saja yang dihitung; PENURUNAN OI (posisi tutup) diabaikan —
 *     penyederhanaan yang diketahui: klaster lama tidak "dihapus" saat
 *     posisinya sudah tutup. Intensitas = model output, BUKAN jumlah dolar
 *     likuidasi yang pasti terjadi (sama seperti peringatan Coinglass).
 *   - RENDER: hanya sel band atas yang digambar (ambang adaptif, mulai 85%
 *     intensitas log — sel kecil di bawah ambang dibuang supaya heatmap
 *     terbaca sebagai beberapa blok tebal, bukan confetti).
 *   - SWEEP EXPIRY: sel yang levelnya sudah dilewati harga setelah terbentuk
 *     dianggap sudah terlikuidasi dan dihapus dari grid (sweepGrid);
 *     callout klaster maks dihitung ulang dari sel yang tersisa.
 *   - Angka turunan SELALU dilabeli "estimasi" di UI; yang dilabeli data asli
 *     hanya: harga likuidasi wallet Hyperliquid (liquidationPx) dan event
 *     likuidasi nyata dari stream forceOrder.
 *
 * VALIDASI: estimator ini di-backtest di scripts/liquidation-backtest.mjs
 * terhadap tape likuidasi nyata (OKX, 24 jam terakhir — batas tape publik).
 * Lihat hasil di scripts/liquidation-backtest-result.json sebelum percaya
 * angka klasternya. Hasil 30 Nov 2026 (Bybit 7 hari + tape OKX ~21 jam):
 *   tape OKX (likuidasi nyata, n=31): model hit 45,2% vs baseline acak
 *   28,6%, median err $76 (0,13%). Proxy OI-drop 7 hari (n=348): model
 *   18,4% vs baseline 19,7% (ambang $30 jt) — TIDAK lebih baik dari acak.
 *   Kesimpulan jujur: estimator BELUM TERBUKTI lebih baik dari level acak
 *   dalam memprediksi klaster likuidasi. Heatmap memvisualisasikan ESTIMASI
 *   $ at risk, BUKAN prediksi likuidasi.
 *
 * LANE 3 (30 Nov 2026, mix leverage terukur — lihat
 * scripts/calibration/lane3-notes.md): mix sampel Hyperliquid PRODUKSI
 * (file 13:29 UTC, leaderboard-stratified, 295 wallet / 1.380 posisi)
 * vs mix asumsi, pada data beku YANG SAMA. Dua varian sampel:
 *   global (median 10x): tape OKX 14/31 (45,2%, medErr $85) vs asumsi
 *   14/34 (41,2%, medErr $76); proxy $30 jt 60/380 (15,8%) vs 65/353
 *   (18,4%).
 *   BTC byCoin (median 20x, 40x:34,9% — yang dipakai chart BTC):
 *   tape 14/32 (43,8%, medErr $76); proxy $30 jt 74/380 (19,5%) vs
 *   65/353 (18,4%).
 *   Jumlah hit tape IDENTIK (14) di semua run — selisih hit-rate hanya
 *   dari prediksi yang lebih sedikit, bukan hit tambahan; proxy memberi
 *   sinyal campuran (BTC +1,1pp, global −2,6pp). Jadi: backtest TIDAK
 *   menunjukkan perbaikan yang jelas — mix sampel diadopsi karena ia
 *   PENGUKURAN (menggantikan asumsi yang terbukti salah), BUKAN karena
 *   backtest membaik. Bar adopsi kalibrasi lama (+5pp DAN +3 hit) TIDAK
 *   terpenuhi varian mana pun. n tape 30-34 terlalu kecil untuk klaim
 *   apa pun; angka ini dicatat apa adanya.
 *
 * UMD: window.LiquidationHeatmap di browser, module.exports di Node
 * (inti murni — buildIntensityGrid/topClusters — dipakai backtest).
 */
(function (root, factory) {
    var api = factory(root);
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (root) root.LiquidationHeatmap = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
    'use strict';

    /* ============================ INTI MURNI ============================ */

    // Distribusi leverage (ASUMSI — lihat header). Bobot harus berjumlah 1.
    var LEVERAGE_MIX = [
        { lev: 5, w: 0.15 },
        { lev: 10, w: 0.30 },
        { lev: 20, w: 0.30 },
        { lev: 50, w: 0.20 },
        { lev: 100, w: 0.05 }
    ];
    var MAINTENANCE_MARGIN = 0.005; // 0,5%
    var BUCKETS_24H = 96;            // 24 jam / 15 menit
    var PRICE_LEVELS = 48;            // level harga di grid
    var BUCKET_MS = 15 * 60 * 1000;

    function num(v, dflt) {
        var n = Number(v);
        return Number.isFinite(n) ? n : (dflt || 0);
    }

    /**
     * Harga likuidasi sebuah posisi. `side`: 'long' | 'short'.
     * Cross margin, tak ada funding/biaya. mm = maintenance margin.
     */
    function liquidationPrice(entry, lev, side, mm) {
        if (!(entry > 0) || !(lev > 0)) return NaN;
        var m = (mm == null) ? MAINTENANCE_MARGIN : mm;
        if (side === 'short') return entry * (1 + 1 / lev - m);
        return entry * (1 - 1 / lev + m);
    }

    /* ============ DATA LEVERAGE TERUKUR (Hyperliquid, lane 3) ============ */
    /* Schema file: scripts/hyperliquid-leverage-schema.md. File produksi
     * data/hyperliquid-leverage.json ditulis Actions tiap 10 menit (lane 2);
     * engine TIDAK PERNAH gagal total bila file itu hilang/basi — fallback
     * ke LEVERAGE_MIX bawaan (lihat parseHlLeverageData + hlMixForCoin). */

    // Tepi bawah bucket leverage sampel (schema §4, tetap antar run):
    // bucket i = leverage di [edge[i], edge[i+1]); bucket terakhir "100+x".
    var HL_BUCKET_EDGES = [1, 2, 3, 5, 10, 15, 20, 25, 30, 40, 50, 75, 100];
    var HL_LEVERAGE_MAX_AGE_MS = 30 * 60 * 1000; // 30 menit (schema §7)
    var HL_LEVERAGE_MIN_WALLETS = 100;           // schema §7 coverage
    var HL_LEVERAGE_MIN_POSITIONS = 500;
    var HL_LEVERAGE_URL = 'data/hyperliquid-leverage.json';

    function hlEmptyResult(status, reason) {
        return {
            status: status, reason: reason || '',
            generatedAtMs: null, ageMs: null, method: null,
            sample: null, mix: null, mixByCoin: null, byCoinTotals: null,
            markPrices: null, liqRaw: null, stopLoss: null,
            coverage: {
                minWalletsWithPositions: HL_LEVERAGE_MIN_WALLETS,
                minPositions: HL_LEVERAGE_MIN_POSITIONS,
                maxAgeSecs: HL_LEVERAGE_MAX_AGE_MS / 1000
            }
        };
    }

    /**
     * Bucket sampel -> mix [{lev, w}] untuk buildIntensityGrid.
     * lev: {buckets, cross[], isolated[]} (schema §4). cross+isolated
     * digabung (satu posisi = satu hitungan, apa pun margin-nya).
     * Representasi bucket = TEPI BAWAH-nya. Bukan titik tengah: leverage
     * trader mengelompok di angka bulat — buktinya bucket 15-20x hampir
     * kosong (8 posisi) di antara 10-15x (707) dan 20-25x (132) yang
     * gemuk: massanya duduk di 10x dan 20x persis, bukan tersebar.
     * Validasi silang pada fixture 30 Nov 2026 (n=2.171): representasi
     * tepi-bawah menghasilkan median 5x dan mean 7,95 — sama dengan
     * median 5x / mean 7,98 yang dilaporkan sampler; titik tengah
     * geometrik memberi median 7,07x dan mean 9,79 (salah di keduanya).
     * Return null bila input tidak bisa dipakai.
     */
    function leverageBucketsToMix(lev) {
        if (!lev || !Array.isArray(lev.buckets) || !Array.isArray(lev.cross) ||
            !Array.isArray(lev.isolated)) return null;
        var n = lev.buckets.length;
        if (lev.cross.length !== n || lev.isolated.length !== n) return null;
        var total = 0, i;
        for (i = 0; i < n; i++) total += num(lev.cross[i], 0) + num(lev.isolated[i], 0);
        if (!(total > 0)) return null;
        var mix = [];
        for (i = 0; i < n; i++) {
            var c = num(lev.cross[i], 0) + num(lev.isolated[i], 0);
            if (!(c > 0)) continue;
            var rep = (i < HL_BUCKET_EDGES.length) ? HL_BUCKET_EDGES[i] : 100;
            mix.push({ lev: rep, w: c / total });
        }
        var s = 0;
        for (i = 0; i < mix.length; i++) s += mix[i].w;
        if (!(s > 0)) return null;
        for (i = 0; i < mix.length; i++) mix[i].w /= s;
        return mix;
    }

    /**
     * Validasi + klasifikasi file data leverage (schema §7).
     * doc: isi JSON data/hyperliquid-leverage.json (boleh null).
     * nowMs: jam "sekarang" (Date.now() di browser; di-inject di tes).
     * Return hlEmptyResult-shape dengan status:
     *   'ok'    — segar + memadai: mix sampel + overlay liqPx dipakai.
     *   'thin'  — segar tapi sampel tipis: mix sampel tetap dipakai
     *             (pengukuran terbaik yang ada), overlay liqPx TIDAK.
     *   'stale' — generatedAt > maxAgeSecs: fallback mix bawaan.
     *   'invalid' — dokumen rusak / tanpa leverage / tanpa generatedAt
     *             yang bisa dibaca: fallback mix bawaan (fail closed).
     * `mix` selalu terisi bila leverage bisa di-parse (untuk diagnostik);
     * pemanggil HARUS memilih lewat hlMixForCoin, bukan memakai mix mentah.
     */
    function parseHlLeverageData(doc, nowMs) {
        var now = Number.isFinite(nowMs) ? nowMs : Date.now();
        if (!doc || typeof doc !== 'object' || !doc.leverage ||
            typeof doc.leverage !== 'object') {
            return hlEmptyResult('invalid', 'dokumen tanpa leverage');
        }
        var mix = leverageBucketsToMix(doc.leverage);
        if (!mix) return hlEmptyResult('invalid', 'bucket leverage tidak bisa di-parse');
        var cov = (doc.coverage && typeof doc.coverage === 'object') ? doc.coverage : {};
        var minW = num(cov.minWalletsWithPositions, HL_LEVERAGE_MIN_WALLETS);
        var minP = num(cov.minPositions, HL_LEVERAGE_MIN_POSITIONS);
        var maxAgeS = num(cov.maxAgeSecs, HL_LEVERAGE_MAX_AGE_MS / 1000);
        if (!(minW > 0)) minW = HL_LEVERAGE_MIN_WALLETS;
        if (!(minP > 0)) minP = HL_LEVERAGE_MIN_POSITIONS;
        if (!(maxAgeS > 0)) maxAgeS = HL_LEVERAGE_MAX_AGE_MS / 1000;
        var genMs = Date.parse(doc.generatedAt);
        if (!Number.isFinite(genMs)) {
            return hlEmptyResult('invalid', 'generatedAt tidak bisa dibaca');
        }
        var res = hlEmptyResult('ok', '');
        res.generatedAtMs = genMs;
        res.ageMs = Math.max(0, now - genMs);
        res.method = (typeof doc.method === 'string') ? doc.method : null;
        res.coverage = { minWalletsWithPositions: minW, minPositions: minP, maxAgeSecs: maxAgeS };
        var smp = (doc.sample && typeof doc.sample === 'object') ? doc.sample : {};
        res.sample = {
            walletsWithPositions: num(smp.walletsWithPositions, 0),
            positionsTotal: num(smp.positionsTotal, 0),
            walletsOk: num(smp.walletsOk, 0),
            median: num(smp.median, NaN),
            mean: num(smp.mean, NaN),
            crossSharePct: num(smp.crossSharePct, NaN)
        };
        // Pakai total dari leverage.total bila sample tidak menyebutkannya.
        if (!(res.sample.positionsTotal > 0)) {
            res.sample.positionsTotal = num(doc.leverage.total, 0);
        }
        res.mix = mix;
        if (doc.leverage.byCoin && typeof doc.leverage.byCoin === 'object') {
            res.mixByCoin = {};
            res.byCoinTotals = {};
            var coins = Object.keys(doc.leverage.byCoin);
            for (var ci = 0; ci < coins.length; ci++) {
                var bc = doc.leverage.byCoin[coins[ci]];
                var bm = leverageBucketsToMix(bc);
                if (bm) {
                    res.mixByCoin[coins[ci]] = bm;
                    res.byCoinTotals[coins[ci]] = num(bc.total, 0);
                }
            }
        }
        if (doc.markPrices && typeof doc.markPrices === 'object') res.markPrices = doc.markPrices;
        if (doc.liquidationPx && typeof doc.liquidationPx === 'object') res.liqRaw = doc.liquidationPx;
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
     * Mix efektif untuk satu koin. Return {mix, source} dengan source
     * 'sampled[:COIN]' | 'builtin'. byCoin dipakai hanya bila totalnya
     * >= 50 posisi (ambang schema §4 untuk data per-koin yang bermakna —
     * di bawah itu noise per-koin lebih besar daripada manfaatnya; bukti:
     * subsampel mentah fixture hanya 25 posisi BTC tapi median 20x vs
     * median global 5x — murni noise sampel kecil); kalau tidak, mix
     * global sampel.
     */
    function hlMixForCoin(parsed, coin) {
        if (parsed && (parsed.status === 'ok' || parsed.status === 'thin') && parsed.mix) {
            var c = String(coin || '').toUpperCase();
            if (parsed.mixByCoin && parsed.mixByCoin[c] &&
                (parsed.byCoinTotals[c] || 0) >= 50) {
                return { mix: parsed.mixByCoin[c], source: 'sampled:' + c };
            }
            return { mix: parsed.mix, source: 'sampled' };
        }
        return { mix: LEVERAGE_MIX, source: 'builtin' };
    }

    /**
     * Band liquidationPx koin -> [{side, price, notionalUsd, count}]
     * (harga ABSOLUT, siap digambar). Hanya bila parsed.status === 'ok'
     * (sampel tipis / basi / invalid -> []), dan hanya bila koin itu
     * punya long.count + short.count >= 20 (schema §5).
     * Dua bentuk band dibaca:
     *   produksi: distPctLo/distPctHi relatif thd markPrices[coin]
     *     (band tengah = (lo+hi)/2; overflow lo=null -> hi-0,5pp,
     *     hi=null -> lo+0,5pp — asumsi lebar 1pp yang sama);
     *   fixture lama: lo/hi $ absolut -> harga tengah band.
     * Band tanpa notional/count, atau yang harganya tidak terhingga,
     * dibuang. Urutan: sesuai file (per sisi, long dulu).
     */
    function hlLiqBands(parsed, coin) {
        if (!parsed || parsed.status !== 'ok' || !parsed.liqRaw) return [];
        var c = String(coin || '').toUpperCase();
        var entry = parsed.liqRaw[c];
        if (!entry || typeof entry !== 'object') return [];
        var totalCount = 0;
        var sides = ['long', 'short'];
        for (var s0 = 0; s0 < sides.length; s0++) {
            var e0 = entry[sides[s0]];
            if (e0) totalCount += num(e0.count, 0);
        }
        if (totalCount < 20) return [];
        var mark = parsed.markPrices ? num(parsed.markPrices[c], NaN) : NaN;
        var out = [];
        for (var s = 0; s < sides.length; s++) {
            var side = sides[s];
            var e = entry[side];
            if (!e || !Array.isArray(e.bands)) continue;
            for (var b = 0; b < e.bands.length; b++) {
                var band = e.bands[b] || {};
                var notional = num(band.notionalUsd, 0);
                var count = num(band.count, 0);
                if (!(notional > 0) || !(count > 0)) continue;
                var price = NaN;
                if (band.distPctLo !== undefined || band.distPctHi !== undefined) {
                    // Band relatif (produksi) — butuh mark saat generate.
                    if (!Number.isFinite(mark) || !(mark > 0)) continue;
                    var lo = band.distPctLo, hi = band.distPctHi;
                    var center;
                    if (lo != null && hi != null) center = (Number(lo) + Number(hi)) / 2;
                    else if (lo == null && hi != null) center = Number(hi) - 0.5;
                    else if (hi == null && lo != null) center = Number(lo) + 0.5;
                    else continue;
                    if (!Number.isFinite(center)) continue;
                    price = mark * (1 + center / 100);
                } else if (band.lo != null && band.hi != null) {
                    // Band $ absolut (fixture lama).
                    var alo = Number(band.lo), ahi = Number(band.hi);
                    if (!Number.isFinite(alo) || !Number.isFinite(ahi) || !(ahi > alo)) continue;
                    price = (alo + ahi) / 2;
                } else continue;
                if (!Number.isFinite(price) || !(price > 0)) continue;
                out.push({ side: side, price: price, notionalUsd: notional, count: count });
            }
        }
        return out;
    }

    /**
     * Bangun grid intensitas dari candle 15m + OI + rasio long/short.
     *
     * candles: [{time (detik), open, high, low, close}] ascending, 15m.
     * oi:      [{t (detik), usd}] OI dalam USD, ascending (boleh lebih panjang
     *          dari candles; yang dipakai hanya yang sejajar bucket candle).
     * lsRatio: [{t (detik), longPct}] pangsa long 0..1, ascending (boleh kosong
     *          -> longPct default 0,5).
     * opts: {levels} jumlah level harga (default 48).
     * opts.standingOi: total OI agregasi (USD) pada AWAL jendela — stok
     *          posisi lama yang masih terbuka saat jendela dibuka (> 0
     *          mengaktifkan seed standing, lihat header STANDING OI).
     * opts.historyCandles: [{close, vol}] candle untuk histogram sebaran
     *          entri posisi lama (7 hari bila ada; default = candle jendela
     *          24 jam sendiri). Bobot = volume (base asset); vol kosong/0
     *          dihitung bobot 1.
     * opts.leverageMix: [{lev, w}] mix leverage yang dipakai grid ini
     *          (lane 3: mix sampel Hyperliquid bila file data segar;
     *          default = LEVERAGE_MIX bawaan). Bobot harus berjumlah 1.
     *
     * Return: {times[], levelPrices[], longGrid, shortGrid (Float64Array,
     * flat [bucket * levels + level]), maxIntensity, totals:{longUsd, shortUsd},
     * lo, hi, levelHeight, buckets, leverageMix,
     * standing: null | {notional, longUsd, shortUsd, histCandles, histDays}}
     * totals SUDAH mencakup seed standing (bila ada); standing merinci
     * bagiannya supaya pemanggil bisa memisahkan stok vs arus dOI.
     * Satu sel = estimasi dolar posisi yang ke-liquid bila harga menyentuh
     * level itu pada bucket itu (BUKAN dolar yang pasti terlikuidasi).
     */
    function buildIntensityGrid(opts) {
        opts = opts || {};
        var candles = Array.isArray(opts.candles) ? opts.candles : [];
        var oi = Array.isArray(opts.oi) ? opts.oi : [];
        var ls = Array.isArray(opts.lsRatio) ? opts.lsRatio : [];
        var levels = opts.levels > 0 ? Math.floor(opts.levels) : PRICE_LEVELS;
        // Mix leverage efektif grid ini (lane 3): sampel terukur bila
        // pemanggil menyediakannya, else mix asumsi bawaan. Tanpa ini
        // grid BIT-IDENTIK dengan perilaku lama (test-sweep mengunci itu).
        var effMix = (Array.isArray(opts.leverageMix) && opts.leverageMix.length > 0)
            ? opts.leverageMix : LEVERAGE_MIX;

        var out = {
            times: [], levelPrices: [], longGrid: null, shortGrid: null,
            maxIntensity: 0, totals: { longUsd: 0, shortUsd: 0 },
            lo: 0, hi: 0, levelHeight: 0, buckets: 0, standing: null,
            leverageMix: effMix
        };
        if (candles.length < 2) return out;

        // Potong ke 96 bucket terakhir (24 jam).
        var cs = candles.slice(-BUCKETS_24H);
        var lo = Infinity, hi = -Infinity;
        for (var i = 0; i < cs.length; i++) {
            if (cs[i].low > 0 && cs[i].low < lo) lo = cs[i].low;
            if (cs[i].high > hi) hi = cs[i].high;
        }
        if (!(lo > 0) || !(hi > lo)) return out;
        var pad = (hi - lo) * 0.02 + 1e-9;
        lo -= pad; hi += pad;
        var levelHeight = (hi - lo) / levels;
        var levelPrices = [];
        for (var l = 0; l < levels; l++) levelPrices.push(lo + (l + 0.5) * levelHeight);

        // Index OI + rasio per waktu bucket (bucket = open time candle).
        function valueAt(series, t, key, dflt) {
            // Binary search: nilai terakhir dengan series[k].t <= t.
            var loI = 0, hiI = series.length - 1, found = -1;
            while (loI <= hiI) {
                var mid = (loI + hiI) >> 1;
                if (num(series[mid].t) <= t) { found = mid; loI = mid + 1; }
                else hiI = mid - 1;
            }
            if (found < 0) return dflt;
            var v = num(series[found][key], NaN);
            return Number.isFinite(v) ? v : dflt;
        }

        var n = cs.length;
        var longGrid = new Float64Array(n * levels);
        var shortGrid = new Float64Array(n * levels);
        var times = [];
        var maxI = 0;
        var totL = 0, totS = 0;

        for (var b = 0; b < n; b++) {
            var c = cs[b];
            times.push(c.time);
            if (b === 0) continue;
            var oiNow = valueAt(oi, c.time, 'usd', NaN);
            var oiPrev = valueAt(oi, cs[b - 1].time, 'usd', NaN);
            if (!Number.isFinite(oiNow) || !Number.isFinite(oiPrev)) continue;
            var dOi = oiNow - oiPrev;
            if (!(dOi > 0)) continue; // hanya kenaikan OI = entri baru (lihat header)
            var entry = c.close;
            if (!(entry > 0)) continue;
            var longPct = valueAt(ls, c.time, 'longPct', 0.5);
            if (!(longPct >= 0 && longPct <= 1)) longPct = 0.5;
            var longNotional = dOi * longPct;
            var shortNotional = dOi * (1 - longPct);
            totL += longNotional; totS += shortNotional;
            for (var m = 0; m < effMix.length; m++) {
                var lev = effMix[m].lev, w = effMix[m].w;
                var lpLong = liquidationPrice(entry, lev, 'long');
                var lpShort = liquidationPrice(entry, lev, 'short');
                var liL = Math.floor((lpLong - lo) / levelHeight);
                var liS = Math.floor((lpShort - lo) / levelHeight);
                if (liL >= 0 && liL < levels) {
                    var vL = longNotional * w;
                    longGrid[b * levels + liL] += vL;
                    if (longGrid[b * levels + liL] > maxI) maxI = longGrid[b * levels + liL];
                }
                if (liS >= 0 && liS < levels) {
                    var vS = shortNotional * w;
                    shortGrid[b * levels + liS] += vS;
                    if (shortGrid[b * levels + liS] > maxI) maxI = shortGrid[b * levels + liS];
                }
            }
        }

        // ---- STANDING OI (seed posisi lama, bucket 0) ----
        // Stok posisi yang sudah terbuka saat jendela dibuka. Karena entry
        // aslinya tidak diketahui, sebarannya diasumsikan mengikuti histogram
        // close candle histori (bobot volume): harga tempat paling banyak
        // diperdagangkan = tempat paling banyak posisi lama dibuka. Entri di
        // luar [lo, hi] gugur (bobotnya hilang — likuidasinya di luar grid
        // yang digambar). Sisi long/short pakai rasio long/short di awal
        // jendela. Sel seed masuk bucket 0 supaya sweep expiry (sweepGrid)
        // memperlakukannya sebagai terbentuk di awal jendela.
        var standingOi = num(opts.standingOi, 0);
        if (standingOi > 0 && n > 0) {
            var hist = Array.isArray(opts.historyCandles) && opts.historyCandles.length > 0
                ? opts.historyCandles : cs;
            var wPerLevel = new Float64Array(levels);
            var wTotal = 0;
            for (var h = 0; h < hist.length; h++) {
                var hc = num(hist[h].close, NaN);
                if (!(hc > 0)) continue;
                var hLi = Math.floor((hc - lo) / levelHeight);
                if (hLi < 0 || hLi >= levels) continue;
                var hw = num(hist[h].vol, NaN);
                if (!(hw > 0)) hw = 1;
                wPerLevel[hLi] += hw;
                wTotal += hw;
            }
            if (wTotal > 0) {
                var longPct0 = valueAt(ls, cs[0].time, 'longPct', 0.5);
                if (!(longPct0 >= 0 && longPct0 <= 1)) longPct0 = 0.5;
                var stL = 0, stS = 0;
                for (var sl = 0; sl < levels; sl++) {
                    if (!(wPerLevel[sl] > 0)) continue;
                    var entryNotional = standingOi * (wPerLevel[sl] / wTotal);
                    var stLong = entryNotional * longPct0;
                    var stShort = entryNotional * (1 - longPct0);
                    stL += stLong; stS += stShort;
                    // Entry di level sl: harga entry = harga level itu.
                    var stEntry = levelPrices[sl];
                    for (var sm = 0; sm < effMix.length; sm++) {
                        var sLev = effMix[sm].lev, sW = effMix[sm].w;
                        var sLpL = liquidationPrice(stEntry, sLev, 'long');
                        var sLpS = liquidationPrice(stEntry, sLev, 'short');
                        var sLiL = Math.floor((sLpL - lo) / levelHeight);
                        var sLiS = Math.floor((sLpS - lo) / levelHeight);
                        if (sLiL >= 0 && sLiL < levels) {
                            var sVL = stLong * sW;
                            longGrid[0 * levels + sLiL] += sVL;
                            if (longGrid[sLiL] > maxI) maxI = longGrid[sLiL];
                        }
                        if (sLiS >= 0 && sLiS < levels) {
                            var sVS = stShort * sW;
                            shortGrid[0 * levels + sLiS] += sVS;
                            if (shortGrid[sLiS] > maxI) maxI = shortGrid[sLiS];
                        }
                    }
                }
                totL += stL; totS += stS;
                out.standing = {
                    notional: standingOi, longUsd: stL, shortUsd: stS,
                    histCandles: hist.length,
                    histDays: hist.length > 0 && hist[0].time
                        ? (cs[cs.length - 1].time - hist[0].time) / 86400 : 0
                };
            }
        }

        out.times = times;
        out.levelPrices = levelPrices;
        out.longGrid = longGrid;
        out.shortGrid = shortGrid;
        out.maxIntensity = maxI;
        out.totals = { longUsd: totL, shortUsd: totS };
        out.lo = lo; out.hi = hi; out.levelHeight = levelHeight; out.buckets = n;
        return out;
    }

    /**
     * Gabung seri OI beberapa venue jadi satu seri agregasi (jumlah USD).
     *
     * seriesList: [{source, rows:[{t (detik), usd}]}] — tiap venue boleh
     * punya panjang/cakupan berbeda (mis. Bitget v3 history hanya 30 bar
     * = 7,5 jam terakhir). OI adalah STOK, jadi cakupan yang pendek
     * TIDAK boleh membuat agregasi melonjak/turun saat venue itu muncul /
     * hilang dari cakupan: venue di-backfill dengan nilai pertamanya untuk
     * bucket sebelum observasi pertama, dan di-forward-fill dengan nilai
     * terakhirnya untuk bucket setelah observasi terakhir — tanpa
     * observasi baru, perubahannya diasumsikan 0, bukan entri/keluar
     * posisi. Tanpa ini, Bitget yang baru muncul 7,5 jam lalu akan
     * menciptakan lonjakan dOI palsu ~$2,2 Mlr di satu bucket.
     * Timestamp disejajarkan ke bucket 900 detik; Bitget dikoreksi
     * -1 bucket oleh fetcher-nya (timestamp-nya akhir periode, bukan
     * awal). Venue yang duplikat timestamp dalam satu bucket: nilai
     * terakhir menang.
     *
     * Return: {rows: [{t, usd}] ascending, padat per 900 dtk dari bucket
     * terawal sampai terakhir (jumlah venue per bucket),
     * venues: [label venue yang berkontribusi >= 1 titik],
     * perVenue: {label: {points, firstUsd, lastUsd}}}
     * Murni — dipakai Node (smoke test) dan browser (fetchOiHistory).
     */
    function mergeOiSeries(seriesList) {
        var perVenue = {};
        var venues = [];
        var byVenue = [];
        var list = Array.isArray(seriesList) ? seriesList : [];
        for (var i = 0; i < list.length; i++) {
            var s = list[i] || {};
            var label = String(s.source || ('venue' + i));
            var rows = Array.isArray(s.rows) ? s.rows : [];
            if (rows.length === 0) continue;
            var seen = {}; // bucket -> usd terakhir venue ini
            for (var j = 0; j < rows.length; j++) {
                var t = num(rows[j].t, NaN);
                var usd = num(rows[j].usd, NaN);
                if (!Number.isFinite(t) || t <= 0 || !Number.isFinite(usd) || usd < 0) continue;
                var b = Math.floor(t / 900) * 900;
                seen[b] = usd;
            }
            var keys = Object.keys(seen).map(Number).sort(function (a, b) { return a - b; });
            if (keys.length === 0) continue;
            venues.push(label);
            perVenue[label] = { points: keys.length, firstUsd: seen[keys[0]], lastUsd: seen[keys[keys.length - 1]] };
            byVenue.push({ label: label, keys: keys, seen: seen });
        }
        var merged = [];
        if (byVenue.length === 0) return { rows: merged, venues: venues, perVenue: perVenue };
        var minB = Infinity, maxB = -Infinity;
        for (var v = 0; v < byVenue.length; v++) {
            if (byVenue[v].keys[0] < minB) minB = byVenue[v].keys[0];
            var lk = byVenue[v].keys[byVenue[v].keys.length - 1];
            if (lk > maxB) maxB = lk;
        }
        // Pointer per venue: nilai berjalan (backfill = nilai pertama,
        // forward-fill = nilai terakhir yang terlihat).
        var ptr = [], cur = [];
        for (var p = 0; p < byVenue.length; p++) { ptr.push(0); cur.push(byVenue[p].seen[byVenue[p].keys[0]]); }
        for (var b = minB; b <= maxB; b += 900) {
            var sum = 0;
            for (var w = 0; w < byVenue.length; w++) {
                var ks = byVenue[w].keys;
                while (ptr[w] < ks.length && ks[ptr[w]] <= b) {
                    cur[w] = byVenue[w].seen[ks[ptr[w]]];
                    ptr[w]++;
                }
                sum += cur[w];
            }
            merged.push({ t: b, usd: sum });
        }
        return { rows: merged, venues: venues, perVenue: perVenue };
    }

    /** Total intensitas per level (dijumlahkan sepanjang waktu). */
    function aggregateLevels(grid, levels) {
        var perLevel = new Float64Array(levels);
        if (!grid) return perLevel;
        var buckets = Math.floor(grid.length / levels);
        for (var b = 0; b < buckets; b++) {
            for (var l = 0; l < levels; l++) perLevel[l] += grid[b * levels + l];
        }
        return perLevel;
    }

    /**
     * Klaster maks: level long terkuat di BAWAH harga saat ini dan level short
     * terkuat di ATAS harga saat ini. Return [{side, price, value, level}].
     */
    function topClusters(gridObj, currentPrice, count) {
        count = count > 0 ? count : 1;
        var out = [];
        if (!gridObj || !gridObj.longGrid || !gridObj.shortGrid) return out;
        if (!(currentPrice > 0)) return out;
        var levels = gridObj.levelPrices.length;
        var aggL = aggregateLevels(gridObj.longGrid, levels);
        var aggS = aggregateLevels(gridObj.shortGrid, levels);
        // Bucket tempat intensitas level itu paling besar — dipakai menjangkar
        // pill callout secara horizontal (di kolom waktu klasternya).
        function peakTime(grid, level) {
            var best = -1, bestV = 0;
            var buckets = Math.floor(grid.length / levels);
            for (var b = 0; b < buckets; b++) {
                var v = grid[b * levels + level];
                if (v > bestV) { bestV = v; best = b; }
            }
            if (best < 0 || !gridObj.times) return null;
            return gridObj.times[best];
        }
        function topN(agg, grid, wantBelow) {
            var best = [];
            for (var l = 0; l < levels; l++) {
                var p = gridObj.levelPrices[l];
                if (wantBelow ? p >= currentPrice : p <= currentPrice) continue;
                best.push({ level: l, price: p, value: agg[l], time: peakTime(grid, l) });
            }
            best.sort(function (a, b) { return b.value - a.value; });
            return best.slice(0, count);
        }
        var longs = topN(aggL, gridObj.longGrid, true);
        var shorts = topN(aggS, gridObj.shortGrid, false);
        for (var i = 0; i < longs.length; i++) out.push({ side: 'long', price: longs[i].price, value: longs[i].value, level: longs[i].level, time: longs[i].time });
        for (var j = 0; j < shorts.length; j++) out.push({ side: 'short', price: shorts[j].price, value: shorts[j].value, level: shorts[j].level, time: shorts[j].time });
        return out;
    }

    /**
     * Sapuan klaster (sweep expiry): sel yang levelnya sudah dilewati harga
     * setelah terbentuk dianggap sudah terlikuidasi dan dihapus dari grid.
     *
     * gridObj: hasil buildIntensityGrid (tidak diubah — return salinan).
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
            leverageMix: gridObj ? gridObj.leverageMix : null
        };
        if (!gridObj || !gridObj.longGrid || !gridObj.shortGrid) return out;
        if (!Array.isArray(path) || path.length === 0) {
            out.longGrid = gridObj.longGrid.slice();
            out.shortGrid = gridObj.shortGrid.slice();
            out.maxIntensity = gridObj.maxIntensity;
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
        var swept = 0, newMax = 0;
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
        for (var k = 0; k < newLong.length; k++) {
            if (newLong[k] > newMax) newMax = newLong[k];
            if (newShort[k] > newMax) newMax = newShort[k];
        }
        out.longGrid = newLong;
        out.shortGrid = newShort;
        out.maxIntensity = newMax;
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
    var POLL_MS = 15000;          // refresh OI/LS/depth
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

    /* ------ Sumber data OI: agregasi multi-venue (publik, tanpa key) ----- */
    /* Tiap venue = 1 fetcher yang mengembalikan {source, rows:[{t, usd}]}
     * atau reject bila venue itu gagal — fetchOiHistory menggabungkan yang
     * berhasil via mergeOiSeries dan TIDAK PERNAH gagal total selama >= 1
     * venue merespons (>= 10 titik). Verifikasi endpoint 30 Nov 2026:
     *   Binance: /futures/data/openInterestHist (sumOpenInterestValue, USD).
     *     CATATAN: path /fapi/v1/openInterestHist mengembalikan 404 HTML
     *     lewat egress SOCKS NL (klines + LS ratio di host yang sama jalan),
     *     jadi /futures/data dipakai primer, /fapi/v1 hanya fallback.
     *     Direct dari VM: 451 geoblock; dari browser user (ID) jalan.
     *   Bybit: /v5/market/open-interest, openInterest (BTC) x harga -> USD.
     *     Direct dari VM: diblokir CloudFront (country); via SOCKS NL jalan.
     *   OKX: /rubik/stat/contracts/open-interest-history, oiUsd langsung.
     *     Direct dari VM jalan. (Path /public/open-interest-history 404 —
     *     jangan pakai.)
     *   Bitget: /api/v3/market/open-interest-history, openInterestValue
     *     (USD). v2 TIDAK punya endpoint ini (404). Timestamp-nya AKHIR
     *     periode (dokumen resmi) -> dikurangi 1 bucket (900 dtk) supaya
     *     sejajar awal-periode venue lain. CATATAN: endpoint ini hanya
     *     mengembalikan 30 bar terakhir (7,5 jam; param limit diabaikan) —
     *     mergeOiSeries menanganinya via backfill/forward-fill.
     *   HTX: /linear-swap-api/v1/swap_his_open_interest, amount_type=1,
     *     field `value` (USD). Tanpa amount_type -> error 1066.
     * Venue lain (Gate/BingX/MEXC/KuCoin/Bitunix/Hotcoin/Crypto.com/
     * WhiteBIT/Deribit/Bitfinex/Kraken/Aster/Hyperliquid/Lighter) TIDAK
     * punya endpoint OI-history publik tanpa key — lihat header file.
     * Rasio long/short: Binance topLongShortPositionRatio (posisi top
     * trader, tertimbang ukuran — primer sejak lane C) -> Binance
     * globalLongShortAccountRatio -> Bybit account-ratio (fetchLsRatio);
     * agregasi rasio antar-venue di luar scope lane ini. */

    function oiBase(symbol) {
        var s = String(symbol || '').toUpperCase();
        return s.replace(/USDT$/, '').replace(/USD$/, '') || 'BTC';
    }

    function parseBinanceOiRows(rows) {
        if (!Array.isArray(rows) || rows.length === 0) throw new Error('EMPTY_OI');
        var out = [];
        for (var i = 0; i < rows.length; i++) {
            var v = num(rows[i].sumOpenInterestValue, NaN);
            var t = Math.floor(num(rows[i].timestamp) / 1000);
            if (Number.isFinite(v) && t > 0) out.push({ t: t, usd: v });
        }
        if (out.length < 10) throw new Error('OI_TOO_SHORT');
        return out;
    }

    function fetchOiVenueBinance(symbol) {
        var u1 = 'https://fapi.binance.com/futures/data/openInterestHist?symbol=' + symbol + '&period=15m&limit=100';
        var u2 = 'https://fapi.binance.com/fapi/v1/openInterestHist?symbol=' + symbol + '&period=15m&limit=100';
        return fetchJson(u1).then(parseBinanceOiRows).catch(function () {
            return fetchJson(u2).then(parseBinanceOiRows);
        }).then(function (out) { return { source: 'Binance', rows: out }; });
    }

    function fetchOiVenueBybit(symbol, refPrice) {
        var burl = 'https://api.bybit.com/v5/market/open-interest?category=linear&symbol=' + symbol + '&intervalTime=15min&limit=200';
        return fetchJson(burl).then(function (j) {
            var list = j && j.result && Array.isArray(j.result.list) ? j.result.list : null;
            if (!list || list.length === 0) throw new Error('BYBIT_OI_EMPTY');
            if (j.retCode !== 0 && j.retCode !== '0') throw new Error('BYBIT_OI_' + j.retCode);
            var out = [];
            for (var i = 0; i < list.length; i++) {
                var btc = num(list[i].openInterest, NaN);
                var t = Math.floor(num(list[i].timestamp) / 1000);
                if (Number.isFinite(btc) && t > 0 && refPrice > 0) out.push({ t: t, usd: btc * refPrice });
            }
            out.sort(function (a, b) { return a.t - b.t; });
            if (out.length < 10) throw new Error('OI_TOO_SHORT');
            return { source: 'Bybit', rows: out };
        });
    }

    function fetchOiVenueOkx(symbol) {
        var inst = oiBase(symbol) + '-USDT-SWAP';
        var url = 'https://www.okx.com/api/v5/rubik/stat/contracts/open-interest-history?instType=SWAP&instId=' + inst + '&period=15m&limit=100';
        return fetchJson(url).then(function (j) {
            if (!j || j.code !== '0' || !Array.isArray(j.data) || j.data.length === 0) throw new Error('OKX_OI_EMPTY');
            var out = [];
            for (var i = 0; i < j.data.length; i++) {
                var r = j.data[i]; // [tsMs, oi, oiCcy, oiUsd]
                if (!Array.isArray(r) || r.length < 4) continue;
                var usd = num(r[3], NaN);
                var t = Math.floor(num(r[0]) / 1000);
                if (Number.isFinite(usd) && t > 0) out.push({ t: t, usd: usd });
            }
            out.sort(function (a, b) { return a.t - b.t; });
            if (out.length < 10) throw new Error('OI_TOO_SHORT');
            return { source: 'OKX', rows: out };
        });
    }

    function fetchOiVenueBitget(symbol) {
        var url = 'https://api.bitget.com/api/v3/market/open-interest-history?symbol=' + symbol + '&period=15m';
        return fetchJson(url).then(function (j) {
            var list = j && j.data && Array.isArray(j.data.list) ? j.data.list : null;
            if (!list || list.length === 0) throw new Error('BITGET_OI_EMPTY');
            if (j.code !== '00000' && j.code !== 0) throw new Error('BITGET_OI_' + j.code);
            var out = [];
            for (var i = 0; i < list.length; i++) {
                var usd = num(list[i].openInterestValue, NaN);
                // Timestamp Bitget = AKHIR periode -> geser ke awal periode.
                var t = Math.floor(num(list[i].timestamp) / 1000) - 900;
                if (Number.isFinite(usd) && t > 0) out.push({ t: t, usd: usd });
            }
            out.sort(function (a, b) { return a.t - b.t; });
            if (out.length < 10) throw new Error('OI_TOO_SHORT');
            return { source: 'Bitget', rows: out };
        });
    }

    function fetchOiVenueHtx(symbol) {
        var cc = oiBase(symbol) + '-USDT';
        var url = 'https://api.hbdm.com/linear-swap-api/v1/swap_his_open_interest?contract_code=' + cc + '&period=15min&size=100&amount_type=1';
        return fetchJson(url).then(function (j) {
            var tick = j && j.data && Array.isArray(j.data.tick) ? j.data.tick : null;
            if (!tick || tick.length === 0) throw new Error('HTX_OI_EMPTY');
            if (j.status !== 'ok') throw new Error('HTX_OI_' + j.status);
            var out = [];
            for (var i = 0; i < tick.length; i++) {
                var usd = num(tick[i].value, NaN);
                var t = Math.floor(num(tick[i].ts) / 1000);
                if (Number.isFinite(usd) && t > 0) out.push({ t: t, usd: usd });
            }
            out.sort(function (a, b) { return a.t - b.t; });
            if (out.length < 10) throw new Error('OI_TOO_SHORT');
            return { source: 'HTX', rows: out };
        });
    }

    // Registry venue OI (urutan = prioritas tampil di source line).
    var OI_VENUES = [
        { key: 'Binance', fetch: function (symbol, refPrice) { return fetchOiVenueBinance(symbol); } },
        { key: 'Bybit', fetch: function (symbol, refPrice) { return fetchOiVenueBybit(symbol, refPrice); } },
        { key: 'OKX', fetch: function (symbol, refPrice) { return fetchOiVenueOkx(symbol); } },
        { key: 'Bitget', fetch: function (symbol, refPrice) { return fetchOiVenueBitget(symbol); } },
        { key: 'HTX', fetch: function (symbol, refPrice) { return fetchOiVenueHtx(symbol); } }
    ];

    // OI 15m TERAGREGASI -> {source (venue kontributor, dipisah '+'),
    // rows:[{t, usd}], venues:[...], perVenue:{label:{points,firstUsd,lastUsd}}}.
    // Tiap venue gagal sendiri-sendiri; total gagal hanya bila SEMUA venue
    // gagal / terlalu pendek — chart tetap jalan selama >= 1 venue merespons.
    function fetchOiHistory(symbol, refPrice) {
        var jobs = OI_VENUES.map(function (v) {
            return v.fetch(symbol, refPrice).then(function (r) { return r; }, function () { return null; });
        });
        return Promise.all(jobs).then(function (results) {
            var ok = [];
            for (var i = 0; i < results.length; i++) {
                if (results[i] && Array.isArray(results[i].rows) && results[i].rows.length >= 10) ok.push(results[i]);
            }
            if (ok.length === 0) throw new Error('OI_ALL_VENUES_FAILED');
            var merged = mergeOiSeries(ok);
            if (merged.rows.length < 10) throw new Error('OI_TOO_SHORT');
            return {
                source: merged.venues.join('+'),
                rows: merged.rows,
                venues: merged.venues,
                perVenue: merged.perVenue
            };
        });
    }

    // Klines 15m 7 hari (672 bar) untuk histogram standing OI.
    // Binance limit 672 -> Bybit limit 672 -> OKX limit 300 (~3,1 hari).
    // Gagal semua = reject; pemanggil fallback ke candle 24 jam.
    function fetchCandles7d(symbol) {
        var burl = 'https://fapi.binance.com/fapi/v1/klines?symbol=' + symbol + '&interval=15m&limit=672';
        return fetchJson(burl).then(function (rows) {
            var out = normalizeKlines(rows);
            if (out.length < 100) throw new Error('KLINES7D_TOO_SHORT');
            return { source: 'Binance', rows: out };
        }).catch(function () {
            var yurl = 'https://api.bybit.com/v5/market/kline?category=linear&symbol=' + symbol + '&interval=15&limit=672';
            return fetchJson(yurl).then(function (j) {
                var list = j && j.result && Array.isArray(j.result.list) ? j.result.list : null;
                if (!list || list.length === 0) throw new Error('BYBIT_KLINE7D_EMPTY');
                if (j.retCode !== 0 && j.retCode !== '0') throw new Error('BYBIT_KLINE7D_' + j.retCode);
                var rows = [];
                for (var i = 0; i < list.length; i++) {
                    var e = list[i];
                    if (!Array.isArray(e) || e.length < 6) continue;
                    rows.push([Number(e[0]), String(e[1]), String(e[2]), String(e[3]), String(e[4]), String(e[5])]);
                }
                rows.sort(function (a, b) { return a[0] - b[0]; });
                var out = normalizeKlines(rows);
                if (out.length < 100) throw new Error('KLINES7D_TOO_SHORT');
                return { source: 'Bybit', rows: out };
            });
        }).catch(function () {
            var inst = oiBase(symbol) + '-USDT-SWAP';
            var ourl = 'https://www.okx.com/api/v5/market/candles?instId=' + inst + '&bar=15m&limit=300';
            return fetchJson(ourl).then(function (j) {
                if (!j || j.code !== '0' || !Array.isArray(j.data) || j.data.length === 0) throw new Error('OKX_KLINE7D_EMPTY');
                // OKX: [tsMs, open, high, low, close, vol, volCcy, volCcyQuote, confirm]
                var rows = [];
                for (var i = 0; i < j.data.length; i++) {
                    var r = j.data[i];
                    if (!Array.isArray(r) || r.length < 6) continue;
                    rows.push([Number(r[0]), String(r[1]), String(r[2]), String(r[3]), String(r[4]), String(r[5])]);
                }
                rows.sort(function (a, b) { return a[0] - b[0]; });
                var out = normalizeKlines(rows);
                if (out.length < 100) throw new Error('KLINES7D_TOO_SHORT');
                return { source: 'OKX', rows: out };
            });
        });
    }

    // Rasio long/short 15m -> [{t, longPct}].
    // PRIMER (sejak lane C, 30 Nov 2026): Binance topLongShortPositionRatio —
    // pangsa POSISI long/short top 20% akun bermargin terbesar, TERTIMBANG
    // UKURAN POSISI. Dokumen Binance: "Long Position % = Long positions of
    // top traders / Total open positions of top traders" (field JSON-nya
    // tetap bernama longAccount). Ini satu-satunya rasio publik yang
    // mengukur UANG, bukan kepala — yang dibutuhkan untuk membagi OI
    // (notional) ke long/short. Efek terukur pada fixture lane A (OI
    // 5-venue + standing, harga ~$59.406): split grid 76,1/23,9 ->
    // 66,7/33,3; top long $91,47M -> $80,21M @ 58.718, top short
    // $25,38M -> $35,25M @ 61.006 (ref Coinglass Model 1 19:19 WIB:
    // ~$53,81M @ 58.820 / ~$59,58M @ 61.228 — masih timpang, tapi membaik
    // di kedua sisi; level tetap dalam 0,4% dari Coinglass).
    // BATAS YANG DICATAT JUJUR: ini subgroup top trader Binance saja,
    // bukan seluruh pasar — rasio ukuran seluruh pasar selalu 1 (setiap
    // long ada short-nya), jadi angka ini BUKAN pangsa notional pasar.
    // Fallback berurutan: globalLongShortAccountRatio (pangsa AKUN long)
    // -> Bybit account-ratio (buyRatio, pangsa akun). Agregasi rasio
    // antar-venue di luar scope; source dicatat di S.lsSource supaya
    // legend bisa menyebutkannya.
    function parseBinanceLsRows(rows) {
        if (!Array.isArray(rows) || rows.length === 0) throw new Error('EMPTY_LS');
        var out = [];
        for (var i = 0; i < rows.length; i++) {
            var lp = num(rows[i].longAccount, NaN);
            var t = Math.floor(num(rows[i].timestamp) / 1000);
            if (Number.isFinite(lp) && t > 0) out.push({ t: t, longPct: Math.min(1, Math.max(0, lp)) });
        }
        if (out.length < 10) throw new Error('LS_TOO_SHORT');
        return out;
    }
    function fetchLsRatio(symbol) {
        var posUrl = 'https://fapi.binance.com/futures/data/topLongShortPositionRatio?symbol=' + symbol + '&period=15m&limit=100';
        var acctUrl = 'https://fapi.binance.com/futures/data/globalLongShortAccountRatio?symbol=' + symbol + '&period=15m&limit=100';
        return fetchJson(posUrl).then(function (rows) {
            return { source: 'Binance (posisi top trader)', rows: parseBinanceLsRows(rows) };
        }).catch(function () {
            return fetchJson(acctUrl).then(function (rows) {
                return { source: 'Binance (akun)', rows: parseBinanceLsRows(rows) };
            });
        }).catch(function () {
            var burl = 'https://api.bybit.com/v5/market/account-ratio?category=linear&symbol=' + symbol + '&period=15min&limit=100';
            return fetchJson(burl).then(function (j) {
                var list = j && j.result && Array.isArray(j.result.list) ? j.result.list : null;
                if (!list || list.length === 0) throw new Error('BYBIT_LS_EMPTY');
                if (j.retCode !== 0 && j.retCode !== '0') throw new Error('BYBIT_LS_' + j.retCode);
                var out = [];
                for (var i = 0; i < list.length; i++) {
                    var lp = num(list[i].buyRatio, NaN);
                    var t = Math.floor(num(list[i].timestamp) / 1000);
                    if (Number.isFinite(lp) && t > 0) out.push({ t: t, longPct: Math.min(1, Math.max(0, lp)) });
                }
                out.sort(function (a, b) { return a.t - b.t; });
                if (out.length < 10) throw new Error('LS_TOO_SHORT');
                return { source: 'Bybit (akun)', rows: out };
            });
        });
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

    // Order book -> {bidUsd, askUsd} dalam +-2% dari mark. Hanya statistik
    // legend; TIDAK dicampur ke grid likuidasi (order resting != likuidasi).
    function fetchDepthBand(symbol, mark) {
        if (!(mark > 0)) return Promise.resolve(null);
        var lo = mark * 0.98, hi = mark * 1.02;
        var url = 'https://fapi.binance.com/fapi/v1/depth?symbol=' + symbol + '&limit=100';
        return fetchJson(url).then(function (j) {
            if (!j || !Array.isArray(j.bids) || !Array.isArray(j.asks)) throw new Error('DEPTH_EMPTY');
            return sumBand(j.bids, j.asks, lo, hi);
        }).catch(function () {
            var burl = 'https://api.bybit.com/v5/market/orderbook?category=linear&symbol=' + symbol + '&limit=50';
            return fetchJson(burl).then(function (j) {
                var r = j && j.result ? j.result : null;
                if (!r || !Array.isArray(r.b) || !Array.isArray(r.a)) throw new Error('BYBIT_DEPTH_EMPTY');
                return sumBand(r.b, r.a, lo, hi);
            }).catch(function () { return null; });
        });
    }

    function sumBand(bids, asks, lo, hi) {
        var bid = 0, ask = 0;
        for (var i = 0; i < bids.length; i++) {
            var p = num(bids[i][0], NaN), q = num(bids[i][1], NaN);
            if (Number.isFinite(p) && Number.isFinite(q) && p >= lo && p <= hi) bid += p * q;
        }
        for (var j = 0; j < asks.length; j++) {
            var p2 = num(asks[j][0], NaN), q2 = num(asks[j][1], NaN);
            if (Number.isFinite(p2) && Number.isFinite(q2) && p2 >= lo && p2 <= hi) ask += p2 * q2;
        }
        return { bidUsd: bid, askUsd: ask };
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
                depthBand: null,
                source: null,
                lsSource: null,    // sumber rasio long/short (refresh terakhir)
                venues: [],        // venue OI yang berkontribusi (refresh terakhir)
                perVenueOi: null,  // {venue: {points, firstUsd, lastUsd}}
                standing: null,    // {notional, longUsd, shortUsd, ...} seed standing OI
                levData: null,     // hasil parseHlLeverageData (cache 5 mnt)
                levFetchedAt: 0,   // ms terakhir fetch file leverage
                levMix: null,      // mix efektif untuk pair saat ini
                levMixSource: 'builtin', // 'sampled[:COIN]' | 'builtin'
                levStatus: 'missing',    // ok | thin | stale | invalid | missing
                verifiedLiq: [],   // [{side, price, notionalUsd, count}] band liqPx sampel
                sweepPath: null,       // [{t, lo, hi}] rentang harga pasca-grid
                sweptCount: 0,         // sel yang terhapus karena tersapu
                renderThreshold: 0.85, // ambang tampil sel (log-normalisasi)
                renderThresholdUsd: 0, // nilai dolar pada ambang tampil
                status: 'idle', // idle | loading | ok | error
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

            function ensureDom() {
                var main = el('main-chart');
                var rsi = el('rsi-chart');
                if (!main) return false;
                if (!S.canvas) {
                    var cv = document.createElement('canvas');
                    cv.id = 'liq-heatmap-canvas';
                    cv.setAttribute('aria-hidden', 'true');
                    S.canvas = cv;
                    S.ctx = cv.getContext('2d');
                    main.insertBefore(cv, main.firstChild);
                }
                if (!S.toggleEl) {
                    var btn = makeEl('button', 'liq-toggle', '');
                    btn.type = 'button';
                    btn.id = 'liq-toggle';
                    btn.setAttribute('aria-pressed', S.visible ? 'true' : 'false');
                    btn.setAttribute('aria-label', 'Peta Panas Likuidasi (estimasi) — nyalakan/matikan');
                    btn.setAttribute('title', 'Peta Panas Likuidasi — estimasi dari OI publik (bukan data Coinglass)');
                    // Ikon saja, tanpa teks: pill "Heatmap Aktif" menutupi
                    // chart dan tidak berguna (status terlihat dari legend).
                    btn.innerHTML = '<svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true" focusable="false"><rect x="2" y="10" width="4" height="8" rx="1" fill="#4c1d95"/><rect x="8" y="6" width="4" height="12" rx="1" fill="#22d3ee"/><rect x="14" y="2" width="4" height="16" rx="1" fill="#facc15"/></svg>';
                    btn.addEventListener('click', function () { setVisible(!S.visible); });
                    S.toggleEl = btn;
                    main.appendChild(btn);
                }
                if (!S.pillShortEl) {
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
                if (!S.legendEl && rsi && rsi.parentNode) {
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
                try {
                    var jumpBtn = document.getElementById('chart-jump-right');
                    if (jumpBtn && typeof MutationObserver !== 'undefined' && !S.jumpObs) {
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

            /* ---------- data leverage terukur (Hyperliquid, lane 3) ---------- */

            // Fetch data/hyperliquid-leverage.json (cache 5 menit — file
            // berubah tiap 10 menit; refresh() jalan tiap 15 dtk, jadi
            // tanpa cache ini akan men-download ~300 KB berkali-kali).
            // Gagal total (404 / network) BUKAN error: status 'missing'
            // -> mix asumsi bawaan, tanpa pesan error di UI (schema §7.1).
            function fetchHlLeverage() {
                var now = Date.now();
                if (S.levData && (now - S.levFetchedAt) < 5 * 60 * 1000) {
                    return Promise.resolve(S.levData);
                }
                return fetchJson(HL_LEVERAGE_URL, { cache: 'no-store' }).then(function (doc) {
                    var parsed = parseHlLeverageData(doc, Date.now());
                    S.levData = parsed;
                    S.levFetchedAt = Date.now();
                    return parsed;
                }).catch(function () {
                    var parsed = hlEmptyResult('missing', 'file tidak ada / gagal fetch');
                    S.levData = parsed;
                    S.levFetchedAt = Date.now();
                    return parsed;
                });
            }

            function refresh() {
                if (!S.visible) return Promise.resolve(false);
                var session = S.session;
                S.status = 'loading';
                renderLegend();
                var pair = S.pair;
                var price = currentPrice();
                var candlesP = (function () {
                    var c = pickCandles();
                    if (c) return Promise.resolve({ source: 'chart', rows: c });
                    return fetchKlines15m(pair);
                })();
                return Promise.all([
                    candlesP,
                    fetchOiHistory(pair, price > 0 ? price : NaN),
                    fetchLsRatio(pair).catch(function () { return { source: '—', rows: [] }; }),
                    fetchDepthBand(pair, price > 0 ? price : NaN).catch(function () { return null; }),
                    fetchCandles7d(pair).catch(function () { return null; }),
                    fetchHlLeverage()
                ]).then(function (parts) {
                    if (session !== S.session) return false;
                    var candles = parts[0].rows;
                    var oiRes = parts[1];
                    var oi = oiRes.rows;
                    var ls = parts[2].rows;
                    S.lsSource = parts[2].source || null;
                    S.depthBand = parts[3];
                    S.source = oiRes.source;
                    // Venue yang benar-benar berkontribusi (untuk legend —
                    // lane UI membaca daftar ini dari getState()).
                    S.venues = oiRes.venues || [];
                    S.perVenueOi = oiRes.perVenue || null;
                    // Standing OI: total OI agregasi pada awal jendela
                    // (nilai terakhir <= open candle pertama; bila tidak
                    // ada, titik OI pertama yang tersedia).
                    var standingOi = 0;
                    if (candles.length > 0 && oi.length > 0) {
                        var t0 = candles[0].time;
                        var sv = NaN;
                        for (var oiI = 0; oiI < oi.length; oiI++) {
                            if (oi[oiI].t <= t0) sv = oi[oiI].usd;
                            else break;
                        }
                        if (!Number.isFinite(sv)) sv = oi[0].usd;
                        if (sv > 0) standingOi = sv;
                    }
                    // Histogram standing: candle 7 hari bila fetch-nya
                    // berhasil (>= 100 bar), fallback candle 24 jam.
                    var histCandles = candles;
                    var hist7d = parts[4];
                    if (hist7d && Array.isArray(hist7d.rows) && hist7d.rows.length >= 100) {
                        histCandles = hist7d.rows;
                    }
                    // Leverage terukur (lane 3): mix sampel Hyperliquid
                    // bila file segar + memadai, else mix asumsi bawaan.
                    // Overlay liqPx terverifikasi hanya bila status 'ok'.
                    var lev = parts[5] || null;
                    var levFor = hlMixForCoin(lev, S.base);
                    S.levData = lev;
                    S.levStatus = lev ? lev.status : 'missing';
                    S.levMix = levFor.mix;
                    S.levMixSource = levFor.source;
                    S.verifiedLiq = hlLiqBands(lev, S.base);
                    var grid = buildIntensityGrid({ candles: candles, oi: oi, lsRatio: ls, standingOi: standingOi, historyCandles: histCandles, leverageMix: S.levMix });
                    S.standing = grid.standing || null;
                    if (!grid || !grid.longGrid || grid.buckets < 10) {
                        throw new Error('GRID_TOO_SHORT');
                    }
                    var px = currentPrice();
                    if (!(px > 0) && candles.length > 0) px = candles[candles.length - 1].close;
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
                    S.clusters = topClusters(S.grid, px, 1);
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
                    // Band likuidasi TERVERIFIKASI (sampel Hyperliquid, bukan
                    // model): wajik kecil di tepi kanan plot pada harga band.
                    // Maks 8 band terkuat; sengaja BUKAN garis harga supaya
                    // tidak menutupi candle dan tidak dikira garis wallet HL.
                    var vBands = Array.isArray(S.verifiedLiq)
                        ? S.verifiedLiq.slice().sort(function (a, b) { return b.notionalUsd - a.notionalUsd; }).slice(0, 8)
                        : [];
                    for (var vb = 0; vb < vBands.length; vb++) {
                        var v = vBands[vb];
                        var vy = null;
                        try { vy = cs.priceToCoordinate(v.price); } catch (e2) {}
                        if (vy == null || vy < 0 || vy > plotH) continue;
                        var vx = plotW - 10;
                        ctx.beginPath();
                        ctx.moveTo(vx, vy - 5);
                        ctx.lineTo(vx + 5, vy);
                        ctx.lineTo(vx, vy + 5);
                        ctx.lineTo(vx - 5, vy);
                        ctx.closePath();
                        ctx.fillStyle = v.side === 'long'
                            ? 'rgba(34,197,94,0.95)'
                            : 'rgba(239,68,68,0.95)';
                        ctx.fill();
                        ctx.lineWidth = 1;
                        ctx.strokeStyle = 'rgba(255,255,255,0.9)';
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
                pillEl.textContent = label + ' ' + formatUsdCompact(cl.value) + ' (estimasi)';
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
                if (S.status === 'ok' && S.grid) {
                    var maxCl = null;
                    if (Array.isArray(S.clusters)) {
                        for (var i = 0; i < S.clusters.length; i++) {
                            if (!maxCl || S.clusters[i].value > maxCl.value) maxCl = S.clusters[i];
                        }
                    }
                    var maxLabel = maxCl ? formatUsdCompact(maxCl.value) : '$0';
                    var depthTxt = '';
                    if (S.depthBand) {
                        depthTxt = ' <span class="liq-legend-sep">·</span> Order book ±2%: bid ' + formatUsdCompact(S.depthBand.bidUsd)
                            + ' / ask ' + formatUsdCompact(S.depthBand.askUsd);
                    }
                    var thrPct = Math.round((S.renderThreshold || 0.85) * 100);
                    var thrUsd = formatUsdCompact(S.renderThresholdUsd || 0);
                    // Model 1 = SATU-SATUNYA model yang ada: OI agregasi
                    // multi-venue + standing OI + dOI 24 jam, split long/
                    // short pakai rasio posisi top trader Binance, dipetakan
                    // ke harga likuidasi lewat LEVERAGE_MIX. Tidak ada
                    // Model 2/3 — jangan dipalsukan di UI (lihat laporan
                    // lane C untuk apa yang dibutuhkan Model 2/3).
                    // Ujung kiri bar = ambang gambar (>=85%), BUKAN 0%:
                    // sel di bawah ambang memang tidak digambar, jadi
                    // label 0% akan salah.
                    var modelTip = 'Model 1 (satu-satunya model): estimasi dari perubahan open interest publik — bukan data Coinglass. Intensitas = model, bukan dolar likuidasi pasti. Hanya klaster di atas ambang ' + thrPct + '% yang digambar. Split long/short: ' + (S.lsSource || '—') + '.';
                    // Leverage (lane 3): sumbernya dilabeli JUJUR di legend.
                    // Bila data sampel live, tooltip ikut menjelaskan skew-nya:
                    // mix HL dipakai untuk semua venue karena OI diagregasi
                    // dan porsi HL per venue tidak diketahui.
                    var lev = S.levData;
                    var levTxt = '';
                    if (lev && (lev.status === 'ok' || lev.status === 'thin')) {
                        var nW = lev.sample ? lev.sample.walletsWithPositions : 0;
                        var nP = lev.sample ? lev.sample.positionsTotal : 0;
                        var upd = lev.generatedAtMs ? formatClock(lev.generatedAtMs).slice(0, 5) : '—';
                        var meth = lev.method === 'leaderboard-stratified' ? 'leaderboard'
                            : (lev.method === 'recentTrades-discovery' ? 'recentTrades' : (lev.method || 'sampel'));
                        levTxt = ' · Leverage: data Hyperliquid (' + meth + ', n=' + nW + ' wallet / ' + nP + ' posisi, ' + upd + ')';
                        if (lev.status === 'thin') levTxt += ' — sampel tipis, klaster liqPx tidak dipakai';
                        if (lev.stopLoss && lev.stopLoss.stopLossOrders === 0) {
                            levTxt += ' · Stop-loss: 0 order di sampel (tidak digambar)';
                        }
                        var medTxt = (lev.sample && Number.isFinite(lev.sample.median)) ? ('median ' + lev.sample.median + 'x') : '';
                        var meanTxt = (lev.sample && Number.isFinite(lev.sample.mean)) ? ('mean ' + lev.sample.mean + 'x') : '';
                        modelTip += ' Leverage dari sampel Hyperliquid' +
                            ((medTxt || meanTxt) ? ' (' + [medTxt, meanTxt].filter(Boolean).join(', ') + ')' : '') +
                            '; dipakai untuk SEMUA venue karena OI diagregasi dan porsi HL per venue tidak diketahui — bila trader Binance/Bybit memakai leverage lebih tinggi/rendah, klaster bergeser. Wajik di tepi kanan = band likuidasi terverifikasi dari sampel (bukan model). Stop-loss: 0 order pemicu di sampel — lapisan SL tidak digambar.';
                    } else if (lev && lev.status === 'stale') {
                        levTxt = ' · Leverage: data Hyperliquid basi — pakai mix asumsi';
                    } else {
                        levTxt = ' · Leverage: mix asumsi (data Hyperliquid belum ada)';
                    }
                    // Source line: HANYA venue yang benar-benar
                    // berkontribusi di refresh terakhir (S.venues), bukan
                    // daftar venue yang dicoba.
                    var venueTxt = (S.venues && S.venues.length > 0)
                        ? S.venues.join(' · ')
                        : String(S.source || '').split('+').join(' · ');
                    var standingTxt = '';
                    if (S.standing && S.standing.notional > 0) {
                        var stDays = Math.max(1, Math.round(num(S.standing.histDays, 0) || 0));
                        standingTxt = ' · termasuk OI berdiri ' + stDays + ' hari';
                    }
                    leg.innerHTML = '<span class="liq-legend-title" title="' + escapeHtml(modelTip) + '">Peta Panas Likuidasi <span class="liq-legend-model">Model 1</span> · estimasi</span>'
                        + '<span class="liq-legend-grad" role="img" aria-label="Skala intensitas: ungu rendah ke kuning tinggi"><span class="liq-legend-min">≥ ' + thrPct + '% · ' + escapeHtml(thrUsd) + '</span><span class="liq-legend-bar"><i style="background:#4c1d95"></i><i style="background:#0d9488"></i><i style="background:#22d3ee"></i><i style="background:#facc15"></i><i style="background:#fde047"></i></span><span class="liq-legend-max">≤ 100% · ' + escapeHtml(maxLabel) + '</span></span>'
                        + '<span class="liq-legend-meta">Sumber OI: ' + escapeHtml(venueTxt) + standingTxt + ' · Diperbarui ' + formatClock(S.updatedAt) + depthTxt + escapeHtml(levTxt) + '</span>';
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
                            S.clusters = topClusters(S.grid, pxNow, 1);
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
                S.verifiedLiq = []; // band koin lama — diisi ulang refresh()
                S.levMix = null;
                S.levMixSource = 'builtin';
                S.events = [];
                S.depthBand = null;
                S.lsSource = null;
                S.venues = [];
                S.perVenueOi = null;
                S.standing = null;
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
                        source: S.source, updatedAt: S.updatedAt,
                        clusters: S.clusters, hlCount: S.hlLines.length,
                        // Garis likuidasi wallet HL (data asli, bukan
                        // estimasi) — label/side/liqPrice/notional saja.
                        hlLines: (S.hlLines || []).map(function (l) {
                            return { label: l.label, side: l.side, liqPrice: l.liqPrice, notional: l.notional };
                        }),
                        events: S.events.length,
                        sweptCount: S.sweptCount || 0,
                        renderThreshold: S.renderThreshold,
                        // Multi-venue OI (untuk legend — lane UI): hanya
                        // venue yang benar-benar berkontribusi.
                        venues: (S.venues || []).slice(),
                        lsSource: S.lsSource || null,
                        perVenueOi: S.perVenueOi || null,
                        standingOiUsd: (S.standing && S.standing.notional) || 0,
                        standing: S.standing || null,
                        // Leverage terukur (lane 3): status file data, sumber
                        // mix efektif, dan band liqPx terverifikasi (top 3).
                        levStatus: S.levStatus || 'missing',
                        levMixSource: S.levMixSource || 'builtin',
                        levMix: (S.levMix || []).map(function (m) { return { lev: m.lev, w: m.w }; }),
                        levSample: (S.levData && S.levData.sample) ? S.levData.sample : null,
                        levMethod: (S.levData && S.levData.method) || null,
                        levGeneratedAtMs: (S.levData && S.levData.generatedAtMs) || null,
                        verifiedLiq: (S.verifiedLiq || []).slice().sort(function (a, b) { return b.notionalUsd - a.notionalUsd; }).slice(0, 3)
                    };
                },
                // exposed for tests
                _intensityColor: intensityColor
            };
        })();
    }

    return {
        LEVERAGE_MIX: LEVERAGE_MIX,
        MAINTENANCE_MARGIN: MAINTENANCE_MARGIN,
        BUCKETS_24H: BUCKETS_24H,
        PRICE_LEVELS: PRICE_LEVELS,
        liquidationPrice: liquidationPrice,
        buildIntensityGrid: buildIntensityGrid,
        mergeOiSeries: mergeOiSeries,
        OI_VENUE_KEYS: OI_VENUES.map(function (v) { return v.key; }),
        // Fetch OI agregasi + candle 7 hari (dipakai smoke test Node dan
        // lane kalibrasi; di browser tersedia sebagai
        // LiquidationHeatmap.fetchOiHistory).
        fetchOiHistory: fetchOiHistory,
        fetchCandles7d: fetchCandles7d,
        fetchLsRatio: fetchLsRatio,
        sweepGrid: sweepGrid,
        aggregateLevels: aggregateLevels,
        topClusters: topClusters,
        clusterValueNear: clusterValueNear,
        // Leverage terukur Hyperliquid (lane 3) — inti murni, dipakai
        // backtest + tes Node (lihat scripts/test-leverage.mjs).
        leverageBucketsToMix: leverageBucketsToMix,
        parseHlLeverageData: parseHlLeverageData,
        hlMixForCoin: hlMixForCoin,
        hlLiqBands: hlLiqBands,
        HL_BUCKET_EDGES: HL_BUCKET_EDGES,
        HL_LEVERAGE_MAX_AGE_MS: HL_LEVERAGE_MAX_AGE_MS,
        HL_LEVERAGE_MIN_WALLETS: HL_LEVERAGE_MIN_WALLETS,
        HL_LEVERAGE_MIN_POSITIONS: HL_LEVERAGE_MIN_POSITIONS,
        HL_LEVERAGE_URL: HL_LEVERAGE_URL,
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
