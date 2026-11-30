# LANE 3 — Verifikasi independen pivot heatmap HL-only (situs LIVE)

**Tanggal:** 30 Nov 2026, ~15:13–15:45 UTC (22:13–22:45 WIB).
**Status:** SELESAI. **TANPA commit, TANPA push, TANPA edit source/MEMORY.md.**
**Repo:** `~/workspace/polytoolbtc-web`. Live: https://codermisaki.github.io/polytoolbtc-web/
**Laporan ke:** koordinator (bukan ke Izka langsung).

## Verdict satu baris

**Data + matematika grid TERVERIFIKASI BENAR (replikasi eksak sampai ke sen),
tapi DUA cacat user-facing ditemukan: (F-01) overlay heatmap MATI TOTAL
setiap ganti pair/timeframe — janji non-BTC tidak jalan di browser;
(F-02) pembatas klaster ke rentang terlihat MATI (API-nya tidak ada di
LWC 4.1.1) sehingga pill di 1440 terjepit di tepi plot. Legend juga
punya inkonsistensi skala (F-03, di ETH terbalik: min > maks).**

---

## 1. Situs live — angka persis saat cek

| Cek (UTC) | HEAD remote | File live | Umur file |
|---|---|---|---|
| 15:13:43 | `bb012d5f` (pull: already up to date) | — | — |
| 15:13:55 | engine live **200**, 102.343 byte; positions live **200**, 110.484 byte | `generatedAt 2026-11-30T15:03:03.121Z` | **~11 mnt** (< 30 mnt ✓) |
| 15:17:58 | — | `generatedAt 2026-11-30T15:15:04.824Z` (file BARU mendarat di tengah verifikasi) | **~3 mnt** ✓ |
| 15:33:11 | `d913c7ae` (pull terakhir saat laporan ditulis) | lokal `generatedAt 2026-11-30T15:22:36.922Z` | — |

Pivot commit: `082a6dbd` (engine terakhir menyentuhnya; tidak ada perubahan
engine sesudahnya — `git log -- src/engines/liquidationHeatmap.js` = 082a6dbd).
HEAD bergerak hanya oleh commit auto workflow (snapshot bandar + leverage).

### File produksi 15:03:03Z (yang dipakai screenshot 1440)

- `sampledWallets` 5.001, `walletsOk` 5.001, `walletsWithPositions` **1.057** (≥ 100 ✓),
  `positionsTotal` **4.644** (≥ 500 ✓), `positionsWithLiqPx` 2.962,
  `positionsExcludedNoLiqPx` **1.682 (36,2%)**, `totalNotionalUsd` **$987,2 jt**,
  `elapsedSecs` 368,4.
- 12 koin: BTC, ETH, HYPE, ZEC, SOL, STRK, NEAR, LINK, LIT, XMR, ZRO, XPL.
  BTC long **227** / short **160** posisi (cocok dengan klaim koordinator).
- `history` **3 entri**; `stopLoss`: 0 trigger / 0 SL / 0 TP / 0 other,
  `walletsProbed` 179, `ordersScanned` 985.
- `coverage`: minWallets 100, minPositions 500, maxAgeSecs 1800, `stale: false`.

### File produksi 15:15:04Z (yang dipakai screenshot 768/390)

1.043 wallet / 4.360 posisi / 1.488 eksklusi / $941,4 jt notional / history 4.

### File produksi 15:22:36Z (yang dipakai sesi CDP/ETH)

1.052 wallet / 4.242 posisi / 1.563 eksklusi / history 5, ukuran **119.563 byte**
(mendekati ekstrapolasi Lane 1 ~128 KB — sehat).
**Churn top-12 terkonfirmasi** (prediksi Lane 1 §7.5): STRK/LINK/XMR keluar,
VVV/PUMP/XRP/AAVE masuk. Bukan bug — aturan top-12 bekerja.

### Engine live

- `diff` engine live vs lokal: **IDENTIK** (byte-identik).
- Marker HL-only: 10 kemunculan `Hyperliquid-only` / `hyperliquid-positions`;
  `buildIntensityGrid` / `LEVERAGE_MIX` / `fetchOiHistory` hanya muncul di
  **3 baris komentar** (57, 62, 366 — dokumentasi penghapusan). Bukan kode hidup.
- **Koreksi hitungan Lane 2:** engine di commit 082a6dbd = **2.005 baris**,
  bukan 1.946 seperti ditulis LANE2-engine.md (selisih 59 baris; `git show
  082a6dbd:... | wc -l` = 2005). Discrepansi dokumentasi saja, bukan kode.

---

## 2. Screenshot situs LIVE (bukan lokal)

**Cara:** Chrome headless-shell (Puppeteer cache) + SOCKS NL 127.0.0.1:11083,
`--virtual-time-budget=45000`, tanpa login, pair default BTCUSDT.
File: `live-1440.png`, `live-768.png`, `live-390.png` (+ bonus
`live-eth-1440.png` via CDP, lihat §6).
**Kendala:** tunnel SOCKS sempat mati di tengah jalan (listener 11083 hilang,
diperbaiki `ibx-tunnel start`, egress 185.177.124.101); satu sesi CDP pertama
gagal total karena feed Binance error ("Memuat chart…", FEED: BINANCE ERROR)
— sesi CDP kedua berhasil. Screenshot `--screenshot` tidak kena masalah ini.

| Lebar | Hasil |
|---|---|
| 1440×900 | Heatmap me-render (state `ok`, BUKAN "tidak tersedia"). Legend lengkap terbaca: "Peta Panas Likuidasi · Hyperliquid — posisi nyata", "≥ 85% · $6.83M … ≤ 100% · $32.45M", "Hyperliquid — posisi nyata (sampel 1057 wallet / 4644 posisi, leaderboard, diperbarui 15:03:03) · Angka = porsi Hyperliquid saja, bukan seluruh market BTC · Stop-loss: 0 order di sampel (tidak digambar) · 1682 dari 4644 posisi tanpa liquidationPx (tidak masuk grid)". **Kedua pill TIDAK di garisnya** — "Short maks $2.94M" terjepit di tepi atas plot, "Long maks $32.45M" terjepit di tepi bawah (menimpa area volume); TIDAK ADA garis putus-putus yang terlihat memanjang dari keduanya. Tanpa tabrakan pill/toggle/chip. **Tidak ada sel warna heatmap yang terlihat** (lihat §2.1). |
| 768×1024 | Legend lengkap (sampel 1043 / 4360, diperbarui 15:15:04, eksklusi 1488). Kedua pill **di garisnya**: Short $3.03M di garis merah ~60.979, Long $32.45M di garis hijau ~57.547. Tanpa tabrakan. Tetap tidak ada sel warna yang terlihat. |
| 390×844 | Legend 4 baris terbaca penuh (sampel 1043 / 4360, 15:15:04, eksklusi 1488). Kedua pill di garisnya (Short $3.03M, Long $32.45M). Label pola chart "Res"/"BOS Bear" sedikit bertumpuk satu sama lain di dekat atas (label pola chart bawaan, BUKAN pill heatmap). Tanpa tabrakan pill/toggle. Tetap tidak ada sel warna yang terlihat. |

### 2.1 Kenapa tidak ada sel warna yang terlihat (dianalisis, bukan diasumsikan)

Analisis piksel plot di ketiga screenshot: praktis **nol piksel palet heatmap**
(kuning/cyan/ungu ramp `intensityColor`) — yang ada hanya ikon toggle +
label chart. Replikasi grid via engine di Node menjelaskan kenapa:

- Kolom grid hanya **4–5 buah** (3–4 entri histori + snapshot) merentang
  **21–33 menit**, di tepi paling kanan chart yang menampilkan ~27 jam
  candle — kolom menempati **~2% lebar chart**, masing-masing ~5 px.
- Di rentang harga terlihat 1440 (~58.100–60.400) hanya **1 sel** di atas
  ambang gambar (snapshot col, level $58.441, $7,61 jt) — satu sliver 5 px
  di tepi kanan. Di 768, 2 sel terlihat secara teori ($32,45 jt @ $57.547
  dan $7,55 jt @ $58.405), tetap sliver 5 px di tepi kanan.
- Ini **cold start yang akan sembuh sendiri** saat histori tumbuh ke 144
  entri (24 jam) — tapi **saat ini, di situs live, "peta panas"-nya
  praktis tidak terlihat**; yang terlihat user hanyalah pill + legend +
  garis klaster. Lane 2 mengklaim "sel heatmap tergambar" dari screenshot
  lokal — faktanya screenshot lokal mereka (`shot-1440.png`) juga tidak
  menunjukkan sel warna apa pun di plot (saya cek ulang file itu).
  Klaim tersebut tidak bertahan.

---

## 3. Replikasi independen grid + pill (adversarial spot-check) — LOLOS

Saya replikasi grid **dari file mentah** dengan dua jalur independen:

1. **Python dari nol** (pemetaan level sendiri, tanpa kode engine).
2. **Node memakai `buildHlGrid`/`topClusters`/`sweepGrid` engine** +
   klines Binance 15m asli (untuk sweep path).

Hasil (mark = harga live saat screenshot, sweep diterapkan):

| File | Pill live (screenshot) | Replikasi Node (±5%, max-mode) | Replikasi Python |
|---|---|---|---|
| 15:03:03Z | Long **$32.45M** @ ~57.582, Short **$2.94M** @ ~61.016; legend ambang **$6.83M** | Long $32.45M @ 57582, Short $2.94M @ 61016; thr $6.83M (maxIntensity $109.75M) | sama, setelah koreksi mark |
| 15:15:04Z | Long **$32.45M** @ ~57.547, Short **$3.03M** @ ~60.979; legend ambang **$7.76M** | Long $32.45M @ 57547, Short $3.03M @ 60979; thr $7.76M (maxIntensity $127.63M) | sama |

**Cocok eksak (2 desimal).** Sweep: 0 sel tersapu di kedua file
(harga tidak menyentuh level grid mana pun di window).

### Cek tangan 1–2 level (dari file mentah 15:03:03Z)

- **Long $32,45 jt** = band histori −2 ($10.631.238,45) + band −3
  ($21.817.021,28) pada entri histori terakhir — keduanya jatuh di level
  yang sama dengan mark live $58.870. Jumlah = $32.448.259,73 ✓.
- **Short $2,94 jt** = band +3 ($1.927.965,61) + band +4 ($1.016.159,37)
  = $2.944.124,98 ✓.
- **$ per level = Σ notional posisi/band di level itu: BENAR.**
- **Pill maks = sel maks (mode 'max', bukan jumlah kolom): BENAR.**
  Tanpa range, max-mode long $60,49 jt vs sum-mode $62,66 jt (file 1) —
  selisih kecil di sini karena entri histori lama tipis ($12,5 jt),
  tapi entri histori terakhir ≈ duplikat snapshot (total $438,3 jt vs
  snapshot $294,9 jt), jadi sum-mode AKAN menghitung ganda; pilihan
  'max' Lane 2 sudah tepat dan terverifikasi.

### Catatan sensitivitas mark (bukan bug, tapi wajib diketahui)

Nilai pill **bergantung kuat pada mark live** (tepi level bergeser ~1 level
per ~1,5% gerakan mark; band 1% bisa gabung/pisah). Bukti live: klaster
long ETH $133,8 rb (mark live, CDP) vs $20,9 rb (replikasi mark file);
di satu sesi CDP yang sama, klaster long ETH berubah $133,8 rb → $96,0 rb
dalam ~1 menit tanpa perubahan file. Nilai yang ditampilkan benar per
komputasi, tapi **tidak stabil** — user akan melihat pill melonjak jutaan
rupiah dolarnya hanya karena mark bergerak.

---

## 4. Backtest vs tape likuidasi NYATA — TIDAK BISA DIVONIS (n=0 sweep)

### Metode (mengikuti metodologi backtest lama)

Prediksi = level klaster maks grid (mode 'max', ±5%); hit = harga menyapu
level (±0,5%, sesuai `liquidation-backtest.mjs`) DAN tape mencatat likuidasi
di level itu, di forward window 30 menit setelah snapshot.

### Tape yang berhasil diambil

- **Binance `allForceOrders`: GAGAL diambil dari VM ini** — 404 halaman
  HTML via SOCKS NL; 451 "restricted location" via egress proxy;
  `/fapi/v1/forceOrders` butuh API key (401). `fapi ping` + `klines`
  via SOCKS jalan (200), jadi blokirnya spesifik endpoint/path ini.
- **OKX `liquidation-orders` (state=filled, uly=BTC-USDT): JALAN.**
  800 detail (8 batch) 14:52–15:35 UTC. Klines Binance 1m untuk harga.

### Hasil

| Forward window | Harga low–high | Likuidasi OKX | Sweep level prediksi |
|---|---|---|---|
| File 1: 15:03:03–15:33:03 | low **58.736**, high **59.145** | **203 detail, semua long**, bkPx 58.733–58.910, total 1.018 BTC | **0 dari 3**: long $32,45 jt @ 57.582 (band 57.294–57.870; low harga 866 di atasnya), short $2,94 jt @ 61.016, long $7,61 jt @ 58.441 (band 58.149–**58.733**; low harga **58.736 — meleset $3**) |
| File 2: 15:15:04–15:35:04 | low 58.778, high 59.070 | 139 detail, semua long, bkPx 58.733–58.781 | 0 (level 57.547 / 60.979 jauh dari harga) |

- **Hit-rate: TIDAK BISA DIHITUNG (0 sweep → 0/0).** Satu near-miss
  ($3 dari tepi band level $58.441, dan likuidasi tercatat di 58.733 —
  persis di tepi band) BUKAN hit menurut metodologi lama, dan n=1
  tidak bisa jadi hit-rate.
- **Perbandingan dengan backtest lama: TIDAK SEBANDING.** Angka lama
  (tape OKX 41,2% vs acak 28,6%, n=31) berasal dari jendela 7 hari
  dengan 31 prediksi; grid baru hanya punya ~33 menit histori dan
  2 snapshot saat verifikasi. **Bukan "lebih baik", bukan "lebih buruk" —
  belum bisa disimpulkan.** Backtest yang sah butuh histori grid
  terakumulasi berhari-hari + tape di window yang sama.
- Catatan jujur: klaim grid baru ("posisi ini terlikuidasi bila harga
  menyentuh levelnya") benar **by construction** (liquidationPx itu
  definisional) — yang belum teruji empiris adalah apakah sapuan level
  benar-benar menghasilkan likuidasi sebesar yang diklaim. Tidak ada
  sapuan level klaster besar yang terjadi selama verifikasi.

---

## 5. Perbandingan level vs heatmap agregat publik

**Coinglass langsung TIDAK bisa dibaca:** `coinglass.com/LiquidationHeatmap`
404 via curl SOCKS maupun `browser.open` (404 upstream). Pengganti terdekat:
**alphafinance.io** (model OI multi-venue gaya Coinglass, semua venue),
diambil langsung 15:24 UTC (crawl < 1 menit), harga spot **$58.915**:

| | Agregat (alphafinance, 15:24 UTC) | Kita (file 15:15:04Z, harga ~$58.834) | Selisih |
|---|---|---|---|
| Long maks | **$61,4 jt @ $58.372** (−0,9%) | **$32,45 jt @ $57.547** | level −1,4%; $ 0,53× |
| Short maks | **$61,5 jt @ $59.995** (+1,8%) | **$3,03 jt @ $60.979** | level +1,6%; $ 0,05× |
| Level agregat TERDEKAT | long $27,1 jt @ $57.782; short $59,6 jt @ $61.225 | — | long **0,41%** ✓; short **0,40%** ✓ |
| Total likuiditas | short di atas $867,4 jt; long di bawah $503,0 jt | grid totals L $83,9 jt / S $87,7 jt (in-window) | — |

**Penilaian:** level kita cocok **dalam ~0,5% dengan level agregat
terdekat** (bukan dengan headline max-nya — max agregat duduk lebih dekat
ke harga karena model OI menghitung crowd leverage tinggi di dekat harga,
sementara sampel HL nyata lebih tipis di sana). Magnitudo $ lebih kecil
**sesuai ekspektasi** (porsi HL saja), tapi sisi **short sangat tipis**
(0,05× dari max agregat; long 0,53×). Data pembandingnya model OI
semua-venue (bukan Coinglass mentah) dan diambil ~9 menit setelah snapshot
kita — sebutkan itu bila mengutip perbandingan ini.

---

## 6. Koin non-BTC — ETH RENDER, tapi temuan besar F-01

Verifikasi via CDP (Chrome headless + SOCKS, sesi kedua; sesi pertama
gagal karena feed Binance error — bukan salah heatmap).

**ETH live (ETHUSDT, file 15:22:36Z): state `ok`, legend lengkap dan jujur:**
"sampel 1052 wallet / 4242 posisi, leaderboard, diperbarui 15:22:36 ·
Angka = porsi Hyperliquid saja, bukan seluruh market ETH · Stop-loss:
0 order di sampel (tidak digambar) · **Histori < 2 entri — hanya snapshot
saat ini** · 1563 dari 4242 posisi tanpa liquidationPx (tidak masuk grid)".
Klaster ETH: long $133,8 rb @ $1.563,14 / short $15,0 rb @ $1.657,78
(`snapshotOnly: true` — histori memang BTC-only, sesuai kontrak).
Garis klaster merah di $1.657,57 terlihat di chart.

**Node (file yang sama):** ETH/SOL/HYPE/ZEC/NEAR semua `covered: true`,
grid snapshot-only terbentuk. Nilai klaster ±5% kecil: ETH long $20.948 /
short $15.000; SOL long $102.200 / short **$0**; HYPE **$0/$0**; ZEC $0/$2.790;
NEAR **$0/$0**. (Selisih vs live CDP dijelaskan sensitivitas mark §3.)

### F-01 [MAJOR] — Overlay heatmap hilang total setiap ganti pair/timeframe

**Bukti (CDP, setelah BTC→ETH):**

```
#main-chart children: ["DIV:tv-lightweight-charts"]   // HANYA chart
canvas #liq-heatmap-canvas: false | toggle #liq-toggle: false
pill #liq-pill-long: false | pill #liq-pill-short: false | chips: false
legend #liq-legend: true   // selamat karena parent-nya beda (#rsi-chart)
state: status ok, pair ETHUSDT, clusters hidup (long $96,0 rb / short $15,0 rb)
```

**Akar masalah (dua sisi):**

1. `src/main.js:794` — `window.changeConfig` (ganti pair ATAU timeframe)
   menjalankan reset chart yang memanggil
   `document.getElementById('main-chart').replaceChildren()` → semua node
   overlay heatmap (canvas, toggle, pill, chips) **dihancurkan**.
2. `src/engines/liquidationHeatmap.js` `ensureDom()` (~baris 977–1010)
   hanya memeriksa `if (!S.canvas)` / `if (!S.toggleEl)` /
   `if (!S.pillShortEl)` — referensi basi tetap truthy, jadi node
   **tidak pernah dibuat ulang**. `attachChart()` memang dipanggil lagi
   (`src/charts/chartSetup.js:497-498`) tapi menjadi no-op untuk overlay.
   `draw()` tetap jalan ke canvas yang sudah detached (tidak terlihat).

**Dampak:** setelah SATU KALI ganti pair/timeframe, user kehilangan
canvas + toggle + pill + chips **sepanjang sesi** (sampai reload halaman —
dan reload dengan pair tersimpan non-BTC mengulanginya lagi, karena boot
BTC → terapkan pair tersimpan → reset). Engine tetap menghitung (state
`ok`, klaster hidup) dan legend tetap mengklaim heatmap live — user
melihat legend + garis klaster LWC saja, tanpa heatmap. **Ini berarti
klaim "12 koin ter-cover" tidak jalan di browser untuk koin non-BTC
(dan bahkan untuk BTC setelah ganti timeframe).** Perbaikan: `ensureDom`
harus memeriksa `document.contains(S.canvas)` (dan kawan-kawan) dan
membuat ulang bila detached — satu tempat, tanpa ubah arsitektur.

### F-04 [minor] — Klaster $0 tetap digambar garisnya (tanpa pill)

`updateClusterLines()` (~1295) membuat `createPriceLine` untuk SEMUA
klaster tanpa filter `value > 0`, sementara `placePill()` (~1695)
menyembunyikan pill bila `!(cl.value > 0)`. Akibat (terverifikasi Node;
browser belum): di HYPE/NEAR (kedua sisi $0) chart menampilkan dua garis
putus-putus tanpa label + legend "≤ 100% · $0". Sejalan dengan F-01,
ini belum terlihat langsung di browser karena overlay mati duluan.

---

## 7. Temuan lain (adversarial + utang Lane 2)

### F-02 [minor-medium] — Pembatas klaster ke rentang terlihat MATI

`visiblePriceRange()` (engine ~1165–1180) memanggil
`priceScale().getVisibleRange()`. **API itu TIDAK ADA di LWC 4.1.1
untuk price scale** — grep bundle vendored
`assets/vendor/lightweight-charts.standalone.production.js`: SATU-SATUNYA
`getVisibleRange` adalah milik **time scale**
(`scrollToPosition`/`scrollToRealTime`/`setVisibleRange` waktu;
return `{from: originalTime, to: originalTime}`). Probe CDP live juga:
`typeof ps.getVisibleRange === 'function'` → **false**. Akibatnya
fallback ±5% **selalu** dipakai — di semua browser, bukan cuma headless.
Bukti perilaku: pill 1440 sama persis dengan replikasi fallback
($32,45 jt/$2,94 jt) dan BERBEDA dari replikasi rentang-terlihat-sebenarnya
($7,61 jt/$0,36 jt). Inilah kenapa pill 1440 terjepit di tepi plot (§2) —
persis mode kegagalan yang dirancang §5a Lane 2 untuk dicegah.
Perbaikan: hitung rentang terlihat dari time-scale visible range +
data harga seri (atau `priceToCoordinate` pada batas plot).

### F-03 [minor] — Label skala legend memakai dua basis berbeda

`renderLegend()` (~1760–1790): label kiri `≥ 85% · $X` = ambang gambar
dari **`grid.maxIntensity` GLOBAL** (termasuk bucket overflow ±31%),
label kanan `≤ 100% · $Y` = klaster maks **dalam rentang pill**.
Di BTC urutannya masih benar ($6,83 jt → $32,45 jt) tapi basisnya beda;
di **ETH TERBALIK dan terlihat di screenshot**: "≥ 85% · **$1,28 jt** …
≤ 100% · **$133,8 rb**" (min > maks 10×). Perbaikan: samakan basis
(keduanya dari maxIntensity, atau keduanya dari klaster maks).

### F-05 [honesty] — Posisi ter-drop di luar jendela tidak diungkap legend

- Snapshot file 15:03:03Z (mark live $58.870): **187 posisi BTC /
  $145,8 jt ter-drop** (liqPx di luar [mark×0,65, mark×1,35]) —
  ~33% notional BTC ber-liqPx tidak masuk grid. File 15:15:04Z:
  161 posisi / $153,4 jt. Legend hanya mengungkap eksklusi tanpa-
  liquidationPx (1.682), bukan yang ini.
- Inkonsisten perlakuan: posisi yang sama, bila muncul di histori,
  **masuk** lewat band overflow ±31% (sel long −31 = $60,49 jt dan
  short +31 = $109,75 jt di kolom histori terakhir — DUA SEL TERBESAR
  grid adalah bucket catch-all, bukan level harga nyata), tapi di
  kolom snapshot **di-drop**. Bucket catch-all ini pula yang menetapkan
  maxIntensity ($109,75 jt) dan ambang gambar ($6,83 jt) — skala warna
  dipatok oleh bucket, bukan level nyata.
- Saran: ungkap angka dropped di legend (seperti eksklusi no-liqPx),
  dan/atau keluarkan band overflow dari perhitungan maxIntensity.

### Utang Lane 2 — hasil cek

- **(a) Perkakas kalibrasi lama:** `liquidation-backtest.mjs`,
  `calibrate-mix.mjs`, `derive-sampled-mix.mjs` — **exit 1 saat dijalankan**
  (error `... is not a function` / pola tidak cocok). `engine-variant.mjs`
  adalah library (tanpa main): dijalankan langsung exit 0 no-op, baru
  melempar saat `loadEngineVariant()` dipanggil (jalur yang dipakai
  backtest). **Koreksi klaim Lane 2:** bukan "keempatnya error saat
  dijalankan" — 3 error, 1 no-op sebagai modul. **Tidak ada yang dipakai
  di path live:** grep seluruh `src/` + `index.html` bersih (hanya
  komentar di engine + perkakas itu sendiri yang saling merujuk).
  Keputusan hapus/arsip tetap di koordinator.
- **(b) Performa histori 144 entri:** diukur di Node dengan histori
  sintetis 144 entri (file produksi nyata): `buildHlGrid` **3,0 ms**,
  `sweepGrid` **6,3 ms**, `topClusters` **2,6 ms**; 509/6.960 sel di atas
  ambang (1 fillRect per sel per draw). Risiko **RENDAH** secara komputasi.
  Tapi **render 144 entri di browser BELUM teramati** (saat ini 5 entri) —
  tidak diklaim sudah teruji. Catatan visual: 144 kolom di chart 330 px
  → ~2 px/kolom, sel akan menyatu jadi pita (bukan masalah, tapi beda
  dari tampilan sekarang).
- **(c) Koin non-BTC:** lihat §6 — grid terbentuk (Node + CDP), legend
  jujur (snapshotOnly), TAPI overlay mati total setelah ganti pair (F-01).
  SOL tidak sempat di-screenshot di browser (cukup ETH sebagai bukti
  mekanisme — F-01 menyerang semua pair non-default sama rata).

---

## 8. Test + detector

| Tes | Hasil |
|---|---|
| `node scripts/test-sweep.mjs` (main terkini) | **22/22 LOLOS** ("SEMUA TES LOLOS") |
| `node scripts/test-leverage.mjs` (main terkini) | **58/58 LOLOS** ("SEMUA TES LOLOS (58 checks)"), termasuk §7 LIVE vs file produksi (status `ok`, grid terbentuk, stopLoss terbaca) |
| `~/workspace/bin/impeccable detect --json src/engines/liquidationHeatmap.js` | **`[]` — bersih** |
| `node --check src/engines/liquidationHeatmap.js` | OK (implisit via test) |

---

## 9. Daftar temuan (ringkas, dengan bukti)

| # | Sev | Temuan | Bukti |
|---|---|---|---|
| F-01 | **Major** | Overlay heatmap (canvas/toggle/pill/chips) hilang total setelah ganti pair/timeframe; tidak dibuat ulang | CDP probe §6; `main.js:794` `replaceChildren()`; `liquidationHeatmap.js` `ensureDom()` ~977–1010 tanpa cek `document.contains` |
| F-02 | Minor–med | `visiblePriceRange` mati: `priceScale().getVisibleRange` tidak ada di LWC 4.1.1 (hanya time scale); fallback ±5% selalu dipakai; pill 1440 terjepit di tepi | Bundle grep (1 kemunculan, time-scale); probe CDP; replikasi §3 (fallback $32,45 jt vs rentang-sebenarnya $7,61 jt) |
| F-03 | Minor | Label skala legend dua basis; di ETH terbalik ($1,28 jt → $133,8 rb) | `renderLegend()` ~1760–1790; screenshot `live-eth-1440.png` |
| F-04 | Minor | Klaster $0 tetap dapat garis putus-putus tanpa pill; legend "≤ 100% · $0" (HYPE/NEAR) | `updateClusterLines()` ~1295 tanpa filter value; `placePill()` ~1695 menyembunyikan $0; Node §6 |
| F-05 | Honesty | 187 posisi BTC / $145,8 jt ter-drop luar-jendela tanpa pengungkapan; bucket overflow ±31% ($109,75 jt / $60,49 jt) mematok skala | Replikasi Node §7; legend hanya ungkap eksklusi no-liqPx |
| D-01 | Doc | Lane 2 salah hitung baris engine: 2.005, bukan 1.946 | `git show 082a6dbd:... \| wc -l` = 2005 |
| D-02 | Doc | Lane 2: "keempat perkakas lama error" — yang benar 3 error + 1 library no-op | §7a |

**Yang LOLOS verifikasi (jangan dibaca sebagai "semua gagal"):** file
produksi segar + memadai (3 generasi berturut-turut); engine live =
lokal; grid 100% posisi nyata (tanpa rumus leverage/mix/dOI — hanya
komentar peninggalan); pill + legend + ambang tereplikasi eksak dari
file mentah; $ per level = Σ notional (cek tangan); mode 'max' benar
(tanpa hitung ganda); stop-loss 0 jujur (179 wallet / 985 order di-probe);
eksklusi no-liqPx diungkap di legend; test 22/22 + 58/58; detect bersih;
tidak ada fallback ke model lama (status unavailable jujur — tidak
sempat terpicu live karena file selalu `ok`, tapi jalurnya ada di kode
dan teruji di unit test); performa 144 entri terukur ringan di Node.

---

## 10. Yang belum terverifikasi

1. **Hit-rate backtest** — butuh sapuan level klaster + histori grid
   berhari-hari; saat ini 0 sweep (n=0). Jangan klaim angka apa pun.
2. **Coinglass mentah** — halaman Coinglass 404 dari VM + browser;
   perbandingan §5 memakai alphafinance (model OI gaya Coinglass).
3. **Render 144 entri di browser** — baru terukur komputasinya di Node.
4. **Garis klaster $0 di browser (F-04)** — baru Node; overlay mati
   (F-01) menghalangi observasi langsung sampai F-01 diperbaiki.
5. **Perilaku di browser non-headless** — semua screenshot/CDP di atas
   headless; kesimpulan F-02 tidak bergantung padanya (fakta bundle),
   F-01 juga tidak (fakta `replaceChildren` + guard), tapi konfirmasi
   visual di browser asli tetap layak.
6. **File produksi di luar BTC saat histori multi-koin** — histori saat
   ini BTC-only (flat list); bila Lane 1 menulis histori per-koin,
   bentuk dict-lah yang benar (parser sudah menerima keduanya).

---

## 11. File deliverable

- `scripts/calibration/hl-only/LANE3-verification.md` (laporan ini)
- `scripts/calibration/hl-only/live-1440.png` (220.151 byte, 15:15 UTC)
- `scripts/calibration/hl-only/live-768.png` (131.626 byte, 15:16 UTC)
- `scripts/calibration/hl-only/live-390.png` (70.811 byte, 15:17 UTC)
- `scripts/calibration/hl-only/live-eth-1440.png` (221.051 byte, ~15:31 UTC,
  bonus: bukti ETH + F-01 + F-03)

**Rekomendasi ke koordinator:** perbaiki **F-01 dulu** (satu cek
`document.contains` di `ensureDom`, atau pindahkan overlay ke luar
`#main-chart`) sebelum mengklaim non-BTC bekerja — saat ini user yang
ganti pair melihat legend "heatmap live" tanpa heatmap. F-02 dan F-03
kecil dan spesifik (masing-masing satu fungsi). F-05 satu baris legend.
Tidak ada yang di-commit/d push dari lane ini.
