# GARP v2 — GrabFood Live Order Tracker (`garpy`)

Self-hosted GrabFood Live Order Tracker dengan backend **Node.js ≥ 22.5 zero-dependency** (`node:http` + `node:sqlite`), **Unified SSE** anti-bocor untuk multi-order aktif bersamaan, UI/UX **Light & Dark Theme** (Map-First Edge-to-Edge di mobile/WebView), serta app **Android WebView Wrapper** ringan.

## Fitur Utama

- **Integrasi Penuh GrabFood Share-My-Ride API (`src/grab.mjs`)**
  - Ekstraksi otomatis satu atau banyak URL dari teks share GrabFood lengkap.
  - Resolver 3-fallback (`GET` manual redirect → `GET` follow → `HEAD` manual) + cache `short_code → token` + hint merchant dari `og_description`.
  - Decoder polyline jalan aktual presisi **`1e6`** + segmen `traffic` (`0` lancar / `1` padat).
  - Deteksi kondisi terminal gabungan (`COMPLETED`, `completeFlag=1`, `"Thanks for ordering"`), filter reset GPS `(0, 0)`, dan deteksi double-order (`plannedSteps` → `multi_stop`).
- **Arsitektur Multi-Order Aktif Anti-Bug**
  - **1 Unified SSE Stream (`GET /api/stream`)** untuk semua order aktif + statistik sekaligus.
  - **Concurrent Isolated Poller (`Promise.allSettled`)** per order dengan lock `inFlight` dan backoff `429` terpisah.
  - Deduplikasi berdasarkan `link`, `share_id`, dan `orderId`.
- **UI/UX Clean + Light & Dark Theme**
  - **Map-First Edge-to-Edge** di mobile/WebView: tanpa topbar di halaman Peta, switcher multi-order & tombol tema mengambang tipis di atas, kartu detail default 1 baris ringkas (tap untuk expand).
  - **Tab Pesanan Compact**: daftar 2 baris tanpa scroll kanan-kiri di mobile.
  - **Tema Light / Dark** tersimpan di `localStorage` dan sinkron penuh ke MapLibre (`diff: false` + auto-restore layer rute) serta Chart.js.
  - Zona waktu **WIB (`Asia/Jakarta`)** akurat untuk semua jam dan statistik.
- **Android WebView Wrapper (`android/`)**
  - Membungkus tampilan web GARP dengan hardware-accelerated MapLibre GL, dukungan **Share via GARP** langsung dari GrabFood (`AndroidBridge`), pengaturan URL server native, dan build APK otomatis via GitHub Actions (`.github/workflows/android-build.yml`).

## Jalankan Lokal

```bash
# Node.js >= 22.5 (tanpa npm install)
node server.mjs
# http://localhost:3000
```

Jalankan test:

```bash
npm test
```

## Deployment & Build APK

Lihat panduan lengkap di **[DEPLOY.md](./DEPLOY.md)** (Docker Compose, systemd, Caddy/Nginx SSE, Cloudflare Tunnel, Railway/Render, dan download APK dari GitHub Actions).

## Endpoint API

| Method | Path | Keterangan |
|---|---|---|
| `GET` | `/health` | Health check |
| `GET` | `/api/orders` | Daftar semua pesanan (terbaru dulu) |
| `GET` | `/api/orders/:id` | Detail satu pesanan + log `events` |
| `POST` | `/api/orders` | Tambah 1 atau banyak link Grab (`{"link": "..."}`) |
| `POST` | `/api/orders/:id/refresh` | Poll ulang langsung satu pesanan |
| `DELETE` | `/api/orders/:id` | Hapus pesanan |
| `GET` | `/api/stats` | Statistik WIB (`today_count`, `daily`, `top_merchants`, `status_breakdown`, `avg_eta_seconds`) |
| `GET` | `/api/stream` | Unified SSE untuk semua pesanan & statistik |
| `GET` | `/api/orders/:id/stream` | SSE per-order (kompatibilitas) |
