# LANE 2 — Engine: grid heatmap dari posisi nyata Hyperliquid (HL-only)

**Tanggal:** 30 Nov 2026. **Status:** selesai di working tree, TANPA commit/push
(koordinator yang commit+push setelah review). **Repo:** `~/workspace/polytoolbtc-web`.

**Verdict satu baris:** grid multi-venue/model lama DIHAPUS TOTAL; grid baru dibangun
100% dari posisi nyata Hyperliquid (`data/hyperliquid-positions.json`); tes
sweep 22/22, tes leverage 58/58 (57 lama + 1 baru), impeccable detect bersih,
screenshot live-lokal 390/768/1440 terverifikasi.

---

## 1. Yang diubah / dihapus

### File yang diubah (3 file, hanya ini milik lane 2)

| File | Perubahan |
|---|---|
| `src/engines/liquidationHeatmap.js` | 2.529 → 1.946 baris (−583). Inti murni + browser glue + legend ditulis ulang ke HL-only (rincian di bawah). |
| `scripts/test-sweep.mjs` | Ditulis ulang di atas `buildHlGrid` (skenario A/B/C/D sama, angka baru). 22 checks. |
| `scripts/test-leverage.mjs` | Ditulis ulang total (nama file dipertahankan sesuai kontrak): dari tes mix leverage/dOI menjadi tes reader + grid posisi nyata. 58 checks (57 + 1 baru, lihat §6). |

### Fungsi yang DIHAPUS dari engine (tidak ada lagi referensinya)

- `buildIntensityGrid` (inferensi ΔOI), `LEVERAGE_MIX` (builtin 5/10/20/50/100x),
  `MAINTENANCE_MARGIN` + `liquidationPrice` (rumus leverage — tak ada lagi pemakai),
  `leverageBucketsToMix`, `parseHlLeverageData`, `hlMixForCoin`, `hlLiqBands`,
  `mergeOiSeries`.
- Fetch multi-venue: `fetchOiHistory` + 5 fetcher venue (`fetchOiVenueBinance`,
  `fetchOiVenueBybit`, `fetchOiVenueOkx`, `fetchOiVenueBitget`, `fetchOiVenueHtx`,
  registry `OI_VENUES`, `parseBinanceOiRows`), `fetchLsRatio` +
  `parseBinanceLsRows` (rasio top trader Binance), `fetchCandles7d` (histogram
  standing OI), `fetchDepthBand` + `sumBand` (order book ±2% Binance/Bybit —
  statistik legend saja, bukan grid; dihapus karena bukan data HL dan bukan
  kebutuhan grid — lihat §2).
- Standing OI (seed bucket 0 + `S.standing`), `S.venues` / `S.lsSource` /
  `S.perVenueOi` / `S.levData` / `S.levMix` / `S.levMixSource` / `S.levStatus` /
  `S.verifiedLiq` / `S.depthBand` / `S.source` (venue), dan field-field
  `getState()` yang sama.
- Kata "estimasi" dihapus dari semua copy UI grid (pill, toggle, legend).
  Satu-satunya "estimasi" yang tersisa adalah komentar `getState()` untuk garis
  wallet ("data asli, bukan estimasi") — itu penegasan, bukan label model.

### Fungsi yang DITAMBAH / DIUBAH (inti murni baru)

- `parseHlPositionsData(doc, nowMs)` — validasi + klasifikasi file posisi
  (kontrak lane 1, coverage §7). Status: `ok` / `thin` / `stale` / `invalid` /
  `missing` (hilang = fetch gagal → `missing`). Hanya entri valid yang disimpan:
  posisi butuh `liqPx > 0` dan `notionalUsd > 0`; entri histori butuh `t` +
  `markPx > 0` dan ≥ 1 band integer −31..31 bernotional > 0; histori diurutkan
  ascending, dipotong ke 144 terakhir. `sample` diteruskan lengkap termasuk
  `positionsWithLiqPx` / `positionsExcludedNoLiqPx` (bila ada di file).
- `hlCoinCovered(parsed, coin)` — `true` hanya bila status `ok` DAN koin itu
  punya ≥ 1 posisi valid.
- `buildHlGrid(opts)` — grid dari posisi nyata (pemetaan lengkap di §4).
- `topClusters(gridObj, currentPrice, count, range, mode)` — tambah 2 parameter
  opsional: `range` {minPrice, maxPrice} (hanya level terlihat) dan `mode`
  `'sum'` (default, perilaku lama) / `'max'` (kolom terkuat — dipakai browser,
  alasan di §5).
- `aggregateLevels(grid, levels, mode)` — dukung mode `'max'`.
- `sweepGrid` — tidak berubah logikanya; hanya menyalin `source`/`coin`/
  `snapshotOnly` (dulu `leverageMix`).
- `fetchHlPositions()` (ganti `fetchHlLeverage()`, cache 5 mnt, URL
  `data/hyperliquid-positions.json`), `posUnavailableReason(pos)`,
  `visiblePriceRange(px)`, `setUnavailable(reason)`.
- `refresh()` ditulis ulang: candle 15m (chart / `fetchKlines15m`) + file posisi
  saja; tanpa OI/LS/depth/standing. `tick()` memakai `topClusters(..., 'max')`
  dengan visible range. `renderLegend()` ditulis ulang (§3). `draw()` sama
  kecuali blok wajik dihapus. `placePill()` tanpa "(estimasi)".
- Export baru: `buildHlGrid`, `parseHlPositionsData`, `hlCoinCovered`,
  `HL_POSITIONS_URL`, `HL_POSITIONS_MAX_AGE_MS`, `HL_POSITIONS_MIN_WALLETS`,
  `HL_POSITIONS_MIN_POSITIONS`. Export yang dihapus: semua yang di § "DIHAPUS"
  di atas + `OI_VENUE_KEYS`, `fetchOiHistory`, `fetchCandles7d`, `fetchLsRatio`,
  `HL_LEVERAGE_*`, `HL_BUCKET_EDGES`.

### Yang DIPERTAHANKAN dengan sengaja

- **Garis likuidasi 19 wallet bandar** (`fetchHlLiquidations`,
  `refreshHl()` 60 dtk, chips + garis cyan) — BUKAN bagian sampel, itu wallet
  bernama yang dilacak. Jumlah 19 terverifikasi dari `src/data/bandarFallback.js`
  (`HYPE_WALLETS.length === 19`).
- **Event likuidasi nyata forceOrder Binance** (titik di chart, WS) — overlay
  event nyata, bukan input grid, bukan model. Dipertahankan karena datanya nyata
  dan legend tidak pernah mengklaimnya sebagai data HL. Bila koordinator mau
  HL murni total (hapus juga overlay Binance ini), itu satu baris keputusan —
  saya tidak menghapusnya sendiri karena brief tidak memintanya.
- **Fetch candle 15m** (`fetchKlines15m`, Binance → Bybit) — sumbu harga + jalur
  sweep, sesuai brief ("fetch harga/mark + candle untuk sumbu harga tetap").
- **`sweepGrid`, `topClusters`, `aggregateLevels`, `clusterValueNear`,
  `draw()` (minus wajik), `positionOverlays`/`placePill`/`slideRightOfObstacles`,
  `updateClusterLines`, `updateHlLines`, `connectForceOrder`, toggle, `STORE_KEY`** —
  tidak berubah kecuali yang disebut di atas.
- **`BUCKETS_24H` / `PRICE_LEVELS` (48) / `BUCKET_MS`** — konstanta netral, tetap.

### Perkakas lama yang kini usang (TIDAK diperbarui — di luar scope lane)

`scripts/liquidation-backtest.mjs`, `scripts/calibration/calibrate-mix.mjs`,
`scripts/calibration/derive-sampled-mix.mjs`, `scripts/engine-variant.mjs`
memanggil export yang sudah dihapus (`buildIntensityGrid`,
`leverageBucketsToMix`, `LEVERAGE_MIX`). Bila dijalankan sekarang akan error
`... is not a function`. Ini perkakas kalibrasi model lama; tidak ada yang
memakainya di runtime browser. Bila koordinator mau, hapuskan/arsipkan file-file
itu di commit pivot (saya tidak menghapusnya karena bukan file yang ditugaskan).

---

## 2. Keputusan wajik + alasan

**Keputusan: HAPUS total wajik/band liquidationPx di tepi kanan.**
(`S.verifiedLiq`, `hlLiqBands`, dan blok gambar wajik di `draw()` — maks 8 band
terkuat — semuanya dihapus.)

**Alasan (tertulis):**

1. **Redundan persis.** Wajik dulu adalah overlay terpisah karena grid-nya
   model dan band likuidasi nyata harus ditampilkan terpisah supaya tidak
   double-counting. Sekarang grid ISINYA posisi nyata yang sama — tiap band
   likuidasi sudah tergambar sebagai sel di grid, di level dan kolom yang benar,
   dengan $ yang sama. Wajik hanya akan menggandakan data yang sama di tempat
   yang sama.
2. **Risiko salah baca.** Wajik di tepi kanan bisa dibaca sebagai data kedua
   yang independen dari grid (mis. "ada $X di luar grid"), padahal sumbernya
   identik. Menghapusnya menghilangkan ambiguitas itu.
3. **Tidak ada informasi yang hilang.** Semua yang ditampilkan wajik (harga band
   + sisi + $) tetap ada di grid; klaster maks (pill) tetap menandai level
   terkuat. Yang hilang hanya bentuk gambarnya, bukan datanya.

Yang TIDAK dihapus dan jangan dikira wajik: garis cyan + chips "Aguila liq
$…" — itu garis likuidasi wallet bandar bernama (19 wallet, refresh 60 dtk),
bukan agregat sampel.

---

## 3. Legend + label jujur

Legend baru (status `ok`):

> **Peta Panas Likuidasi · Hyperliquid — posisi nyata**
> `≥ 85% · $X` [gradasi] `≤ 100% · $Y`
> `Hyperliquid — posisi nyata (sampel N wallet / M posisi, <metode>, diperbarui HH:MM:SS) · Angka = porsi Hyperliquid saja, bukan seluruh market BTC · Stop-loss: 0 order di sampel (tidak digambar) [· Histori < 2 entri — hanya snapshot saat ini] [· E dari M posisi tanpa liquidationPx (tidak masuk grid)]`

- "Hyperliquid — posisi nyata (sampel N wallet, diperbarui HH:MM:SS)" ✓ (brief
  minta persis frasa ini; jam tampil HH:MM:SS penuh via `formatClock`).
- "Angka = porsi Hyperliquid saja, bukan seluruh market BTC" ✓.
- Stop-loss dari file: bila `stopLossOrders === 0` → "Stop-loss: 0 order di
  sampel (tidak digambar)"; bila > 0 → "Stop-loss: N order di sampel (belum
  digambar)" (lapisan SL tetap belum dibuat — keputusan itu perlu ditinjau ulang
  bila N > 0, sesuai header).
- **Cakupan eksklusi (koreksi koordinator 30 Nov 2026):** bila file melaporkan
  `sample.positionsExcludedNoLiqPx > 0`, legend menambahkan
  "E dari M posisi tanpa liquidationPx (tidak masuk grid)". File produksi
  30 Nov 2026: **83 dari 199 posisi (41,7%)** tanpa liquidationPx dan
  dieksklusi dari array `positions` — grid hanya mencakup posisi YANG PUNYA
  liquidationPx. Parser meneruskan kedua field
  (`positionsWithLiqPx` / `positionsExcludedNoLiqPx`); bila field tidak ada di
  file, catatan tidak tampil (bukan angka 0 yang menyesatkan).
- Label "Model 1" dan kata "estimasi" dihapus dari legend, pill, dan toggle.
  Tooltip legend menjelaskan: tiap sel = $ posisi sampel yang terlikuidasi bila
  harga menyentuh level itu; sampel bukan sensus; kolom = histori 10 menit +
  snapshot saat ini di kanan.
- Pill: "Long maks $X" / "Short maks $X" — TANPA "(estimasi)".
- Status lain: `loading` → "Memuat…"; `error` → pesan error + "Chart tetap
  jalan"; **`unavailable` (baru)** → "Heatmap tidak tersedia: \<alasan\>. Chart
  tetap jalan."; `idle`/belum dimuat → "Heatmap belum dimuat."; heatmap mati →
  "Heatmap mati — nyalakan lewat tombol di kiri atas chart."

---

## 4. Pemetaan grid dari positions/history

### Level edges

- Jendela harga grid: **`[mark × 0,65 , mark × 1,35]`** (mark = harga live saat
  refresh; fallback mark file `markPrices[coin]`), **48 level linier merata**.
  `levelHeight = (hi − lo) / 48`; `levelPrices[l] = lo + (l + 0,5) × levelHeight`
  (tengah level — konvensi sama seperti grid lama).
- Kenapa ±35%, bukan rentang candle 24 jam (±2% seperti dulu): harga likuidasi
  nyata jauh dari harga saat ini (long 10x terlikuidasi ~−10%, long 40x ~−2,5%).
  Dengan jendela candle lama, sebagian besar posisi nyata akan jatuh di luar
  grid. ±35% mencakup semua band histori (±31%) + margin. Untuk BTC ~$59.300,
  jendela ≈ $38.500–$80.100, tinggi level ≈ $866.
- Pemetaan harga → level: `level = floor((harga − lo) / levelHeight)`; di luar
  `[lo, hi)` → **digugurkan dan dihitung di `grid.dropped`** (bukan disembunyikan):
  `dropped.positions` / `dropped.positionsUsd` (snapshot),
  `dropped.historyCells` / `dropped.historyUsd` (histori),
  `dropped.historyEntries` (entri histori tanpa mark valid).
  `grid.totals` HANYA menghitung $ yang masuk grid (in-range).
  Contoh file produksi 30 Nov 2026 (BTC, mark $59.345,5): 27 posisi valid,
  10 posisi di luar jendela ($3.391.273 — mayoritas liqPx ekstrem posisi 1x /
  cross margin besar) → totals long $26.100.034 / short $7.991.710.

### Kolom snapshot (paling kanan)

- Tiap posisi nyata `{liqPx, notionalUsd}` → level yang memuat `liqPx`-nya;
  `$` sel += `notionalUsd`. Long/short dari side posisi. Posisi `liqPx ≤ 0`
  atau `notionalUsd ≤ 0` dilewati (sudah difilter di parser; `buildHlGrid`
  memvalidasi ulang).
- Waktu kolom snapshot = `generatedAt` file (detik). Bila ≤ waktu entri histori
  terakhir, digeser ke entri terakhir + 1 dtk supaya `times` tetap ascending
  (syarat `sweepGrid`).
- **Bila history < 2 entri (yang valid): kolom snapshot saja**
  (`snapshotOnly = true`, `buckets = 1`) + label legend
  "Histori < 2 entri — hanya snapshot saat ini".

### Kolom histori (satu kolom per entri)

- Entri `E = {t, markPx, long: {band: notionalUsd}, short: {...}}`.
- Harga band: **`E.markPx × (1 + band/100)`** — persis sesuai brief (band =
  integer `floor(distPct)`, bukan tengah band).
- Band `"−31"` / `"31"` = overflow (±31%): harga band = mark × 0,69 / × 1,31.
- Band di sisi "salah" tetap masuk (mis. short dengan band negatif — posisi
  cross margin yang likuidasinya di sisi berlawanan mark): tidak ada asumsi
  tanda; yang menentukan hanya harga band vs level.
- Beberapa band boleh jatuh di level yang sama → dijumlah di sel itu.
- Siklus hilang = entri absen (tidak diinterpolasi — parser hanya memakai
  entri yang ada, diurutkan ascending, dipotong 144 terakhir).

### Bentuk grid (kompatibel dengan kode render lama)

`{times[], levelPrices[], longGrid, shortGrid (Float64Array flat
[bucket × levels + level]), maxIntensity, totals:{longUsd, shortUsd}, lo, hi,
levelHeight, buckets, coin, source:'hyperliquid-positions', snapshotOnly,
historyEntries, dropped:{...}}` — bentuk yang sama seperti `buildIntensityGrid`
lama, sehingga `sweepGrid` / `topClusters` / `aggregateLevels` / `draw()` jalan
tanpa perubahan bentuk.

---

## 5. Dua keputusan agregasi klaster (dengan alasan)

### (a) Klaster dibatasi ke rentang harga terlihat (`range`)

`topClusters(grid, px, 1, visiblePriceRange(px))` — `visiblePriceRange()` membaca
`series.priceScale().getVisibleRange()` (LWC 4.1.1, vendored; dibungkus
try/catch), fallback ±5% dari harga. Alasan: jendela grid ±35% jauh lebih lebar
dari rentang harga yang terlihat di chart; tanpa batasan, klaster maks bisa
berada di level yang tidak terlihat (mis. short $375 jt @ $78.317 pada file
sementara) dan pill-nya akan terjepit di tepi plot, lepas dari garisnya. Dengan
batasan ini pill selalu duduk di garis yang terlihat. Tanpa `range` (pemakaian
tes), perilaku lama dipertahankan (semua level lolos).

### (b) Klaster memakai nilai kolom TERKUAT, bukan jumlah semua kolom (`mode:'max'`)

**Temuan saat screenshot pertama:** pill menampilkan "Long maks $814.42M"
sementara sel terkuat di grid hanya $81,46M. Penyebab: `topClusters` lama
menjumlahkan nilai satu level di SEMUA kolom. Itu benar untuk grid lama (arus
dOI — tiap bucket aliran posisi baru yang berbeda), tapi SALAH untuk grid baru:
kolom histori adalah **stok** posisi yang sama yang bertahan antar entri — satu
posisi yang terbuka 2 jam muncul di ~12 entri histori dan terhitung 12 kali
(penjumlahan menggelembungkan klaster ~10x di atas $ at risk sebenarnya).

**Keputusan:** browser (`refresh()` + `tick()`) memanggil
`topClusters(..., 'max')` — nilai klaster = nilai kolom terkuat per level.
`peakTime` (jangkar horizontal pill) tetap = kolom tempat nilai itu terjadi.
Mode `'sum'` tetap default untuk kompatibilitas (tes lama tidak berubah — di
grid tes tiap level hanya terisi di satu kolom sehingga sum == max).
Setelah perbaikan, pill di screenshot menjadi "Long maks $81.46M" (= sel maks,
terverifikasi) dan legend "≤ 100% · $81.46M". Bila koordinator mau definisi lain
(mis. hanya kolom snapshot), itu satu parameter — alasannya tercatat di sini.

---

## 6. Hasil test

| Tes | Hasil |
|---|---|
| `node scripts/test-sweep.mjs` | **22/22 LOLOS** (ditulis ulang di atas `buildHlGrid`: histori H1 band long −2% → $58.800/$16 jt, H2 band short +2% → $59.670/$4 jt; kasus A/B/C/D sama seperti tes lama) |
| `node scripts/test-leverage.mjs` | **58/58 LOLOS** (57 checks dari kontrak + **1 check baru**: klaster `'sum'` = 17 jt vs `'max'` = 16 jt, tanpa hitung ganda — lihat §5b) |
| `~/workspace/bin/impeccable detect --json` atas 3 file diubah | **`[]` — bersih** (dijalankan 2x: sebelum dan sesudah edit max-mode; tanpa temuan) |
| `node --check src/engines/liquidationHeatmap.js` | OK |

Rincian test-leverage (58 checks): §1 parser dari dokumen turunan fixture
(8: ok, sample 179/2171, method, stopLoss 0, coins BTC/ETH/SOL, hitungan posisi
valid BTC 22 + total 316 vs filter independen, **history flat list → histori
BTC + field eksklusi diteruskan**); §2 status (11: stale 31 mnt, ok 29:55,
thin 50 wallet / 400 posisi, thin tetap ter-parse, invalid: null / tanpa
positions / tanpa generatedAt / tanpa sample / positions {} / liqPx 0 semua);
§3 `hlCoinCovered` (5); §4 grid snapshot (13: buckets 1, snapshotOnly, totals
long 15 jt / short 10 jt, maxIntensity 15 jt, sel, dropped 1 posisi $7 jt,
top long/short, clusterValueNear); §5 grid histori (13: buckets 4, band → level
termasuk overflow ±31% di luar jendela, short sisi "salah", snapshot kolom
paling kanan, totals, history < 2 → snapshot saja, **+ check max-mode**);
§6 end-to-end fixture BTC (4: totals = jumlah independen, dropped = hitungan
independen 14); §7 file live (4 — lihat §7).

**Yang dihapus dari tes lama (dengan alasan):** seluruh §1–§5 test-leverage lama
(`leverageBucketsToMix`, `parseHlLeverageData`, `hlMixForCoin`, `hlLiqBands`,
`buildIntensityGrid({leverageMix})`) dan skenario dOI test-sweep lama — perilaku
yang diujinya sudah tidak ada di engine (model dihapus total, bukan diubah).
Tidak ada check yang dipertahankan untuk perilaku yang dihapus; yang
dipertahankan adalah *struktur* pengujian (sweep A/B/C/D, status coverage,
validasi silang independen) dengan konten baru.

---

## 7. File data yang dipakai tiap pengujian

| Pengujian | File data |
|---|---|
| `test-sweep.mjs` (22) | Sintetis murni di dalam file tes (tidak pakai file data). |
| `test-leverage.mjs` §1–§6 (54) | `scripts/hyperliquid-leverage-fixture.json` — `_positionsSample` (500 posisi mentah nyata; 316 valid ber-liqPx, 184 tanpa liqPx) diadaptasi ke dokumen kontrak positions via adapter di dalam file tes. |
| `test-leverage.mjs` §7 LIVE (4) | **`data/hyperliquid-positions.json` — file produksi nyata Lane 1 di tree** (bukan fixture). §7 tidak mengasumsi status 'ok': status yang diharapkan dihitung dari angka file itu sendiri (thin/stale/ok/invalid). Saat tes terakhir dijalankan, file ini **thin** (71 wallet / 199 posisi) → LIVE lolos sebagai 'thin' + `hlCoinCovered == false`. Saat file sementara ok-status terpasang (untuk screenshot, §8), §7 yang sama lolos sebagai 'ok'. |
| Verifikasi manual file nyata (node) | File produksi 30 Nov 2026 14:44:40 UTC: status `thin` ("sampel tipis (71 wallet / 199 posisi)"), `historyShape: 'flat-btc'`, histori BTC 2 entri (t 1796049736/1796049880), BTC 27 posisi valid (**long 19, short 8** — cocok dengan angka koordinator), notional BTC $12.494.339, grid BTC 3 bucket, totals long $26.100.034 / short $7.991.710, max $5.707.457, dropped 10 posisi $3.391.273. |
| Screenshot (§8) | File SEMENTARA turunan fixture (status ok) — lihat §8. File ini sudah dihapus dan file Lane 1 dipulihkan byte-identik (md5 `188ff3a73c278946175308e0595012b7`). |

### Deviasi kontrak yang ditemukan di file nyata (sudah ditangani)

1. **`history` flat list, bukan `history[coin]`** (koreksi koordinator 30 Nov
   2026 21:47 WIB — sudah saya tangani sebelum koreksi itu masuk, lalu
   dikonfirmasi). File produksi menulis `history = [{t, markPx, long, short},
   ...]` (2 entri, BTC-only, tanpa field koin). Parser menerima **kedua bentuk**:
   dict per koin (kontrak) dan flat list (= histori BTC). Pembuktian bahwa flat
   list itu BTC: markPx ~59rb dan band-nya cocok persis dengan notional posisi
   BTC (mis. band "−12" $418.729,17 = posisi BTC liqPx 52.338,3). Hasil parse
   mencatat `historyShape: 'flat-btc' | 'per-coin' | 'none'`. Bila Lane 1 kelak
   menulis histori multi-koin, bentuk dict-lah yang benar — flat list hanya bisa
   mewakili satu koin. Tes: check flat-history di §1.
2. **83 dari 199 posisi (41,7%) tanpa `liquidationPx`** dan dieksklusi dari array
   `positions` (`sample.positionsExcludedNoLiqPx = 83`,
   `positionsWithLiqPx = 116`). Grid hanya mencakup posisi ber-liqPx; legend
   menampilkan angkanya bila file melaporkannya (§3). Catatan: array `positions`
   di file hanya berisi 81 posisi (top 12 koin) — 116 ber-liqPx di seluruh
   sampel vs 81 yang ditulis (top-12) adalah pilihan Lane 1, bukan filter
   engine.
3. **File produksi saat ini THIN** (71 wallet berposisi < 100, 199 posisi
   < 500). Engine berperilaku benar: status `thin` → tidak ada grid, state
   jujur. Verifikasi akhir terhadap file produksi cap-5000 menjadi tugas
   koordinator (§9).

---

## 8. Screenshot live-lokal (390 / 768 / 1440)

**Cara:** server lokal `python3 -m http.server` di repo + Chrome headless-shell
(Puppeteer) via SOCKS NL `127.0.0.1:11083` (Binance/Bybit 451 dari VM tanpa
SOCKS; via SOCKS keduanya 200). File posisi SEMENTARA turunan fixture
(status ok, 179 wallet / 500 posisi, histori BTC 12 entri sintetis dari posisi
BTC nyata — lihat catatan di bawah) dipasang selama screenshot, lalu dihapus
dan file Lane 1 dipulihkan byte-identik.

| Lebar | File | Hasil |
|---|---|---|
| 1440×900 | `shot-1440.png` | Legend lengkap terbaca (3 baris); pill Long maks $81.46M duduk di garis hijaunya (~58.535); pill Short maks $216 di tepi atas; garis + chip "Aguila liq" terlihat; tanpa tabrakan pill/toggle/chip. |
| 768×1024 | `shot-768.png` | Layout menumpuk vertikal; kedua pill di garisnya (Short di garis merah ~61.078, Long di garis hijau ~58.499); legend 2 baris, semua teks terbaca; tanpa tabrakan. |
| 390×844 | `shot-390.png` | Legend 4 baris terbaca penuh (termasuk "184 dari 500 posisi tanpa liquidationPx"); kedua pill di garisnya; tanpa tabrakan pill/toggle. |

**Catatan jujur soal screenshot:** histori pada file sementara adalah SINTETIS
(posisi snapshot yang sama dipakai ulang di 12 entri dengan markPx hanyut
59.800 → 59.200) — karena file produksi nyata hanya punya 2 entri histori dan
berstatus thin (tidak me-render grid). Angka $ di screenshot ($81.46M dkk.)
berasal dari posisi fixture NYATA, tapi pengulangan antar kolomnya sintetis.
Mekanisme yang diverifikasi screenshot: legend, pill menempel garis, tidak ada
tabrakan, sel heatmap tergambar — bukan besaran $ produksi. Besaran $ produksi
yang sebenarnya (file thin) sudah diverifikasi via node di §7, bukan via
screenshot.

---

## 9. Perilaku saat file basi / tipis / hilang & koin tak ter-cover

Semua jalur ini menghasilkan **status `unavailable` + legend jujur, TANPA grid,
TANPA fallback ke model lama** (model lama sudah tidak ada — tidak ada yang bisa
di-fallback-kan):

| Kondisi | Deteksi | Tampilan |
|---|---|---|
| File hilang / fetch gagal (404/network) | `parseHlPositionsData` tidak terpanggil; `fetchHlPositions` → status `missing` | "Heatmap tidak tersedia: file data posisi tidak ada. Chart tetap jalan." |
| File basi (> 30 mnt, `maxAgeSecs` dari `coverage` file) | `ageMs > maxAgeSecs` → `stale` | "Heatmap tidak tersedia: data posisi Hyperliquid basi (X mnt > 30 mnt). …" |
| Sampel tipis (`walletsWithPositions < 100` atau `positionsTotal < 500`) | → `thin` | "Heatmap tidak tersedia: sampel posisi Hyperliquid tipis (71 wallet / 199 posisi). …" |
| File rusak (tanpa posisi valid / tanpa `generatedAt` / tanpa `sample`) | → `invalid` | "Heatmap tidak tersedia: file data posisi rusak (…). …" |
| Koin chart tak ter-cover file | `hlCoinCovered() === false` (status file `ok` tapi koin tidak ada / 0 posisi valid) | "Heatmap tidak tersedia: Data posisi nyata tidak tersedia untuk \<COIN\> (tidak ter-cover file sampel). …" |
| History < 2 entri (file ok, koin ter-cover) | `snapshotOnly = true` | Grid kolom snapshot saja + catatan legend "Histori < 2 entri — hanya snapshot saat ini". |

Dalam semua kasus di atas: `S.grid = null`, `S.clusters = []`, price lines
klaster dibersihkan; chart (candle + garis bandar + forceOrder) tetap jalan.
Saat refresh berikutnya file kembali sehat, grid dibangun lagi seperti biasa
(tidak ada state lengket — `setUnavailable` tidak menyentuh cache file;
`fetchHlPositions` tetap refresh tiap 5 mnt).

---

## 10. Yang belum terverifikasi / diserahkan ke koordinator

1. **File produksi penuh (cap-5000, Lane 1).** Semua verifikasi browser memakai
   file sementara turunan fixture; file nyata di tree saat ini thin (71 wallet)
   dan hanya punya 2 entri histori. Setelah file cap-5000 terbit: jalankan ulang
   `test-leverage.mjs` (§7 LIVE harus lolos sebagai 'ok'), periksa legend +
   screenshot ulang, dan periksa apakah 144 entri histori + 1.500 wallet
   mengubah performa render (grid 145 kolom × 48 level — draw loop O(kolom ×
   level) per frame; di file sementara 13 kolom tidak ada masalah).
2. **Koin non-BTC di browser.** Parser + `hlCoinCovered` + grid teruji untuk
   BTC (fixture + live). ETH/SOL/koin lain ter-cover di unit test hanya lewat
   `fresh.coins` (parser). Belum ada screenshot / uji browser untuk pair
   ETHUSDT dst. — butuh file produksi dengan histori per koin (saat ini histori
   hanya BTC, flat list).
3. **Keputusan overlay forceOrder Binance** (§1, "dipertahankan") — bila pivot
   mau HL murni total, hapus WS forceOrder + titik event-nya.
4. **Definisi klaster 'max' vs 'sum' vs snapshot-only** (§5b) — 'max' adalah
   penilaian saya dengan alasan tertulis; koordinator bisa memilih lain dengan
   satu parameter.
5. **Perkakas kalibrasi lama** (§1) — putuskan hapus/arsipkan di commit pivot.
6. **Tidak ada commit/push dari lane ini.** Working tree berisi juga perubahan
   Lane 1 (sampler + workflow + `data/hyperliquid-positions.json` +
   `scripts/hyperliquid-positions-schema.md` + `LANE1-sampler.md`) — saya TIDAK
   menyentuhnya; koordinator yang me-review dan commit semuanya.

---

## 11. Daftar file (working tree, tanpa commit)

- `src/engines/liquidationHeatmap.js` (diubah)
- `scripts/test-sweep.mjs` (ditulis ulang)
- `scripts/test-leverage.mjs` (ditulis ulang)
- `scripts/calibration/hl-only/LANE2-engine.md` (laporan ini)
- `scripts/calibration/hl-only/shot-1440.png`, `shot-768.png`, `shot-390.png`
  (screenshot live-lokal)
- TIDAK disentuh (milik Lane 1 / koordinator): `scripts/hyperliquid-sampler.mjs`,
  `.github/workflows/hyperliquid-leverage.yml`,
  `data/hyperliquid-positions.json` (dipulihkan byte-identik setelah screenshot),
  `scripts/hyperliquid-positions-schema.md`, `LANE1-sampler.md`. TIDAK diubah:
  `MEMORY.md`.
