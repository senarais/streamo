# Streamo

Donasi crypto buat streamer di **Monad**, terintegrasi penuh dengan OBS. Pas ada yang
donate lewat web, overlay di OBS langsung munculin alert + bunyi chime, terus pesannya
dibacain otomatis pakai TTS.

```
streamo/
├── contracts/   Foundry — StreamoDonations.sol + MockERC20 faucet tokens
└── web/         Next.js 16 — donate page, dashboard, OBS overlay, chain watcher
```

---

## Cara kerjanya

```
Donatur (wallet)                    Server Next.js                    OBS
      │                                   │                            │
      │ 1. donate() on-chain              │                            │
      ├──────────────► Monad ─────────────┤                            │
      │                    │              │                            │
      │                    │  2a. watcher poll eth_getLogs (1 dtk)     │
      │                    └─────────────►│                            │
      │ 2b. POST /api/notify (txHash)     │  ← jalur cepat, diverifikasi
      ├──────────────────────────────────►│     ulang dari receipt on-chain
      │                                   │                            │
      │                          3. dedup ──► SSE ────────────────────►│
      │                                   │         4. chime → TTS → alert
```

Ada **dua jalur** yang masuk ke satu sink yang di-dedup:

- **Watcher** (sumber kebenaran) — polling `eth_getLogs` tiap detik. Donasi tetap muncul
  walau donatur nutup tab, bayar dari dapp lain, atau browsernya nggak pernah lapor.
  Saat start, dia **replay dari blok deploy**, jadi riwayat donasi dan daftar streamer
  dibangun ulang dari chain — bukan cuma dari yang kebetulan kejadian pas server nyala.
  Hapus `web/.streamo/` kapan aja, isinya bakal ke-sync ulang sendiri.
- **Instant notify** — browser donatur kirim txHash begitu confirmed. Server **baca ulang
  receipt-nya dari chain** sebelum percaya apa pun, jadi ini murni optimasi latensi, bukan
  lubang keamanan. txHash palsu nggak nemu event `Donation` dan jadi no-op.

Dedup pakai key `${txHash}:${logIndex}`, jadi mau dua-duanya menang balapan, alert cuma
muncul sekali.

---

## Setup

### 1. Deploy contract

```bash
cd contracts
forge test                              # 29 test, semua harus hijau

export PRIVATE_KEY=0x...                # burner wallet, isi dulu dari faucet.monad.xyz
forge script script/Deploy.s.sol:Deploy \
  --rpc-url monad_testnet --broadcast
```

Output-nya udah dalam format yang tinggal di-copy ke `web/.env.local`, termasuk
`NEXT_PUBLIC_START_BLOCK` — itu yang bikin watcher bisa replay riwayat dari awal.

### 2. Jalanin web

```bash
cd web
npm install
cp .env.example .env.local              # isi NEXT_PUBLIC_DONATIONS_ADDRESS dkk
npm run dev
```

Buka `http://localhost:3000/dashboard` → connect wallet → daftarin handle.

### 3. Pasang ke OBS

Di dashboard, salin URL overlay (`http://localhost:3000/overlay/<handle>`), terus di OBS:

1. **Sources → + → Browser**
2. **URL**: tempel URL overlay
3. **Width 1920, Height 1080**
4. ✅ **Control audio via OBS** — tanpa ini suaranya nggak masuk ke stream
5. ❌ **Shutdown source when not visible** — matiin, kalau nggak koneksi SSE-nya putus
6. ❌ **Refresh browser when scene becomes active** — matiin

Klik **Kirim test alert** di dashboard buat nyetel posisi & volume. Nggak butuh transaksi.

---

## Kenapa TTS-nya dari server, bukan `speechSynthesis`

Browser Source di OBS itu CEF, dan CEF **nggak punya speech engine yang ke-wire**.
`speechSynthesis.getVoices()` balikin array kosong di sana — jadi Web Speech API diem aja
persis di mesin yang paling penting. (Diverifikasi: 19 voice di Chrome biasa, 0 di CEF.)

Makanya overlay minta audio beneran ke `/api/tts`, dan `speechSynthesis` cuma dipakai
sebagai fallback kalau endpoint-nya mati. Default provider-nya endpoint Google Translate
yang gratis tanpa API key, jadi langsung bunyi begitu di-install. Kalau mau kualitas lebih
bagus, set `ELEVENLABS_API_KEY` — otomatis dipakai duluan.

Teks lebih dari ~180 karakter dipecah di batas kata terus digabung lagi (MP3 itu deretan
frame yang self-describing, jadi concat-nya playable).

---

## Opsi URL overlay

Bisa nyetel langsung dari URL di OBS tanpa buka dashboard:

| Param | Contoh | Fungsi |
|---|---|---|
| `debug` | `?debug=1` | Panel diagnostik: status SSE, antrian, provider TTS |
| `lang` | `?lang=en` | Bahasa TTS (`id`, `en`, `ja`, `ko`) |
| `hold` | `?hold=4000` | Berapa lama alert nempel di layar (ms) |
| `volume` | `?volume=0.5` | 0–1 |
| `tts` | `?tts=0` | Matiin pembaca pesan |
| `sound` | `?sound=0` | Matiin chime |

---

## Catatan Monad yang bikin desainnya beda

**Gas dibayar dari `gas_limit`, bukan gas terpakai.** Limit yang kegedean = duit donatur
kebuang beneran. Makanya app ini selalu `estimateGas` sendiri (+15% buffer) dan pasang
limit eksplisit — nggak pernah dibiarin wallet yang nebak. Kalau estimasi gagal, transaksi
**dibatalkan** dan errornya ditampilin, karena estimasi gagal artinya tx bakal revert, dan
ngirim tx yang pasti gagal cuma ngebakar gas donatur.

**`eth_getLogs` dibatasi 100 block per request** di RPC publik (`-32614`). Watcher-nya
wajib chunking; scan naif `fromBlock..latest` bakal error begitu server ketinggalan 100
block. Kalau ganti RPC provider yang izinin range lebih lebar, naikin `WATCHER_CHUNK_BLOCKS`.

**Cold storage access 3–4x lebih mahal** dari Ethereum (SLOAD 8.1k vs 2.1k, account access
10.1k vs 2.6k). Contract-nya sengaja hemat storage: satu donasi cuma butuh **satu cold
SLOAD** — baca `handleOf[streamer]`, yang sekaligus jadi bukti registrasi *dan* nyediain
handle buat event. Event-nya juga bawa `timestamp` dan `handle` supaya watcher nggak perlu
`eth_getBlockByNumber` atau `eth_call` tambahan.

**EIP-1153 (TSTORE) didukung di Monad** — diverifikasi langsung lewat `eth_call` dengan
state override sebelum dipakai, bukan diasumsikan. Jadi reentrancy guard-nya pakai
`ReentrancyGuardTransient`, hemat ~5k gas per donasi. Jangan turunin `evm_version` di
`foundry.toml` ke bawah `cancun`.

**Block states**: watcher baca di tag `latest` (proposed) biar alertnya instan. Tiap tick
dia scan ulang 5 block terakhir (`WATCHER_RESCAN_OVERLAP`) buat nangkep reorg dangkal —
dedup bikin scan ulang jadi gratis.

---

## Security model

- Contract **nggak pernah nyimpen dana**. Donasi diteruskan ke streamer di transaksi yang
  sama; native pakai `call` yang dicek hasilnya, ERC-20 ditarik langsung dari donatur ke
  streamer. Ada test yang mastiin saldo contract selalu 0.
- `receive()` sengaja **revert**, biar nggak ada yang salah kirim MON ke rail-nya.
- Reentrancy guard di kedua fungsi donasi, plus test yang nyerang balik lewat callback payout.
- Handle dinormalisasi ke lowercase **on-chain**, jadi "Sena" dan "sena" nggak bisa jadi
  dua streamer beda.
- Nama dibatasi 32 byte, pesan 280 byte — dibatasi di contract, bukan cuma di UI.
- `/api/notify` cuma nerima txHash dan baca ulang semuanya dari chain. Nggak ada data dari
  request body yang dipercaya.
- `/api/settings/[handle]` **nggak ada auth** — cuma kosmetik (volume, bahasa, durasi) dan
  didesain buat jalan di mesin streamer sendiri. Kalau nanti ditaruh di server publik,
  tambahin auth signature wallet dulu sebelum naruh apa pun yang berhubungan sama duit.

---

## Verifikasi yang udah dijalanin

| Yang diuji | Cara | Hasil |
|---|---|---|
| Contract | `forge test` | 29/29 pass, termasuk fuzz konservasi nilai + serangan reentrancy |
| Donasi native on-chain | anvil chain-id 10143, tx asli | Saldo streamer naik persis 2.5 MON, alert muncul |
| Donasi ERC-20 | faucet → approve → `donateERC20` | 250 mUSDC nyampe, symbol/decimals bener di alert |
| Dedup dua jalur | watcher + `/api/notify` di tx yang sama | Tepat **1** event terkirim |
| Chunking `eth_getLogs` | backfill 450 block di RPC Monad testnet asli | 0 error (range 1000-block terbukti gagal `-32614`) |
| Antrian alert | 3 alert barengan | `shown: 1, queued: 2` — nggak numpuk |
| TTS server | teks pendek & >180 char | `audio/mpeg` valid, chunking + concat jalan |
| Transparansi overlay | computed style | `rgba(0,0,0,0)` di `html` & `body` |
| Autoplay | `Audio.play()` di halaman overlay | Jalan; kalau keblokir muncul tombol unlock |
| Backfill dari blok deploy | Monad testnet asli, 4.080 blok | Selesai ~25 dtk, cursor naik bertahap, 0 error |
| Tally overlay | Buka overlay di tab lain | Lampu flip merah → hijau seketika |
| Wallet asli | MetaMask di Monad Testnet | Tersambung, chain pill benar |

---

## Troubleshooting

Tiap halaman punya **tally strip** di atas — tiga lampu berisi nilai yang beneran diukur
tiap 4 detik, bukan status hardcoded:

| Lampu | Hijau | Kuning / merah |
|---|---|---|
| **Chain** | RPC nyambung + nomor blok terkini | Merah: RPC nggak terjangkau |
| **Watcher** | Aktif + jumlah donasi terproses | Kuning: lagi replay. Merah: mati/error |
| **Overlay OBS** | Browser Source kamu tersambung | Merah: belum ada yang konek |

Kalau ketiganya hijau tapi alert tetap nggak muncul, buka **`/api/status`** buat versi
mentahnya — di situ ada `blocksBehind`, `lastError`, dan daftar channel yang tersambung.

| Gejala | Kemungkinan penyebab |
|---|---|
| Overlay blank, `overlays.total: 0` | OBS belum konek. Cek "Shutdown source when not visible" udah dimatiin |
| Alert muncul tapi nggak ada suara | "Control audio via OBS" belum dicentang di properties Browser Source |
| Ada chime tapi nggak ada suara orang | `/api/tts` lagi gagal — cek `?debug=1`, lihat baris `tts` |
| `watcher.running: false` | `NEXT_PUBLIC_DONATIONS_ADDRESS` kosong. Ingat: var `NEXT_PUBLIC_*` di-inline pas **build**, jadi restart aja nggak cukup — harus rebuild |
| `-32614` di log | `WATCHER_CHUNK_BLOCKS` diset di atas 100 |
| Alert dobel | Dua Browser Source nunjuk handle yang sama |

---

## Development

```bash
cd contracts && forge test -vv       # test contract + laporan gas
cd web && npm run typecheck          # tsc --noEmit
cd web && npm run sync:abi           # regen src/lib/abi.ts dari contracts/out
cd web && npm run gen:sound          # regen public/sounds/alert.wav
```

Chime-nya di-generate dari kode (`scripts/gen-sound.mjs`), bukan blob binary — mau ganti
nada tinggal edit array `notes` terus jalanin ulang.
