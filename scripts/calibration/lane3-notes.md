# Lane 3 — Integrasi leverage terukur Hyperliquid (30 Nov 2026, ~21:00 WIB)

## Ringkasan satu baris

**Mix asumsi diganti mix TERUKUR dari sampel Hyperliquid — tapi backtest
TIDAK menunjukkan perbaikan yang jelas.** Tape OKX: hit IDENTIK (14) di
ketiga run; hit-rate naik hanya karena prediksi lebih sedikit; proxy
OI-drop: BTC byCoin +1,1pp, global −2,6pp. Mix sampel diadopsi karena ia
pengukuran (menggantikan asumsi yang terbukti salah di leverage tinggi),
BUKAN karena backtest membaik. Bar adopsi kalibrasi (+5pp DAN +3 hit)
TIDAK terpenuhi varian mana pun.

## 1. Yang berubah di engine (`src/engines/liquidationHeatmap.js`)

- **Mix sumber**: `buildIntensityGrid` menerima `opts.leverageMix`. Bila
  `data/hyperliquid-leverage.json` segar (< 30 mnt) dan memadai (>= 100
  wallet berposisi, >= 500 posisi), grid memakai mix sampel; bila tidak,
  fallback ke `LEVERAGE_MIX` bawaan (5x:15% 10x:30% 20x:30% 50x:20%
  100x:5%). Tanpa `opts.leverageMix`, grid BIT-IDENTIK dengan perilaku
  lama (dikunci test-sweep: maxIntensity 16 jt).
- **Fallback (schema §7)**: hilang -> builtin, tanpa error UI. Basi
  (> 30 mnt = 3 siklus 10 mnt terlewat) -> builtin + label "data basi"
  di legend. Sampel tipis -> mix sampel TETAP dipakai (pengukuran terbaik
  yang ada) tapi overlay liqPx TIDAK digambar. Dokumen rusak / tanpa
  `generatedAt` -> builtin (fail closed).
- **Derivasi mix** (`leverageBucketsToMix`, pure + dites): bucket sampel
  1-2x…100+x digabung cross+isolated; representasi bucket = **tepi
  bawah** (1, 2, 3, 5, 10, 15, 20, 25, 30, 40, 50, 75, 100). Bukan titik
  tengah: leverage trader mengelompok di angka bulat (bukti: bucket
  15-20x hampir kosong — 8 posisi — di antara 10-15x yang 707 dan 20-25x
  yang 132). Validasi silang pada fixture: tepi-bawah memberi median 5x
  dan mean 7,95 — sama dengan median 5x / mean 7,98 laporan sampler;
  titik tengah geometrik memberi median 7,07x dan mean 9,79 (salah di
  keduanya). Keterbatasan jujur: distribusi DALAM bucket tidak diketahui;
  mean turunan 7,95 vs 7,98 menunjukkan sedikit massa di atas tepi-bawah.
- **Per-koin**: `hlMixForCoin` memakai `leverage.byCoin[chartCoin]` bila
  ada dan totalnya >= 50 posisi (ambang schema §4; di bawah itu noise —
  subsampel mentah fixture: 25 posisi BTC bermedian 20x vs median global
  5x); bila tidak, mix global sampel. Fixture tidak punya byCoin (global
  saja); produksi akan punya (BTC/ETH/SOL min).
- **Overlay terverifikasi** (`hlLiqBands`, pure + dites): band
  `liquidationPx` koin chart (hanya bila status `ok` dan
  long.count+short.count >= 20) digambar sebagai **wajik kecil di tepi
  kanan plot** (maks 8 band terkuat, warna sisi long hijau / short merah)
  — BUKAN dicampur ke grid model (tanpa double-counting) dan BUKAN garis
  harga (tidak menutupi candle, tidak dikira garis wallet bandar). Dua
  bentuk band dibaca: relatif `distPct` thd `markPrices` (produksi,
  overflow ±30% diasumsikan selebar 1pp ke arah luar) dan `$` absolut
  (fixture lama).
- **Fetch**: `fetchHlLeverage()` di `refresh()`, cache 5 menit (file
  berubah tiap 10 mnt; refresh jalan tiap 15 dtk — tanpa cache akan
  men-download ~300 KB berkali-kali). Path relatif
  `data/hyperliquid-leverage.json`, pola yang sama dengan snapshot bandar.
- **Legend**: sumber dilabeli jujur — live:
  "Leverage: data Hyperliquid (leaderboard, n=295 wallet / 1380 posisi,
  13:29)"; basi: "data Hyperliquid basi — pakai mix asumsi"; hilang:
  "mix asumsi (data Hyperliquid belum ada)". Tooltip Model 1 ikut
  menjelaskan skew all-venues (di bawah). Label "estimasi" dipertahankan
  untuk semua bagian model (dOI/standing-OI); yang berlabel data hanya
  garis liq wallet bandar + wajik band sampel.
- **State**: `getState()` mengekspos `levStatus`, `levMixSource`,
  `levMix`, `levSample`, `levMethod`, `levGeneratedAtMs`, `verifiedLiq`
  (top 3).

## 2. Backtest: mix sampel vs mix asumsi (data beku SAMA)

Perintah (ketiganya `--data scripts/calibration/data-cache.json`, cache
12:28 UTC — Bybit 7 hari + tape OKX 20 event / 23,6 jam):

```
node scripts/liquidation-backtest.mjs --data scripts/calibration/data-cache.json --out scripts/calibration/result-baseline-rerun.json
node scripts/liquidation-backtest.mjs --data scripts/calibration/data-cache.json --mix scripts/calibration/sampled-mix.json --out scripts/calibration/result-sampled.json
node scripts/liquidation-backtest.mjs --data scripts/calibration/data-cache.json --mix scripts/calibration/sampled-mix-btc.json --out scripts/calibration/result-sampled-btc.json
```

Mix sampel PRODUKSI (`sampled-mix.json` + `sampled-mix-btc.json`,
di-derive dari `data/hyperliquid-leverage.json` generatedAt
2026-11-30T13:29:48Z, leaderboard-stratified, 295 wallet / 1380 posisi,
via `derive-sampled-mix.mjs` — fungsi engine yang sama dengan browser):
- Global (median 10x, mean turunan 10,19 vs laporan 10,26):
  1x:2,68% 2x:1,88% 3x:23,77% 5x:20,29% 10x:26,59% 15x:0,29%
  20x:18,77% 25x:2,03% 30x:0,43% 40x:3,26%.
- BTC byCoin (median 20x, mean turunan 22,76 vs laporan 23,11) — INI
  yang dipakai chart BTCUSDT (total 129 >= 50):
  1x:1,55% 2x:3,10% 3x:9,30% 5x:6,20% 10x:14,73% 15x:1,55%
  20x:19,38% 25x:4,65% 30x:4,65% **40x:34,88%**.

| Kriteria | Mix asumsi (rerun) | Sampel global | Sampel BTC byCoin |
|---|---|---|---|
| Tape OKX hit-rate | 14/34 = **41,2%** | 14/31 = **45,2%** | 14/32 = **43,8%** |
| Tape median err | **$76** (0,13%) | **$85** (0,14%) | **$76** (0,13%) |
| Tape sweep rate | 73,5% | 67,7% | 71,9% |
| Tape matched USD (unik) | $80,16 jt | $143,43 jt | $143,43 jt |
| Proxy $30 jt hit-rate | 65/353 = **18,4%** | 60/380 = **15,8%** | 74/380 = **19,5%** |
| Proxy $100 jt hit-rate | 13/353 = 3,7% | 11/380 = 2,9% | 11/380 = 2,9% |
| Proxy sweep rate | 59,5% | 58,9% | 63,9% |

Rerun baseline mereproduksi `result-before.json` PERSIS (tape 14/34,
medErr $76; proxy 65/353) — prosedur perbandingan valid.

**Pembacaan jujur**: TIDAK ADA perbaikan yang jelas. Jumlah hit tape
IDENTIK (14) di ketiga run — selisih hit-rate sepenuhnya berasal dari
jumlah prediksi yang lebih sedikit (n 34 -> 31/32), bukan hit tambahan.
Median error sama (BTC) atau memburuk $9 (global). Proxy: BTC sedikit
lebih baik (+1,1pp, 74 vs 65 hit — tapi juga 27 prediksi lebih banyak)
dan global lebih buruk (−2,6pp). Dengan n tape 30-34, selisih ~4pp =
noise (±1 prediksi = ~3pp). Bar adopsi kalibrasi lama (+5pp DAN +3 hit)
TIDAK terpenuhi varian mana pun (terbaik +4,0pp tape dengan +0 hit).
Tidak ada tuning yang dilakukan untuk memaksa perbaikan — angka
dilaporkan apa adanya.

**Kenapa mix sampel tetap diadopsi**: karena ia pengukuran, bukan karena
backtest. Mix asumsi terbukti salah secara faktual (25% bobot di 50-100x
sementara sampel produksi: 0% di atas 50x; dan asumsi menaruh 30% di 20x
sementara BTC nyata menaruh 34,9% di 40x). Mengganti asumsi yang salah
dengan pengukuran adalah perbaikan kejujuran model, terlepas dari apakah
tape 20-event bisa mendeteksinya.

**Catatan superseded**: backtest pertama lane ini memakai mix fixture
recentTrades (median 5x: tape 14/30 = 46,7%, proxy 60/381 = 15,7%) —
angka itu sudah TIDAK berlaku; sampel produksi (median 10x global /
20x BTC) berbeda jauh, sesuai peringatan bias lane 1. File
`result-sampled.json` kini berisi run produksi (global); run fixture
tidak dipertahankan sebagai file terpisah.

## 3. Skew terukur + keputusan all-venues vs HL-only

**Keputusan: mix sampel dipakai untuk SEMUA venue.** Alasan: OI
diagregasi multi-venue (Binance/Bybit/OKX/Bitget/HTX) dan porsi
Hyperliquid per venue TIDAK diketahui — HL bahkan tidak punya endpoint
OI-history publik, jadi mix tidak bisa dipecah per venue. Alternatifnya
(pertahankan mix asumsi untuk semua venue) secara ketat lebih buruk:
asumsi itu tidak mengukur siapa pun.

**Skew yang diukur** (sampel PRODUKSI pertama, 30 Nov 2026 13:29 UTC,
leaderboard-stratified, n=1.380 posisi, 295 wallet berposisi dari 1.500
yang di-fetch — hanya 19,7%, bukan 89,5% seperti sampel recentTrades
yang bias):
- Dummy menaruh 55% bobot di >= 20x (likuidasi dalam ~5% dari entry)
  dan 25% di 50-100x (dalam ~1-2%). Sampel produksi global: median 10x,
  mean 10,26x; 20x+ = 25,1%, 50x+ = 0%, TIDAK ADA di atas 50x.
- **Per-koin jauh berbeda dari global** — ini yang paling penting:
  BTC (n=129) median 20x, mean 23,11x, **40x: 34,9%**; ETH (n=68)
  median 20x; SOL (n=37) median 20x; HYPE (n=111) median 10x, mean
  8,1x (10-15x dominan). Chart BTC memakai mix BTC byCoin, BUKAN global
  — jadi klaster BTC duduk LEBIH DEKAT ke harga daripada yang
  ditunjukkan mix global. Sebaliknya chart HYPE/SOL memakai byCoin-nya
  sendiri (SOL total 37 < 50 -> fallback global; HYPE 111 >= 50 ->
  byCoin HYPE).
- Arah bias bila trader Binance/Bybit memakai leverage LEBIH TINGGI dari
  trader HL: klaster model duduk TERLALU JAUH dari harga (level
  likuidasi model terlalu dalam). Bila LEBIH RENDAH: sebaliknya.
- Skew sampel itu sendiri: stratifikasi leaderboard memberi 19,7%
  wallet berposisi (vs 89,5% recentTrades) dan notional $152,7 jt (vs
  $684,5 jt) — populasi yang jauh lebih ritel. Split long/short tetap
  moment-specific (BTC 65 long vs 45 short di file ini; file berubah
  tiap 10 menit). Metode dicatat di legend via field `method`.
- Skew ini DILABELI di legend + tooltip Model 1 + header engine — bukan
  disembunyikan.

## 4. Keputusan lapisan stop-loss: DITOLAK (omit, dengan catatan)

**Tidak ada lapisan SL yang dibuat.** Alasan: 0 trigger order di 13.343
open order sampel lane 1 (179 wallet) + 0/11 di probe wallet bandar
sebelumnya — DAN file produksi pertama (leaderboard-stratified, 1.500
wallet) juga mencatat `stopLossOrders: 0` / `triggerOrdersTotal: 0`.
Stop-loss praktis tidak ada di populasi ini. Schema §6 merekomendasikan
`openOrders` TIDAK di-fetch di siklus produksi (~26 dtk/100 wallet
untuk ~nol sinyal). Toggle/lapisan untuk data kosong hanya clutter +
menyesatkan ("lapisan SL" yang tidak pernah menampilkan apa pun).
Sebagai gantinya: legend mencatat "Stop-loss: 0 order di sampel (tidak
digambar)" saat data leverage live, header engine menjelaskan keputusan
ini, dan laporan ini mencatatnya. **Pemicu tinjau ulang**: bila suatu
saat `stopLoss.stopLossOrders > 0` di file data produksi, keputusan ini
harus dibuka lagi.

## 5. Tes

- `node scripts/test-sweep.mjs` — **22/22 LOLOS** (perilaku lama utuh).
- `node scripts/test-leverage.mjs` (baru) — **57 checks LOLOS**: mix
  fixture (median 5x / mean 7,95 validasi silang), status
  ok/thin/stale/invalid, byCoin >= 50 (termasuk guard total 25 -> global),
  band absolut + relatif + overflow, guard koin < 20, grid totals SAMA
  antar mix + maxIntensity berubah + default bit-identik, PLUS 8 checks
  terhadap file produksi live (status ok, method leaderboard, median/mean
  turunan = laporan, BTC byCoin dipakai, band BTC ter-resolve, SL 0).
- `node --check` pada engine + script baru — lolos.
- Browser headless (chrome-headless-shell via SOCKS NL, 390/768/1440):
  **0 console error, 0 exception** di ketiga lebar; legend live
  menampilkan "Leverage: data Hyperliquid (leaderboard, n=295 wallet /
  1380 posisi, 13:29) · Stop-loss: 0 order di sampel (tidak digambar)";
  jalur fallback (tanpa file) menampilkan "mix asumsi (data Hyperliquid
  belum ada)" dengan levStatus missing. Wajik band terverifikasi terlihat
  di tepi kanan plot (768px, level ~$58.000). Garis liq wallet bandar
  utuh (Aguila liq $58,524, A9 liq $56,396). Catatan: klaster fallback
  JAUH lebih besar ($77,78M long maks) daripada klaster sampel ($7,82M)
  — dummy mix memang menumpuk notional di dekat harga.

## 6. Sisa kekurangan (jujur)

1. ~~File produksi belum ada~~ — SELESAI di tengah lane: Lane 2 live
   (workflow `hyperliquid-leverage.yml` + `data/hyperliquid-leverage.json`
   tiap 10 menit). Engine DIVERIFIKASI terhadap file produksi asli
   (13:29 UTC): parse ok, mix BTC byCoin dipakai, band `distPct` +
   `markPrices` ter-resolve, legend live + wajik tampil di browser.
   Sisa: file berubah tiap 10 menit — mix yang di-backtest adalah
   snapshot 13:29 UTC; sampel berikutnya akan sedikit berbeda.
2. **n tape 30-34 terlalu kecil** untuk membedakan mix mana pun
   (±1 prediksi = ~3pp). Tidak ada klaim perbaikan yang bisa dibuat
   dari tape ini; proxy (n~380) memberi sinyal campuran (BTC +1,1pp,
   global −2,6pp).
3. **Skew all-venues tidak terukur** — tidak ada data leverage
   Binance/Bybit untuk membandingkan dengan HL. Label di legend adalah
   mitigasi kejujuran, bukan koreksi.
4. **Representasi bucket = tepi bawah** adalah asumsi yang divalidasi
   (median eksak + mean dalam 0,07-0,35 di SEMUA koin produksi), bukan
   pengukuran langsung — distribusi dalam bucket tidak diketahui. Bila
   produksi merilis leverage mentah atau bucket lebih halus, derivasi
   harus diperbarui.
5. **Guard byCoin >= 50** berarti SOL (total 37 di file ini) memakai mix
   global, bukan mix SOL-nya sendiri (median 20x). Bila total SOL naik
   di atas 50 di file berikutnya, chart SOL otomatis beralih ke byCoin.
6. **Fixture/schema/prototype lane 1 BELUM ter-commit** di origin (hanya
   sampler + workflow + data file Lane 2 yang ter-commit). `test-leverage.mjs`
   membaca fixture — di clone segar tanpa file lane 1, tes itu gagal di
   `readFileSync` fixture. Yang punya file itu adalah Lane 1; lane ini
   tidak meng-commit file lane lain. Perlu diputuskan siapa meng-commit
   `scripts/hyperliquid-leverage-schema.md` — workflow Lane 2 sendiri
   merujuk ke path itu di komentarnya.
7. Screenshot live 390px ada di laporan lane (terpisah dari file ini).
