# Kalibrasi leverage mix heatmap likuidasi — catatan (30 Nov 2026, ~12:28–12:35 UTC)

## Ringkasan satu baris

**Tidak ada mix yang mengalahkan mix tebakan pada tape likuidasi nyata di luar
noise — mix bawaan DIPERTAHANKAN (5x:15%, 10x:30%, 20x:30%, 50x:20%, 100x:5%,
mm 0,5%).** Yang berubah: mix itu kini terjustifikasi sebagai "median grid
166 kandidat, tidak ada alternatif yang lebih baik di tape", bukan sekadar
tebakan. Sebelum/sesudah pada data yang sama: IDENTIK (fitted = baseline).

## Data yang dipakai (dan yang TIDAK bisa dipakai)

- **Dipakai — snapshot beku** `data-cache.json` (fetch 2026-11-30T12:28:02Z):
  Bybit 7 hari (672 klines 15m, OI 2000 baris mentah → 672, LS 5000 baris)
  + tape OKX BTC-USD SWAP `state=filled` (20 event, 23,6 jam, $149,2 jt).
  Semua kandidat + before/after dievaluasi pada snapshot yang SAMA.
- **OKX `before` TIDAK bisa memperpanjang tape** — diuji 30 Nov 2026:
  `before=<ts tertua>` mengembalikan window ~24 jam yang sama (19 event,
  min 13:22, bukan lebih tua). Tape publik OKX mentok ~24 jam / ~20 event.
  BTC-USDT juga tidak membantu: limit 100 event hanya mencakup 14 menit
  terakhir (pasar itu jauh lebih aktif).
- **Binance allForceOrders historis TIDAK terjangkau** — endpoint itu signed
  (butuh API key, tidak ada) dan via SOCKS NL mengembalikan halaman error
  HTML Binance, bukan JSON. (Ping fapi via SOCKS OK `{}`; direct dari VM
  geo-block: "Service unavailable from a restricted location".)
- **Coinglass TIDAK dipakai untuk fitting** — sesuai tugas, tidak ada
  konstanta yang di-tune ke screenshot Coinglass mana pun.

## Metode

1. Engine dimuat per kandidat via `scripts/engine-variant.mjs`: source engine
   dibaca, literal `LEVERAGE_MIX` / `MAINTENANCE_MARGIN` ditukar in-memory
   (regex + `new Function`), file engine TIDAK disentuh. Validasi: variant
   mix bawaan menghasilkan grid + topClusters BIT-IDENTIK dengan `require()`
   (diuji pada data sintetis 96 bucket).
2. Grid: 16 mix kurasi + 150 mix acak Dirichlet (seed 20261130) pada bucket
   leverage yang sama {5,10,20,50,100}. Kriteria scoring disalin verbatim
   dari `liquidation-backtest.mjs` (tape: sweep ±0,5% + OKX liq ≥ $100 rb
   dalam ±0,5% harga, window 6 jam, hanya prediksi yang window-nya tertutup
   penuh tape; proxy: sweep + OI turun ≥ $30 jt dalam 2 jam).
3. **Validasi replika**: kandidat baseline dievaluasi dulu dan HARUS sama
   persis dengan `result-before.json` (backtest resmi, data beku sama) —
   lolos: tape n=34 hit=14 medErr=$76, proxy n=353 hit=65.
4. Objektif seleksi: **tape hit-RATE** (bukan hit mentah), tie-break median
   price error. Proxy hanya sinyal sekunder.
5. Bar adopsi: tape hit-rate ≥ +5pp DAN hit mentah ≥ +3 vs baseline.
6. Holdout kronologis (diagnostik): tape dibagi paruh awal/akhir window.

## Koreksi aturan di tengah jalan (dicatat jujur)

Aturan adopsi awal ("≥ +3 hit mentah") ternyata CACAT: jumlah prediksi n
bervariasi antar mix (34–45), jadi hit mentah menghargai volume prediksi,
bukan akurasi. Buktinya: pemenang hit-mentah (rand-109, 18 hit) menang lewat
+8 prediksi (n=42 vs 34) sementara hit-rate-nya 42,9% vs baseline 41,2%,
dan holdout paruh akhirnya 0/8. Aturan diganti ke berbasis rate SEBELUM
keputusan final diambil; script + header diperbarui, grid di-run ulang.
Dengan aturan rate, tidak ada kandidat yang lolos.

## Hasil grid (166 kandidat, data beku)

- Tape hit-rate: min 36,1% — **median 41,2% (= baseline)** — max 44,7%.
  **0 kandidat** mengalahkan baseline ≥ +5pp. Pemenang rate (rand-126):
  17/38 (44,7%), hanya +3,6pp / +3 hit — di bawah bar, dan median err-nya
  $90 (lebih buruk dari baseline $76).
- Baseline tepat di median distribusi: mix tebakan adalah mix yang
  "rata-rata" — tidak bagus, tidak jelek — di tape.
- Median price error terbaik di grid: $68 (rand-103, 16/36, 44,4%) vs
  baseline $76 — selisih $8 pada n=16 hit = noise.
- Holdout kronologis baseline: paruh awal 11/17 (64,7%), paruh akhir 1/7
  (14,3%) — tape paruh akhir hampir kosong (7 prediksi), tidak bisa dipakai
  untuk seleksi. **Fit ini IN-SAMPLE** (n tape 34 terlalu kecil untuk split
  fit/validasi yang bermakna); label `inSample: true` ada di fitted-mix.json.

## Temuan sekunder: proxy OI-drop dan artefak proximity (TIDAK dipakai adopsi)

- Proxy hit-rate: median mix acak 23,0% vs baseline 18,4% (baseline di
  persentil ke-14 — 86% mix acak mengalahkannya). corr(bobot 100x, proxy)
  = **0,86**, tapi corr(bobot 100x, tape) = 0,16.
- Mekanisme (terverifikasi): mix berat-100x menaruh level ~0,5–1% dari harga
  entry → sweep rate ~80% vs baseline 59,5%. Keunggulan proxy-nya 100%
  berasal dari sweep rate, BUKAN dari kualitas level: kondisional pada
  sweep, mix proxy-terbaik 36,6–37,2% vs **level ACAK 37,8%** — tidak ada
  mix yang mengalahkan level acak kondisional pada sweep. Baseline
  kondisional 31,0% (lebih buruk dari acak).
- Kesimpulan: proxy menghargai "level dekat harga" (mudah tersapu +
  OI-drop yang memang sering terjadi), bukan "level likuidasi". Karena itu
  proxy TIDAK dipakai untuk adopsi — dan temuan ini justru memperkuat
  kesimpulan utama: estimator (mix apa pun) belum terbukti lebih baik dari
  acak dalam memilih level, baik di tape maupun di proxy kondisional.

## Before / after (kriteria IDENTIK, data beku yang sama)

| | Tape OKX (n=34) | Proxy $30 jt (n=353) | Proxy $100 jt |
|---|---|---|---|
| Baseline tercatat 30 Nov 08:46 UTC (`liquidation-backtest-result.json`, window data beda ~4 jam) | 14 hit (45,2%), medErr $76 | 64/348 (18,4%) | 13/348 (3,7%) |
| BEFORE re-run, data beku 12:28 UTC, mix bawaan (`calibration/result-before.json`) | 14 hit (41,2%), medErr $76 (0,13%), sweep 73,5% | 65/353 (18,4%), sweep 59,5% | 13/353 (3,7%) |
| AFTER, data beku sama, fitted mix (`calibration/result-after.json`) | **IDENTIK dengan BEFORE** | **IDENTIK** | **IDENTIK** |

Random baseline (data beku sama): tape 36/120 (30,0%), medErr $127;
proxy 250/1071 (23,3%). Model vs acak di tape: +11,2pp (p ≈ 0,09 pada
n=34 — tetap tidak signifikan); di proxy model tetap DI BAWAH acak.

## Keputusan

- `fitted-mix.json`: mix = baseline, mm = 0,005, `adopted: null`,
  `inSample: true`, lengkap dengan angka baseline + ringkasan grid.
- Tidak ada perubahan yang diajukan ke engine. Integrator tidak perlu
  mengubah `LEVERAGE_MIX` — nilai yang sudah ada kini punya justifikasi
  grid-search, bukan sekadar tebakan.
- Yang sengaja TIDAK dilakukan: (a) adopsi mix berat-100x berdasarkan
  proxy — artefak proximity, terbukti di atas; (b) tuning mm — tahap mm
  hanya jalan bila ada mix yang diadopsi; tidak ada; (c) fit ke angka
  Coinglass 19:19 WIB (short max $59,58 jt @ 61.228, long max $53,81 jt @
  58.820) — itu satu screenshot, bukan tape; tidak dipakai.

## File (semua uncommitted, tidak di-push; engine tidak disentuh)

- `scripts/calibration/fitted-mix.json` — mix terpilih (= baseline) + bukti.
- `scripts/calibration/NOTES.md` — file ini.
- `scripts/calibration/calibrate-mix.mjs` — grid search (reproducible).
- `scripts/calibration/calibration-results.json` — tabel 166 kandidat.
- `scripts/calibration/data-cache.json` — snapshot data beku.
- `scripts/calibration/result-before.json` / `result-after.json` — before/after.
- `scripts/engine-variant.mjs` — loader engine dengan mix/mm in-memory.
- `scripts/liquidation-backtest.mjs` — diubah: flag `--data/--mix/--out/
  --cache-out`; perilaku default (live, mix bawaan) tidak berubah.
- `scripts/liquidation-backtest-result.json` — TIDAK ditimpa (baseline
  tercatat 08:46 UTC tetap utuh).

## Verifikasi

- `node --check` lolos untuk ketiga script yang disentuh/dibuat.
- `node scripts/test-sweep.mjs`: SEMUA TES LOLOS (22/22).
- `git status`: hanya `M scripts/liquidation-backtest.mjs` + file baru di
  `scripts/calibration/` + `scripts/engine-variant.mjs`; engine, bandar
  snapshot/watch logic, dan file lain tidak tersentuh. Tidak ada commit/push.

## Addendum lane 3 (30 Nov 2026, ~21:00 WIB) — mix leverage TERUKUR

Detail penuh: `scripts/calibration/lane3-notes.md`. Ringkasnya:

- Mix sampel Hyperliquid PRODUKSI (file 13:29 UTC, leaderboard-
  stratified, 295 wallet / 1.380 posisi; global median 10x, BTC byCoin
  median 20x dengan 40x:34,9%) vs mix asumsi, data beku SAMA:
  tape OKX global **14/31 (45,2%, medErr $85)**, BTC **14/32 (43,8%,
  medErr $76)** vs asumsi **14/34 (41,2%, medErr $76)** — hit IDENTIK
  (14) di semua run; proxy $30 jt global **60/380 (15,8%)**, BTC
  **74/380 (19,5%)** vs asumsi **65/353 (18,4%)**. **Tidak ada perbaikan
  yang jelas; bar adopsi (+5pp DAN +3 hit) TIDAK terpenuhi.** Mix sampel
  tetap diadopsi karena ia PENGUKURAN (asumsi lama terbukti salah di
  leverage tinggi), bukan karena backtest membaik. (Angka backtest
  pertama lane ini — mix fixture recentTrades median 5x — sudah
  superseded dan tidak berlaku.)
- Rerun baseline mereproduksi `result-before.json` PERSIS — prosedur valid.
- Engine kini membaca `data/hyperliquid-leverage.json` (fallback mix
  bawaan bila hilang/basi/rusak; sampel tipis -> mix dipakai, overlay
  liqPx tidak; byCoin dipakai bila total >= 50). Lapisan stop-loss
  DITOLAK: 0 trigger order di 13.343 open order sampel lane 1 DAN 0 di
  file produksi pertama — omit dengan catatan di legend + header engine.
- File baru: `sampled-mix.json`, `sampled-mix-btc.json`,
  `result-baseline-rerun.json`, `result-sampled.json`,
  `result-sampled-btc.json`, `lane3-notes.md`, `derive-sampled-mix.mjs`,
  `scripts/test-leverage.mjs` (57 checks lolos, termasuk 8 checks
  terhadap file produksi live); engine disentuh (mix sumber + overlay +
  legend), `test-sweep.mjs` tetap 22/22.
- Browser headless 390/768/1440: 0 console error, 0 exception; legend
  live "Leverage: data Hyperliquid (leaderboard, n=295 wallet / 1380
  posisi, 13:29) · Stop-loss: 0 order di sampel (tidak digambar)".
