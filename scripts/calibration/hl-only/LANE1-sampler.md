# LANE 1 — Sampler: `hyperliquid-positions.json` + cap 5000

**Lane:** 1 (sampler) dari 3, pivot heatmap polytoolbtc-web ke Hyperliquid-only.
**Tanggal:** 30 Nov 2026, ~14:36–14:50 UTC (21:36–21:50 WIB).
File lokal `generatedAt` 2026-11-30T14:42:16Z (run 1) / 14:44:40Z (run 2).
**Status:** SELESAI di working tree. **TANPA commit, TANPA push** (koordinator yang
review + commit + push). `MEMORY.md` tidak disentuh.
**Laporan ke:** koordinator (bukan ke Izka langsung).

## 1. Ringkasan verdict

| Item | Verdict |
|---|---|
| Positions file | ✅ Dibangun, 1 run nyata lokal, tervalidasi |
| Cap 1.500 → 5.000 | ✅ NAIK ke 5.000 — muat, dengan angka ukur (§3) |
| Stop-loss re-probe fresh | ✅ 0 trigger — lapisan SL tetap 0 (§4) |
| Ukuran file < 300 KB | ✅ Ekstrapolasi cap 5000 ≈ 128 KB (§5) |
| Leverage file tidak berubah | ✅ Output leverage identik bentuknya; file produksi lokal tidak tersentuh (§6) |
| Run produksi 5.000 penuh | ⏳ BELUM terverifikasi — koordinator dispatch manual setelah push (§7) |

## 2. Apa yang diubah (file + baris kunci)

### 2.1 `scripts/hyperliquid-sampler.mjs` (+318/−18, 567 → 867 baris)

Dipilih **perluas sampler in-place** (bukan script pendamping): posisi mentah
datang dari fetch `clearinghouseState` yang sama — script pendamping akan
mengulang fetch semua wallet (2× beban API + 2× waktu) tanpa manfaat.
Satu run → dua file, dari satu pass fetch yang sama.

- **Header + pipeline comment** (baris ~1–45): mendokumentasikan output kedua
  + probe stop-loss terbatas.
- **`roundSig()` + `historyBandKey()`** (baris ~95–120): `liqPx`/`entryPx`
  dibulatkan ke 6 significant digit (bukan 2 desimal — 2dp akan menghancurkan
  harga koin murah seperti `$0.04567`); band history `floor(distPct)`,
  overflow `-31` / `31`.
- **`parseArgs()`** (baris ~178–197): default **cap 1.500 → 5.000**
  (`HL_CAP` / `--cap` tetap override); baru `--positions-out` /
  `HL_POSITIONS_OUT` (default `data/hyperliquid-positions.json`),
  `--no-positions`, `--sl-probe-cap` / `HL_SL_PROBE_CAP` (default 200).
- **Pengumpulan posisi mentah** (agregasi §3b): tiap posisi dengan
  `liquidationPx` finite > 0 + `entryPx`/lev usable disimpan ke
  `rawPositions[coin][long|short]` sebagai
  `{liqPx, entryPx, notionalUsd, lev, margin}`; posisi `liquidationPx`
  null dihitung di `excludedNoLiqPx`, yang tak punya entry/lev usable di
  `excludedOther`. `withPos` kini menyimpan `address` (dibutuhkan probe).
- **`probeStopLoss()`** (baris ~574–640): probe `openOrders` terbatas
  (default 200 wallet berposisi pertama, conc 3), klasifikasi SL/TP/other
  per skema §6 (reduce-only + sisi berlawanan + trigger di sisi liq vs
  sisi profit), `levels` cap 200, plus `walletsProbed`/`ordersScanned`/
  `probedAt`. Counter probe dipisah (`probeStats`) supaya
  `sample.rateLimitEvents`/`errors` file leverage TIDAK berubah maknanya.
- **`buildPositionsOutput()`** (baris ~644–758): top 12 koin by sampled
  notional (BTC/ETH/SOL selalu bila ada, TANPA guard ≥20 seperti file
  leverage — posisi nyata tetap posisi nyata); merge entri dengan
  (`liqPx`, `margin`, `lev`) IDENTIK saja (notional dijumlah,
  `entryPx` = weighted mean — bukan bucketing per range);
  history BTC-only (ETH/SOL di-skip demi ukuran, sesuai kontrak);
  baca file sebelumnya → append → dedupe by `t` → trim 144.
- **Urutan tulis** (baris ~767, ~830–855): probe jalan SEBELUM `elapsedSecs`
  dibekukan; KEDUA output dibangun penuh di memori dulu, baru ditulis
  atomik (temp + rename) — leverage dulu, positions sesudahnya. Gagal di
  tahap build → exit non-zero TANPA menyentuh kedua file bagus.
  Positions ditulis **compact JSON** (tanpa pretty-print — pretty akan
  ~gandakan ukuran).
- **Guard comment** diperbarui: "absolute in production (cap 5000)".

### 2.2 `.github/workflows/hyperliquid-leverage.yml` (+16/−7)

- Header comment: cap 5.000 + file positions + angka timing (§3).
- Langkah **Validate JSON**: kini validasi KEDUA file (positions dicek
  `schemaVersion` + `sample` + `positions` + `history` + `stopLoss` +
  `coverage`, dan log jumlah posisi + panjang history).
- Langkah commit: `git add` kini mencakup `data/hyperliquid-positions.json`
  (pesan commit tetap `hyperliquid-leverage: auto`, rebase+push tetap sama).
- **Tidak diubah:** `timeout-minutes: 15`, `concurrency` serialized,
  trigger (schedule 10 mnt + manual), perilaku commit file leverage.

### 2.3 `scripts/hyperliquid-positions-schema.md` (BARU, ~11,5 KB)

Kontrak lengkap: §1 top-level, §2 `sample` (+3 field kejujuran),
§3 `markPrices`, §4 `positions` + sizing terukur, §5 history,
§6 stopLoss probe, §7 coverage. Keputusan kunci yang didokumentasikan
di sana: eksklusi `liquidationPx` null, merge identik-liqPx saja,
history BTC-only, probe terbatas 200.

### 2.4 `data/hyperliquid-positions.json` (BARU, lokal, 9.510 byte)

Dari 2 run nyata lokal cap 400 (§5). Bukan dari produksi — file ini
**thin** menurut kontrak coverage (`walletsWithPositions` 71 < 100) dan
Lane 2 WAJIB menguji reader terhadap file produksi cap-5000, bukan file
ini (file ini hanya untuk bentuk/struktur).

### 2.5 Yang TIDAK disentuh

- `data/hyperliquid-leverage.json` (produksi, lokal): tidak tersentuh —
  run lokal diarahkan `--out /tmp/hl-test/leverage.json`. `git status`
  bersih untuk file ini.
- `src/engines/liquidationHeatmap.js`: tidak disentuh (Lane 2).
- `MEMORY.md`: tidak disentuh. Tidak ada commit/push.

**Catatan working tree:** saat lane ini berjalan, clone yang sama juga
mengandung perubahan uncommitted Lane 2 konkuren di
`src/engines/liquidationHeatmap.js` (505+/1088−, mtime 14:43:52Z),
`scripts/test-sweep.mjs` (57+/58−, mtime 14:44:51Z), dan
`scripts/test-leverage.mjs` (±398 baris, muncul 14:46Z). Itu BUKAN
perubahan saya dan TIDAK saya sentuh — koordinator harap periksa saat
commit agar tidak tercampur/tertimpa.

## 3. Keputusan cap 5.000 vs 1.500 — DENGAN ANGKA UKUR

**Keputusan: NAIK ke 5.000.** Default sampler diubah ke 5000
(`HL_CAP`/`--cap` tetap bisa override).

### 3.1 Data nyata dari GitHub Actions (bukan asumsi)

Run `hyperliquid-leverage.yml` terbaru (via `gh run list` + `gh api
.../runs/46439034347/jobs`, 30 Nov 2026):

| Run | Durasi job | Status |
|---|---|---|
| 46439034347 (14:26:49Z) | **1m45s** (job 14:26:53→14:28:34) | success |
| 46437190575 (14:16:50Z) | 1m57s | success |
| 46435283043 (14:06:27Z) | 1m42s | success |
| 46433427619 (13:55:52Z) | 1m34s | success |
| 46430918869 (13:41:18Z) | 1m34s | success |
| 46428699424 (13:28:09Z) | 1m43s | success |

Breakdown run 46439034347 (per-step `started_at`/`completed_at`):
setup job + checkout + setup-node ≈ **3 detik**, langkah sampler
**94 detik** (14:26:56→14:28:30), validate ≈ 0 detik, commit ≈ 2 detik.

File produksi terakhir (`generatedAt` 2026-11-30T14:28:30Z):
`elapsedSecs` **94,1**, `fetchSecondsPer100Wallets` **6,2**,
`leaderboardDownloadSecs` **0,8**, `rateLimitEvents` **0**, `errors` **0**,
1.500 sampled / 1.500 ok / 305 berposisi / 1.384 posisi / $219,4 jt notional.

### 3.2 Laju runner + ekstrapolasi ke 5.000

- Laju terukur: **1.500 wallet / 94,1 dtk = 15,9 wallet/dtk**
  (angka "≈16,4 wallet/dtk" dari brief TERKONFIRMASI — selisih 3% karena
  pembulatan/per-run variance).
- Fetch: 6,2 dtk/100 wallet → **5.000 wallet ≈ 310 dtk (5,2 mnt)**.
- Leaderboard download di runner: 0,8 dtk (bukan 25 dtk seperti di VM —
  egress runner jauh lebih cepat; di VM lokal saya ukur 5,3–10,4 dtk).
- Agregasi + tulis: ~5 dtk (posisi ~4.600, trivial).
- Probe stop-loss 200 wallet: worst-case laju VM 26 dtk/100 → ~52 dtk;
  di runner (fetch ~4× lebih cepat dari VM: 6,2 vs 24,1 dtk/100)
  diperkirakan ≤ 30 dtk. Diambil konservatif **~60 dtk**.
- **Total sampler ≈ 310 + 1 + 5 + 60 ≈ 376 dtk ≈ 6,3 mnt.**
- Overhead job (setup + validate + commit) ≈ 5–10 dtk.
- **Total job ≈ 6,5 mnt < siklus 10 mnt (headroom ~3,5 mnt) dan
  < timeout workflow 15 mnt (headroom ~8,5 mnt). MUAT.**
- Timeout workflow **tidak dinaikkan** (tidak perlu — tetap 15 mnt).

### 3.3 Dua cek tambahan

- **Rate limit:** 1.500 wallet/94 dtk ≈ 957 wallet/mnt × bobot 2 ≈
  **1.914 weight/mnt > 1.200 weight/mnt di dokumen**, dengan **0× 429**
  yang teramati. Artinya budget dokumen tidak ditegakkan dalam praktik
  pada laju ini. Menaikkan cap TIDAK menaikkan laju per menit — hanya
  durasi — jadi risiko rate-limit tidak bertambah.
- **Strata:** tier `<$1k` di produksi hanya 14/500 berposisi (2,8%),
  tapi tier-nya besar (42.897 eligible total) — alokasi 1.667/tier pada
  cap 5.000 tidak akan kehabisan alamat. Di run lokal cap 400:
  `<$1k` 4/134 berposisi — konsisten.
- **Ekor latensi:** max fetch per-wallet di VM 9,2 dtk (run lokal);
  timeout per-request 20 dtk + 1 retry + drop-and-count tetap berlaku.

## 4. Stop-loss re-probe FRESH (bukan angka lama 0/13.343)

Dua run lokal cap 400, 30 Nov 2026, probe in-cycle yang sama dengan yang
akan jalan di produksi (bounded, wallet berposisi saja):

| Run | Wallet berposisi (probe) | Order discan | Trigger | SL | TP | Other |
|---|---|---|---|---|---|---|
| 1 (14:42Z) | 70/70 (semua) | 596 | **0** | 0 | 0 | 0 |
| 2 (14:44Z) | 71/71 (semua) | 569 | **0** | 0 | 0 | 0 |
| **Gabungan** | **141 wallet** | **1.165** | **0** | **0** | **0** | **0** |

**Lapisan SL tetap 0.** Temuan konsisten dengan angka lama (0/13.343).
Di produksi, probe dibatasi 200 wallet berposisi pertama
(`HL_SL_PROBE_CAP`, default 200) karena fetch penuh (~1.000 wallet
berposisi × ~26 dtk/100 ≈ 4,3 mnt) tidak muat di siklus 10 mnt di atas
fetch clearinghouseState ~5,2 mnt. Cakupan selalu tercatat jujur di file
(`walletsProbed`, `ordersScanned`, `probedAt`) — "0 trigger" di file
produksi berarti "0 dalam N wallet / M order yang di-probe pada <waktu>",
bukan sensus. File leverage `stopLoss` sengaja tetap nol (probe fresh
hanya tinggal di file positions — lihat §2.1).

## 5. File `data/hyperliquid-positions.json` lokal — isi + ukuran

Run lokal: `node scripts/hyperliquid-sampler.mjs --cap 400 --out
/tmp/hl-test/leverage.json --positions-out data/hyperliquid-positions.json`
(2×; run 2 menguji append history). Cap 400 → sampled 402 (pembulatan
strata 134×3).

Run terakhir (file saat ini):

- `schemaVersion` 1, `generatedAt` 2026-11-30T14:44:40Z (run 2),
  `source` hyperliquid-api, `method` leaderboard-stratified.
- `sample`: sampledWallets **402**, walletsOk 402, walletsWithPositions
  **71**, positionsTotal **199**, positionsWithLiqPx **115**,
  positionsExcludedNoLiqPx **83** (41,7% posisi `liquidationPx` null —
  konsisten dengan probe 30 Nov: 135/339 = 40%), totalNotionalUsd
  **$41.867.586**, strata `<$1k` 4 / `$1k–$100k` 34 / `>$100k` 32 berposisi,
  rateLimitEvents 0, errors 0, elapsedSecs 100,5.
- `positions`: **81 entri di 12 koin** — BTC long 19/short 8, ETH 7/5,
  HYPE 9/8, kPEPE 1/0, ZEC 3/3, SOL 3/3, XMR 0/2, VVV 1/2, BNB 0/2,
  AR 1/0, LIT 2/0, LINK 1/0. Contoh entri:
  `ETH long {liqPx: 942.119, entryPx: 2745.28, notionalUsd: 18958.08,
  lev: 25, margin: "cross"}` (cross dengan margin besar → liq jauh dari
  entry; wajar). 115 with-liq − 81 emitted = 34 posisi di luar top-12
  koin (ter-trim, sesuai aturan).
- `markPrices`: 12 koin (BTC 59201.5, ETH 1642.65, HYPE 64.4945, …).
- `history`: **2 entri** (t 1796049736, 1796049880 — append run 2
  terverifikasi, tanpa duplikat `t`). Entri 1: long band `-1` $5,71 jt,
  `-31` (overflow bawah) $849.632, short `31` $2,96 jt — bentuk band
  sesuai kontrak.
- `stopLoss`: 0 trigger / 0 SL / 0 TP / 0 other, walletsProbed 71,
  ordersScanned 569, probedAt 2026-11-30T14:44:40Z.
- `coverage`: minWalletsWithPositions 100, minPositions 500,
  maxAgeSecs 1800, stale false.
- **Ukuran: 9.510 byte.** Blok positions 7.103 byte / 80 entri (run 1)
  = **88,8 byte/entri** (compact JSON).
- **Tidak ada alamat wallet:** grep `0x[0-9a-fA-F]{40}` → **0 match**.

### Ekstrapolasi ukuran ke cap 5.000 (terukur, bukan asumsi)

Skala sampled ×12,44 (402 → 5.000): posisi emitted ~995 entri ≈ **86 KB**;
history 144 entri BTC (273 byte/entri run 1 — 1 entri, 15 band non-empty)
≈ **38 KB**; overhead sample/markPrices/stopLoss/coverage ≈ 3 KB.
**Total ≈ 128 KB < 300 KB (headroom ~2,3×).** Lever penghemat bila
diperlukan kelak, sesuai urutan di skema §4: (a) merge liqPx identik
(sudah aktif), (b) top-12 sudah aturan, (c) persingkat history — tidak
pernah subsample posisi dalam satu koin. History ETH/SOL sengaja
di-skip (BTC-only) demi ukuran.

## 6. Cara verifikasi (perintah + output)

Semua dari `~/workspace/polytoolbtc-web`, tanpa commit/push:

1. **Sintaks sampler:** `node --check scripts/hyperliquid-sampler.mjs`
   → `SYNTAX-OK`.
2. **YAML workflow:** `python3 -c "import yaml;
   yaml.safe_load(open('.github/workflows/hyperliquid-leverage.yml'))"`
   → `YAML-OK`.
3. **Run nyata cap 400 (2×):**
   `node scripts/hyperliquid-sampler.mjs --cap 400 --out
   /tmp/hl-test/leverage.json --positions-out data/hyperliquid-positions.json`
   → run 1: `83 dtk` total, fetch 70,9 dtk (5,67 wallet/dtk di VM —
   VM ~3× lebih lambat dari runner, konsisten dengan 24,1 vs 6,2
   dtk/100), probe 6,2 dtk; `[wrote] .../data/hyperliquid-positions.json
   (8.9 KB, 80 positions in 12 coins, history 1 entries)`.
   Run 2: `100,5 dtk`, history → 2 entries, file 9.510 byte.
4. **Leverage output tak berubah bentuk:** bandingkan kunci/tipe
   `/tmp/hl-test/leverage.json` vs `data/hyperliquid-leverage.json`
   produksi — diff hanya variasi data (koin yang lolos guard ≥20 pada
   cap 400 vs 1.500, panjang list, int-vs-float `mean`); **kunci top-level
   + kunci `sample` identik**, `stopLoss` tetap nol di keduanya.
   `git status` mengonfirmasi `data/hyperliquid-leverage.json` tidak
   termodifikasi.
5. **Failure path (atomicity):** checksum md5 kedua file dicatat, lalu
   `node scripts/hyperliquid-sampler.mjs --cap 0 ...` → `[fatal]
   discovery produced 0 addresses`, **exit 1**, `md5sum -c` → kedua file
   **OK (tak tersentuh)**.
6. **History append:** run 1 → 1 entri, run 2 → 2 entri dengan `t`
   berbeda; dedupe by `t` + trim 144 di kode (belum teruji sampai 144 —
   butuh 24 jam produksi, §7).
7. **Validasi JSON file positions:** `schemaVersion==1`, semua blok ada
   (`sample`, `markPrices`, `positions`, `history`, `stopLoss`,
   `coverage`); 0 alamat wallet (grep di atas).
8. **Angka runner:** `gh run list --workflow hyperliquid-leverage.yml
   --limit 8` + `gh api repos/CoderMisaki/polytoolbtc-web/actions/runs/
   46439034347/jobs` → tabel §3.1.

## 7. Apa yang belum terverifikasi

1. **Run produksi cap 5.000 penuh** — TIDAK BISA dari VM (butuh
   workflow Actions setelah push). Koordinator: dispatch manual
   `hyperliquid-leverage.yml` setelah push, lalu cek: durasi job
   (ekspektasi ~6,5 mnt), `sample.elapsedSecs`, ukuran file positions
   (ekspektasi ~128 KB), `history.length` bertambah 1/siklus, dan
   `stopLoss.walletsProbed` = 200. Bila job > ~9 mnt atau ada 429,
   turunkan cap via `HL_CAP` (env workflow) tanpa ubah kode.
2. **Akumulasi history sampai 144 entri (24 jam)** — logika append/
   trim teruji 1→2 entri saja; trim ke 144 dan dedupe `t` baru
   terbukti setelah 24 jam produksi.
3. **Waktu probe stop-loss di runner pada 200 wallet** — di VM 70 wallet
   = 6,2 dtk; ekstrapolasi runner ≤ 30–60 dtk belum terukur langsung.
   Bila probe di runner ternyata > 90 dtk, turunkan `HL_SL_PROBE_CAP`.
4. **Ukuran file pada cap 5.000** — ekstrapolasi linear dari cap 400
   (§5). Asumsi: rasio posisi ber-liqPx (~40–58%) dan sebaran koin
   stabil. Bila file produksi > 250 KB, jalurnya ada di skema §4.
5. **Koin top-12 produksi** — di cap 400 hanya 12 koin dengan posisi
   ber-liqPx; di cap 5.000 komposisi bisa bergeser (koin kecil masuk
   top-12). Bukan masalah — aturan top-12 + forced BTC/ETH/SOL yang
   menentukan.
6. **File positions lokal ini thin** (`walletsWithPositions` 71 < 100,
   `positionsTotal` 199 < 500) — sah untuk bentuk, TAPI Lane 2 harus
   menguji reader terhadap file produksi cap-5000, bukan file ini.
