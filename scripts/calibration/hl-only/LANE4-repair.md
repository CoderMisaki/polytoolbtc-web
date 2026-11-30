# LANE 4 — Perbaikan temuan verifikasi F-01..F-05 (heatmap HL-only)

**Tanggal:** 30 Nov 2026, ~15:45–16:30 UTC (22:45–23:30 WIB).
**Status:** SELESAI. **TANPA commit, TANPA push, TANPA edit MEMORY.md.**
**Repo:** `~/workspace/polytoolbtc-web` (HEAD saat kerja: `d0dc57e7`; hanya
file data auto-workflow yang bergerak selama lane ini).
**Laporan ke:** koordinator (bukan ke Izka langsung).
**Dasar:** `scripts/calibration/hl-only/LANE3-verification.md` §6–§7.

## Verdict satu baris

**Kelima temuan diperbaiki dan terverifikasi di browser lokal: overlay
hidup kembali setelah ganti pair/timeframe/reload (F-01), pill duduk di
garisnya di 390/768/1440 (F-02, diff ≤ 0,6 px), label skala satu basis
(F-03), klaster $0 tanpa garis (F-04), drop luar-jendela + bucket ±31%
diungkap di legend dan tidak lagi mematok skala (F-05). Test 26/26 +
67/67, impeccable detect bersih.**

---

## 1. Perbaikan per temuan

Semua perubahan kode di `src/engines/liquidationHeatmap.js` (+ tes di
`scripts/test-sweep.mjs`, `scripts/test-leverage.mjs`). **`src/main.js`
TIDAK disentuh** — sesuai arahan, perbaikan F-01 cukup di satu tempat
(`ensureDom`); perilaku reset `main.js:794` tidak diubah karena tidak
terbukti perlu. `src/charts/chartSetup.js` juga tidak disentuh.
`scripts/hyperliquid-sampler.mjs`, `.github/workflows/`, `data/`, dan
file laporan lane 1–3 tidak disentuh.

### F-01 [MAJOR] — Overlay mati total setiap ganti pair/timeframe

**Akar (sesuai Lane 3):** `main.js` `replaceChildren()` menghancurkan
canvas/toggle/pill/chips; `ensureDom()` hanya cek `if (!S.canvas)` —
referensi basi tetap truthy.

**Fix — `ensureDom()` (~1064–1130) + `draw()` (~1577):**
- Helper baru `domGone(node)` (~1064): `!node || !document.contains(node)`.
- Semua guard `ensureDom` memakai `domGone`: canvas (~1073, `S.ctx`
  diambil ulang dari canvas baru), toggle (~1081), pillShort/pillLong/
  chips (~1095: bila satu detached, ketiganya dibuat ulang sekaligus —
  ketiganya anak `#main-chart` yang sama, jadi satu reset menghancurkan
  ketiganya; node lama yang masih menempel dibuang dulu supaya tidak ada
  id ganda), legend (~1118, cek keterikatan — legend selamat dari
  `replaceChildren()` `#rsi-chart` karena ia sibling, bukan anak; cek
  ini untuk ketahanan terhadap reset layout lain).
- Bonus sekelas (masih di jalur yang sama, `attachChart()` ~1200):
  observer tombol "kembali ke live" (`#chart-jump-right`) ikut
  dihancurkan reset dan dibuat ulang — observer lama mengawasi node
  detached. Sekarang amati ulang bila node berganti (`S.jumpBtn`,
  field baru di state ~1015).
- Self-heal di `draw()` (~1582): bila canvas detached di antara dua
  frame (sebelum `attachChart` terpanggil lagi), `ensureDom()` dipanggil
  sebelum menggambar ke node detached yang tak terlihat.

**Alasan tidak ubah `main.js`:** reset chart adalah perilaku yang
benar untuk ganti pair/timeframe; yang salah hanya asumsi engine bahwa
node-nya abadi. Satu cek keterikatan di `ensureDom` memperbaiki semua
jalur reset (pair, timeframe, boot ulang) tanpa menyentuh arsitektur.

### F-02 [minor-medium] — Pembatas klaster ke rentang terlihat MATI

**Akar (sesuai Lane 3):** `priceScale().getVisibleRange()` tidak ada di
LWC 4.1.1 (hanya time scale yang punya).

**Fix — `visiblePriceRange()` (~1285–1360), ditulis ulang:**
- **(1) Eksak — `series.coordinateToPrice()`:** `coordinateToPrice(0)`
  dan `coordinateToPrice(plotH)` pada **series API** (`cs`), dengan
  `plotH = main.clientHeight − timeScale().height()` (rumus yang sama
  dengan `draw()`).
- **Koreksi penting selama perbaikan (bukan di Lane 3):** draf pertama
  lane ini memakai `priceScale().coordinateToPrice()` — probe CDP
  membuktikan itu `undefined` (dan grep bundle: satu-satunya
  `coordinateToPrice` adalah method series API — kelas `Se` di bundle,
  yang juga membawa `priceToCoordinate`/`barsInLogicalRange`). Yang
  punya `coordinateToPrice` adalah **series-nya sendiri**, bukan price
  scale-nya. Probe CDP lane 4: `typeof series.candle.coordinateToPrice
  === 'function'`, `typeof series.candle.priceScale().coordinateToPrice
  === 'undefined'`. Rentang terukur saat probe: `[57574,69; 61106,22]`
  di 1440 — cocok dengan estimasi dua titik dari `priceToCoordinate`.
- **(2) Fallback:** `timeScale().getVisibleRange()` + high/low candle
  (`S.sweepPath`, bila ada; kalau tidak `pickCandles()`) di jendela itu,
  padding ±2%.
- **(3) Fallback:** high/low semua candle yang diketahui, padding ±2%.
- **(4) Fallback terakhir:** ±5% dari harga saat ini (perilaku lama).

**Bukti jalan (bukan klaim):** di run CDP pertama (masih memakai draf
`priceScale().coordinateToPrice` → jatuh ke fallback), pill BTC 1440
melenceng 43,5 px / 93,7 px (short bahkan di luar plot, y = −80).
Setelah koreksi ke series API, run kedua: diff pill ≤ 0,6 px di semua
lebar (lihat §3). Nilai klaster ikut berubah dengan benar: BTC 1440
$3,08 jt/$1,66 jt (bukan $32,45 jt/$3,54 jt) — level $32,45 jt di
$57.577 memang di luar rentang terlihat saat itu (harga sudah ~$58,9 rb)
dan sekarang benar dikeluarkan.

### F-03 [minor] — Label skala legend dua basis

**Fix — `renderLegend()` (~1912–1930):** kedua label memakai **SATU
basis: `grid.maxIntensity`** (jangkar skala warna, sama dengan
`S.renderThresholdUsd`). Label kanan dulu memakai klaster maks dalam
rentang pill — basis berbeda, di ETH terbalik. Klaster maks tetap tampil
di pill, bukan di bar skala. Karena ambang gambar dihitung dari
`maxIntensity` yang sama (log-scale, thr ≤ 1), min ≤ max selalu
terjamin — bukan kebetulan per koin.

**Hasil live:** BTC `≥ 85% · $4.59M … ≤ 100% · $68.79M`; ETH
`≥ 85% · $1.98M … ≤ 100% · $25.56M` (dulu terbalik
`$1,28 jt → $133,8 rb`).

### F-04 [minor] — Klaster $0 tetap digambar garisnya

**Fix — `updateClusterLines()` (~1463):** satu baris —
`if (!(cl.value > 0)) return;` sebelum `createPriceLine`. `placePill()`
sudah menyembunyikan pill $0; sekarang garisnya ikut hilang.

**Verifikasi (HYPE, §3):** klaster long $0 → 0 garis; klaster short
$99.666,96 (run 1) / $27.049,56 (run 2) → 1 garis. Garis yang dibuat
persis sama dengan himpunan klaster `value > 0` (dicek lewat wrapper
`createPriceLine` di CDP). Legend HYPE: `≤ 100% · $19.46M`
(maxIntensity), bukan `$0`.

### F-05 [honesty] — Drop luar-jendela + bucket overflow ±31%

**Fix (a) — pengungkapan drop, `renderLegend()` (~1970–1995):**
- `N posisi ($X) di luar jendela ±35% (tidak masuk grid)` dari
  `grid.dropped` (snapshot) dan `N sel histori ($X) di luar jendela`
  (histori).
- **Bug pendukung yang ditemukan saat implementasi:** `sweepGrid()`
  TIDAK menyalin `dropped` — `refresh()` mengganti `S.grid` dengan
  hasil sweep, jadi legend tidak akan pernah bisa membaca angka drop.
  Diperbaiki di `sweepGrid()` (~622–660): `dropped` (salinan nilai) +
  `historyEntries` ikut disalin.

**Fix (b) — perlakuan bucket overflow ±31% terhadap skala warna.
PILIHAN: kecualikan dari `maxIntensity`/ambang + ungkapkan eksplisit
(kedua opsi tugas digabung — pengecualian saja tanpa pengungkapan akan
meninggalkan pertanyaan "ke mana $109 jt itu pergi"; pengungkapan saja
tanpa pengecualian membiarkan skala tetap dipatok catch-all).**
- `buildHlGrid()` (~391–520): sel yang menerima dolar band histori
  `|band| ≥ 31` ditandai di `overflowLong`/`overflowShort` (Uint8Array,
  indeks sama dengan grid). `maxIntensity` dihitung **hanya dari sel
  non-overflow** (post-pass setelah semua pengisian — satu sel bisa
  menerima dolar overflow DAN non-overflow sekaligus; sel campuran ikut
  dikecualikan, konservatif). Sel catch-all terbesar dilaporkan di
  `maxIntensityOverflow`. **Dolarnya TETAP di grid + totals** (uangnya
  nyata, di level tepi) dan selnya tetap digambar — bila nilainya di
  atas ambang, `intensityColor` menjepitnya ke warna puncak (sudah
  dijepit `f` ke 1 di fungsi itu). Fallback degenerate: bila semua sel
  bernilai adalah catch-all, `maxIntensity` memakai maks keseluruhan
  supaya heatmap tetap tergambar.
- `aggregateLevels()` (~534, mode `'max'` saja — jalur browser) dan
  `topClusters()`/`peakTime()` (~565–600): sel catch-all dilewati —
  klaster maks + jangkar horizontal pill tidak pernah menunjuk level
  catch-all. Mode `'sum'` (legacy/backtest) sengaja TIDAK diubah.
- `sweepGrid()` (~622–720): mask overflow disalin; `maxIntensity`
  pasca-sweep dihitung ulang dari sel non-overflow yang tersisa,
  `maxIntensityOverflow` terpisah (fallback degenerate sama).
- `renderLegend()`: `· bucket ±31% (catch-all) $X tidak mematok skala
  warna` bila `maxIntensityOverflow > 0`. `getState()` mengekspos
  `gridMaxIntensity` + `gridMaxIntensityOverflow` (~2170).

**Dampak terukur (file produksi 15:34:03Z):** `maxIntensity` BTC
$68,79 jt (dulu $109,75 jt overflow / $127,63 jt di file ini);
`maxIntensityOverflow` $127,63 jt; ambang gambar $4,59 jt (dulu
$6,83 jt di file Lane 3). Drop terungkap: BTC 161 posisi / $134,35 jt
(Lane 3: 187 / $145,8 jt di file 15:03Z — file berbeda, angka
berbeda, wajar); ETH 100 posisi / $94,72 jt; HYPE 183 / $93,11 jt.

---

## 2. Test + detector + syntax

| Cek | Hasil |
|---|---|
| `node --check src/engines/liquidationHeatmap.js` | OK |
| `node --check scripts/test-{sweep,leverage}.mjs` | OK |
| `node scripts/test-sweep.mjs` | **26/26 LOLOS** (22 lama + 4 baru §E) |
| `node scripts/test-leverage.mjs` | **67/67 LOLOS** (58 lama + 9 baru §5b) |
| `~/workspace/bin/impeccable detect --json src/engines/liquidationHeatmap.js` | **`[]` — bersih** |
| `impeccable context` | dijalankan sekali di awal sesi (target engine); `reference/craft-floor.md` dibaca sebelum edit UI. Perubahan ini perbaikan perilaku + copy legend pada UI yang sudah ada (mode Operate, tanpa redesign) — tidak ada perubahan layout/komponen. |

**Tes baru (alasan tertulis):**
- `test-leverage.mjs` §5b (~262): fixture band ±31% DI DALAM jendela
  (mark ±35%): sel catch-all tetap di grid (100 jt/50 jt), `maxIntensity`
  16 jt (bukan 100 jt), `maxIntensityOverflow` 100 jt, totals tetap
  hitung catch-all (117 jt/50 jt), mask menandai persis sel catch-all,
  klaster `'max'` long 16 jt + short 0, klaster `'sum'` tetap 100 jt
  (perbedaan didokumentasikan), sweep path kosong menyalin dropped +
  overflow + max, sapu sel nyata 16 jt → `maxIntensity` 1 jt (snapshot)
  sementara `maxIntensityOverflow` tetap 100 jt.
- `test-sweep.mjs` §E (~123): sweep mempertahankan dropped + overflow +
  max (path tanpa sapuan), dan sapu sel nyata → `maxIntensity` 1 jt,
  overflow tetap 100 jt, dropped tetap 1.
- F-01/F-02/F-04 tidak bisa diuji di Node (fungsi closure browser,
  tidak diekspor) — diverifikasi lewat CDP di §3, bukan diklaim dari tes.

---

## 3. Verifikasi browser (lokal, CDP/headless Chrome)

**Cara:** server lokal `python3 -m http.server 8321` (repo root) +
chrome-headless-shell 154.0.8037.57 + SOCKS NL 127.0.0.1:11083 untuk
feed Binance, skrip CDP `/tmp/lane4-cdp.mjs` (scratch, bukan deliverable;
memakai WebSocket bawaan Node 24). Data posisi: file produksi lokal
`generatedAt 2026-11-30T15:34:04Z` (1027 wallet / 4643 posisi).
Ganti pair/timeframe lewat **event `change` asli pada `<select>`
`#pair`/`#tf`** (jalur user yang sama, `main.js:2551-2552`), bukan
panggil `changeConfig` langsung. Posisi pill diukur terhadap
`series.candle.priceToCoordinate(cluster.price)` (y garis sebenarnya).

**Run 1 (gagal sebagian — justru berguna):** draf `visiblePriceRange`
masih memakai `priceScale().coordinateToPrice` (ternyata `undefined`)
→ jatuh ke fallback → pill BTC 1440 melenceng 43,5 px (long) /
93,7 px (short, y = −80, di luar plot); cek tf-1h gagal karena harness
menunggu state `ok` basi (pre-switch) sementara `#main-chart` masih
kosong pasca-reset; cek F-04 salah rumus (menuntut 0 garis padahal
klaster short HYPE $99,7 rb > 0 — garisnya benar ada). Ketiga
kegagalan ini diperbaiki sebelum run 2: series API (bukti probe §1),
harness menunggu `updatedAt` baru, dan F-04 membandingkan garis
dengan himpunan klaster `value > 0`.

**Run 2 — SEMUA CEK LOLOS (`LANE4-CDP: SEMUA CEK LOLOS`):**

| # | Langkah | Bukti |
|---|---|---|
| 1 | Boot BTC 1440, state `ok` | Overlay 6/6 node ada + `document.contains`; legend lengkap (drop + overflow); skala `$4.59M ≤ $68.79M`; pill long diff **0,50 px**, short **0,46 px** (jarak garis ke tepi plot 145 px / 219 px — pill di tengah plot, bukan di tepi) |
| 2 | BTC→ETH via select | State `ok` pair ETHUSDT; overlay 6/6 tetap ada (`mainChildren` berisi canvas, DIV chart, toggle, 2 pill, chips); legend `≥ 85% · $1.98M ≤ 100% · $25.56M` (tidak terbalik); pill long diff **0,55 px**, short **0,01 px** |
| 3 | Reload (pair tersimpan ETH) | State `ok` ETHUSDT; overlay 6/6 ada — reload dengan pair non-BTC tidak lagi mengulang F-01 |
| 4 | Timeframe 15m→1h (ETH) | State `ok` (refresh BARU, `updatedAt` segar); overlay 6/6 ada |
| 5 | Kembali BTC 15m | State `ok`; overlay 6/6 ada |
| 6 | HYPE + wrapper `createPriceLine` + `refresh()` | Klaster long $0 / short $27.049,56 → **tepat 1 garis** (short, hijau, $62,08); klaster $0 tanpa garis; legend `≤ 100% · $19.46M` (bukan `$0`) |
| 7 | BTC 768 | Pill long diff **0,13 px**, short **0,02 px** |
| 8 | BTC 390 | Pill long diff **0,50 px**, short **0,05 px**; legend 4 baris terbaca penuh |

**Screenshot (lokal, bukan live):**
- `repair-1440.png` — BTC: toggle + 2 pill di garisnya (garis
  putus-putus terlihat memanjang dari pill), legend lengkap.
- `repair-eth-1440.png` — ETH pasca-switch: overlay hidup, pill di
  garis, legend tidak terbalik.
- `repair-768.png`, `repair-390.png` — BTC: pill di garis, legend
  terbaca penuh, tanpa tabrakan pill/toggle.
- Catatan visual (bukan temuan lane ini): sel warna heatmap tetap
  praktis tak terlihat — cold start Lane 3 §2.1 (kolom grid hanya
  ~5 entri di tepi kanan chart); label pola chart "Res"/"BOS Bear"
  masih sedikit bertumpuk satu sama lain (label bawaan chart, bukan
  pill heatmap).

---

## 4. File berubah (working tree, TANPA commit/push)

| File | Perubahan |
|---|---|
| `src/engines/liquidationHeatmap.js` | +252/−40: F-01 `domGone`+`ensureDom`+`draw` self-heal+`jumpObs`; F-02 `visiblePriceRange`; F-03 `renderLegend` satu basis; F-04 filter `value > 0`; F-05 overflow tracking + `dropped` di `sweepGrid` + pengungkapan legend |
| `scripts/test-sweep.mjs` | +26 baris: §E (4 cek) |
| `scripts/test-leverage.mjs` | +61 baris: §5b (9 cek) |
| `scripts/calibration/hl-only/repair-1440.png` | baru (BTC 1440) |
| `scripts/calibration/hl-only/repair-eth-1440.png` | baru (ETH pasca-switch 1440) |
| `scripts/calibration/hl-only/repair-768.png` | baru (BTC 768) |
| `scripts/calibration/hl-only/repair-390.png` | baru (BTC 390) |
| `scripts/calibration/hl-only/LANE4-repair.md` | laporan ini |

Tidak disentuh: `src/main.js`, `src/charts/chartSetup.js`,
`scripts/hyperliquid-sampler.mjs`, `.github/workflows/`, `data/`,
`MEMORY.md`, file lane 1–3.

---

## 5. Yang belum terverifikasi / batasan yang diketahui

1. **Drift garis antar refresh:** klaster dipilih dari rentang terlihat
   SAAT refresh (tiap 15 dtk); harga live bergerak di antaranya, jadi
   garis di tepi plot bisa bergeser keluar dan pill dijepit ke tepi oleh
   `placePill` (perilaku clamp yang sudah ada — pill tidak hilang,
   hanya tidak bisa berpusat pada garis yang berjarak < setengah tinggi
   pill dari tepi). Bukan kegagalan F-02, tapi batasan refresh 15 dtk.
   Menghitung ulang klaster tiap perubahan rentang terlihat adalah
   pekerjaan lanjutan, di luar scope lane ini.
2. **Browser non-headless:** semua verifikasi di atas headless
   (chrome-headless-shell). Kesimpulan F-01/F-02 tidak bergantung
   padanya (fakta `replaceChildren` + API bundle + pengukuran
   koordinat), tapi konfirmasi visual di browser asli tetap layak.
3. **Render 144 entri histori di browser:** tetap belum teramati
   (histori saat ini ~5 entri) — sama seperti Lane 3 §10.3.
4. **Hit-rate backtest:** tetap n=0 sweep — bukan scope lane ini.
5. **Situs live** belum memuat perbaikan ini (belum commit/push —
   keputusan koordinator). Verifikasi di atas memakai kode lokal yang
   sama persis dengan working tree.
