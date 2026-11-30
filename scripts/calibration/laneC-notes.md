# Lane C — split long/short notional + presentasi Model 1 (30 Nov 2026)

## 1. Split long/short: rasio akun -> rasio posisi top trader

**Masalah (flag lane A):** split 76/24 long/short karena `fetchLsRatio`
memakai Binance `globalLongShortAccountRatio` (`longAccount` = pangsa AKUN
long). Standing OI memperkuat skew itu: top long $91,47M vs Coinglass
~$53,81M (1,70x), top short $25,38M vs ~$59,58M (0,43x).

**Perbaikan (diadopsi):** primer baru `topLongShortPositionRatio` —
pangsa POSISI long/short top 20% akun bermargin terbesar, TERTIMBANG
UKURAN POSISI. Dokumen Binance: "Long Position % = Long positions of
top traders / Total open positions of top traders" (field JSON-nya tetap
bernama `longAccount`). Ini satu-satunya rasio publik yang mengukur UANG,
bukan kepala — yang dibutuhkan untuk membagi OI (notional). Fallback
berurutan: `globalLongShortAccountRatio` -> Bybit `account-ratio`
(`buyRatio`). Rantai fallback diverifikasi stubbed 4/4 (`/tmp/laneC-ls-chain.mjs`).

**Efek terukur, fixture lane A yang sama (OI 5-venue + standing,
harga ~$59.406) — `/tmp/laneC-compare.mjs`:**

| | split grid | top long | top short |
|---|---|---|---|
| Akun (sebelum) | 76,1 / 23,9 | $91,47M @ 58.718 | $25,38M @ 61.006 |
| Posisi top trader (sesudah) | 66,7 / 33,3 | $80,21M @ 58.718 | $35,25M @ 61.006 |
| Coinglass Model 1 ref 19:19 WIB | — | ~$53,81M @ 58.820 | ~$59,58M @ 61.228 |

Long 1,70x -> 1,49x dari Coinglass; short 0,43x -> 0,59x. Level tetap
dalam 0,4% dari Coinglass. **Tidak ada konstanta yang di-tune ke
Coinglass** — rasionya data publik Binance apa adanya.

**Batas yang dicatat jujur:** ini subgroup top trader Binance saja,
bukan seluruh pasar — rasio ukuran seluruh pasar selalu 1 (setiap long
ada short-nya). OKX top-position long 47,4% (CoinClass, 30 Nov) TIDAK
dipakai: venue berbeda, subgroup berbeda; agregasi rasio antar-venue di
luar scope. Sisa skew (long masih 1,49x, short 0,59x) kemungkinan besar
berasal dari asumsi lain model (sebaran entri standing OI mengikuti
histogram volume; LEVERAGE_MIX tebakan yang dipertahankan lane B),
bukan dari splitnya saja.

## 2. Presentasi Model 1 (legend)

- Label `Model 1` di judul legend (+ tooltip yang menjelaskan isi model
  dan sumber split). Hanya SATU model — Model 2/3 tidak dipalsukan.
- Source line: **hanya venue yang benar-benar berkontribusi** di refresh
  terakhir (`getState().venues`), + catatan standing OI
  ("termasuk OI berdiri 7 hari", jumlah hari dari `standing.histDays`).
- Tetap: "Diperbarui HH:MM:SS", ujung bar ≥ambang%·$thr / ≤100%·$maks,
  garis dashed di level maks long/short + label sumbu, "(estimasi)" di
  setiap angka turunan, pill maks kecil berjangkar, klaster ≥85%,
  sweep expiry, garis liq wallet HL (data asli).

**Keputusan sadar — ujung kiri bar BUKAN 0%:** ujung kiri menampilkan
ambang gambar (≥83–85% · $thr), bukan "≥0% · $0", karena sel di bawah
ambang memang tidak digambar; label 0% akan salah. Kalau koordinator
tetap mau ujung 0% ala Coinglass, itu perubahan kosmetik satu baris
di `renderLegend` (tapi menyesatkan soal apa yang tergambar).

## 3. TEMUAN PENTING — OKX + HTX terblokir CORS di browser

Lane A memverifikasi 5 venue via curl/Node (tanpa CORS). Di browser
nyata, OKX rubik dan HTX TIDAK mengirim header
`Access-Control-Allow-Origin` (dicek via curl dengan
`Origin: https://codermisaki.github.io` + error CORS live di console
headless Chrome), jadi keduanya gagal di browser dan agregasi live
hanya **Binance + Bybit + Bitget**. Alternatif sudah dicek: HTX via
`api.huobi.pro` 404; endpoint OI-history OKX lain (`/api/v5/market/…`)
404 walau mengirim ACAO. Tidak ada jalan CORS-free tanpa proxy pihak
ketiga — TIDAK dipakai (di luar scope, rapuh, jalur data baru).

**Konsekuensi angka:** klaim lane A "5 venue, OI agregasi $14,61Mlr"
berlaku untuk Node/curl; di browser live, standing OI terukur
$12,45Mlr (3 venue, 30 Nov 19:47 WIB) dan top long/short live
$69,16M / $30,19M @ 58.718 / 61.006 (harga $59.396). Legend sudah
menampilkan venue yang sebenarnya berkontribusi, jadi UI-nya jujur
soal ini — tapi laporan lane A soal "5 venue" perlu dibaca dengan
catatan ini. Perbandingan vs Coinglass yang adil harus memakai angka
live 3-venue, bukan fixture 5-venue.

## 4. Model 2/3 — yang dibutuhkan (belum ada)

- **Model 2 (distribusi leverage berbasis data):** distribusi leverage
  nyata per venue (tidak ada yang mempublikasikannya) atau fit dari
  tape likuidasi yang jauh lebih panjang dari ~24 jam OKX (tape publik
  mentok ~20 event/hari; Binance allForceOrders historis butuh API key).
- **Model 3 (posisi nyata / exchange liquidation feed):** akses ke feed
  likuidasi / posisi agregat level exchange (Coinglass API berbayar,
  atau exchange yang mempublikasikan level likuidasi agregat — saat ini
  tidak ada yang gratis dan publik).

## 5. Verifikasi lane C (30 Nov 2026, ~19:47 WIB, harga BTC $59.396)

- `node --check` engine: OK. `node scripts/test-sweep.mjs`: 22/22.
- Smoke lane A (`/tmp/laneA-smoke.mjs`): OK (angka fixture tidak
  berubah — smoke mem-pass LS langsung ke `buildIntensityGrid`).
- Rantai `fetchLsRatio` stubbed: 4/4 (primer posisi, fallback akun,
  fallback Bybit, semua-gagal throw).
- Headless Chrome (CDP, via SOCKS NL) lokal di 390/768/1440: status ok,
  0 JS exception, 0 uncaught; pill tidak overlap; tidak ada horizontal
  scroll; RSI terlihat utuh; garis dashed maks long/short + label sumbu
  terlihat; HL lines live 5 wallet (A9 liq $56.395, Aguila $55.784 —
  keduanya long saat verifikasi; A11/A1/Auros di luar ±15% jadi tidak
  digambar, sesuai aturan lama). Console errors yang ada hanya 404
  `/api/*` (artefak server lokal, bukan di live) + CORS OKX/HTX
  (terdokumentasi di §3).
- Screenshot: `~/workspace/polytoolbtc-web-heatmap/screenshot-v2-{390,768,1440}.png`.

## 6. Backtest sebelum/sesudah (dari lane B, kriteria identik, data beku)

Tape OKX 14/34 (41,2%), medErr $76; proxy $30M 65/353 (18,4%) —
IDENTIK sebelum dan sesudah (fitted mix = baseline, `adopted: null`).
Lane C tidak mengubah `LEVERAGE_MIX`, jadi angka backtest tidak
berubah. Perubahan split LS belum di-backtest ulang (tape yang sama
terlalu kecil untuk mengukur efek split; dicatat sebagai pekerjaan
lanjutan, bukan klaim).

## 7. Sisa gap (jujur)

- 15 venue OUT (alasan per venue di header engine, lane A).
- OKX + HTX OUT di browser karena CORS (§3) — 3 venue efektif live.
- Split masih timpang vs Coinglass (long 1,49x, short 0,59x pada
  fixture 5-venue; live 3-venue $69,16M/$30,19M vs ref Coinglass
  $53,81M/$59,58M — Coinglass bergerak, bandingkan dengan harga
  saat verifikasi: $59.396).
- Estimator belum terbukti lebih baik dari acak (lihat header engine
  + `liquidation-backtest-result.json`).
- Minor kosmetik: pill maks bisa menempel label anotasi chart
  ("Res"/"BOS") di beberapa lebar — bukan overlap antar-pill.
